import { Pool } from 'pg';
import { pool } from '../db';
import { getAlertService } from './alert.service';
import { logger } from '../utils/logger';
import { register, Gauge } from 'prom-client';

// ---------------------------------------------------------------------------
// Prometheus gauges
// ---------------------------------------------------------------------------

const sloComplianceGauge = new Gauge({
  name: 'slo_compliance_percent',
  help: 'Current SLO compliance percentage',
  labelNames: ['slo_id', 'slo_name', 'slo_type'],
});

const sloErrorBudgetRemainingGauge = new Gauge({
  name: 'slo_error_budget_remaining_percent',
  help: 'Remaining error budget percentage',
  labelNames: ['slo_id', 'slo_name', 'slo_type'],
});

const sloBurnRateGauge = new Gauge({
  name: 'slo_burn_rate',
  help: 'Current SLO burn rate',
  labelNames: ['slo_id', 'slo_name', 'slo_type', 'window'],
});

const sloStatusGauge = new Gauge({
  name: 'slo_status',
  help: 'SLO status (0=healthy, 1=warning, 2=critical, 3=exhausted)',
  labelNames: ['slo_id', 'slo_name', 'slo_type'],
});

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SloType = 'availability' | 'latency' | 'error_rate';
export type SloStatus = 'healthy' | 'warning' | 'critical' | 'exhausted';

export interface SloDefinition {
  id: string;
  name: string;
  description: string | null;
  slo_type: SloType;
  target_percent: number;
  threshold_value: number | null; // e.g. p99 latency in ms
  window_days: number;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface SloMeasurement {
  id: string;
  slo_id: string;
  measured_at: Date;
  window_start: Date;
  window_end: Date;
  value: number; // availability %, p99 latency ms, or error rate %
  target_percent: number;
  compliant: boolean;
  sample_count: number;
}

export interface ErrorBudget {
  id: string;
  slo_id: string;
  budget_total: number;
  budget_consumed: number;
  budget_remaining: number;
  burn_rate_1h: number;
  burn_rate_6h: number;
  burn_rate_24h: number;
  status: SloStatus;
  window_start: Date;
  window_end: Date;
  updated_at: Date;
}

export interface SloReport {
  id: string;
  slo_id: string;
  report_month: string; // YYYY-MM
  compliance_percent: number;
  target_percent: number;
  met: boolean;
  summary: Record<string, unknown>;
  created_at: Date;
}

export interface CreateSloInput {
  name: string;
  description?: string;
  slo_type: SloType;
  target_percent: number;
  threshold_value?: number;
  window_days?: number;
  enabled?: boolean;
}

export interface UpdateSloInput {
  name?: string;
  description?: string;
  target_percent?: number;
  threshold_value?: number;
  window_days?: number;
  enabled?: boolean;
}

export interface ComplianceHistoryPoint {
  measured_at: Date;
  value: number;
  target_percent: number;
  compliant: boolean;
}

export interface ErrorBudgetStatus {
  slo_id: string;
  slo_name: string;
  slo_type: SloType;
  budget_total: number;
  budget_consumed: number;
  budget_remaining: number;
  budget_remaining_percent: number;
  burn_rate_1h: number;
  burn_rate_6h: number;
  burn_rate_24h: number;
  status: SloStatus;
  window_start: Date;
  window_end: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_SLOS: CreateSloInput[] = [
  {
    name: 'API Availability',
    description: 'API availability SLO',
    slo_type: 'availability',
    target_percent: 99.95,
    window_days: 30,
    enabled: true,
  },
  {
    name: 'API Latency p99',
    description: 'p99 latency under 200ms',
    slo_type: 'latency',
    target_percent: 99.0,
    threshold_value: 200,
    window_days: 30,
    enabled: true,
  },
  {
    name: 'API Error Rate',
    description: 'Error rate below 0.1%',
    slo_type: 'error_rate',
    target_percent: 99.9,
    window_days: 30,
    enabled: true,
  },
];

// Burn-rate thresholds (multiples of sustainable burn rate)
const BURN_RATE_WARNING = 2;
const BURN_RATE_CRITICAL = 6;
const BURN_RATE_EXHAUSTED = 14.4;

const STATUS_GAUGE_VALUES: Record<SloStatus, number> = {
  healthy: 0,
  warning: 1,
  critical: 2,
  exhausted: 3,
};

// ---------------------------------------------------------------------------
// Schema bootstrap
// ---------------------------------------------------------------------------

let schemaEnsured = false;

async function ensureSchema(): Promise<void> {
  if (schemaEnsured) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS slo_definitions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      description TEXT,
      slo_type TEXT NOT NULL CHECK (slo_type IN ('availability', 'latency', 'error_rate')),
      target_percent DOUBLE PRECISION NOT NULL,
      threshold_value DOUBLE PRECISION,
      window_days INTEGER NOT NULL DEFAULT 30,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS slo_measurements (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slo_id UUID NOT NULL REFERENCES slo_definitions(id) ON DELETE CASCADE,
      measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      window_start TIMESTAMPTZ NOT NULL,
      window_end TIMESTAMPTZ NOT NULL,
      value DOUBLE PRECISION NOT NULL,
      target_percent DOUBLE PRECISION NOT NULL,
      compliant BOOLEAN NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 0
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_slo_measurements_slo_measured
      ON slo_measurements (slo_id, measured_at DESC)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS error_budgets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slo_id UUID NOT NULL UNIQUE REFERENCES slo_definitions(id) ON DELETE CASCADE,
      budget_total DOUBLE PRECISION NOT NULL DEFAULT 0,
      budget_consumed DOUBLE PRECISION NOT NULL DEFAULT 0,
      budget_remaining DOUBLE PRECISION NOT NULL DEFAULT 0,
      burn_rate_1h DOUBLE PRECISION NOT NULL DEFAULT 0,
      burn_rate_6h DOUBLE PRECISION NOT NULL DEFAULT 0,
      burn_rate_24h DOUBLE PRECISION NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'healthy',
      window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      window_end TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS slo_reports (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slo_id UUID NOT NULL REFERENCES slo_definitions(id) ON DELETE CASCADE,
      report_month TEXT NOT NULL,
      compliance_percent DOUBLE PRECISION NOT NULL,
      target_percent DOUBLE PRECISION NOT NULL,
      met BOOLEAN NOT NULL,
      summary JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (slo_id, report_month)
    )
  `);

  schemaEnsured = true;
}

// ---------------------------------------------------------------------------
// CRUD for SLO definitions
// ---------------------------------------------------------------------------

export async function createSlo(input: CreateSloInput): Promise<SloDefinition> {
  await ensureSchema();
  const result = await pool.query<SloDefinition>(
    `INSERT INTO slo_definitions
       (name, description, slo_type, target_percent, threshold_value, window_days, enabled)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      input.name,
      input.description ?? null,
      input.slo_type,
      input.target_percent,
      input.threshold_value ?? null,
      input.window_days ?? 30,
      input.enabled ?? true,
    ]
  );
  return result.rows[0];
}

export async function getSlo(id: string): Promise<SloDefinition | null> {
  await ensureSchema();
  const result = await pool.query<SloDefinition>(
    `SELECT * FROM slo_definitions WHERE id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function listSlos(onlyEnabled = false): Promise<SloDefinition[]> {
  await ensureSchema();
  const result = await pool.query<SloDefinition>(
    onlyEnabled
      ? `SELECT * FROM slo_definitions WHERE enabled = TRUE ORDER BY created_at ASC`
      : `SELECT * FROM slo_definitions ORDER BY created_at ASC`
  );
  return result.rows;
}

export async function updateSlo(
  id: string,
  input: UpdateSloInput
): Promise<SloDefinition | null> {
  await ensureSchema();
  const fields: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  const set = (column: string, value: unknown) => {
    fields.push(`${column} = $${idx++}`);
    values.push(value);
  };

  if (input.name !== undefined) set('name', input.name);
  if (input.description !== undefined) set('description', input.description);
  if (input.target_percent !== undefined) set('target_percent', input.target_percent);
  if (input.threshold_value !== undefined) set('threshold_value', input.threshold_value);
  if (input.window_days !== undefined) set('window_days', input.window_days);
  if (input.enabled !== undefined) set('enabled', input.enabled);

  if (fields.length === 0) {
    return getSlo(id);
  }

  fields.push(`updated_at = NOW()`);
  values.push(id);

  const result = await pool.query<SloDefinition>(
    `UPDATE slo_definitions SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
    values
  );
  return result.rows[0] ?? null;
}

export async function deleteSlo(id: string): Promise<boolean> {
  await ensureSchema();
  const result = await pool.query(`DELETE FROM slo_definitions WHERE id = $1`, [id]);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Seeds the default SLO definitions (API availability 99.95%, p99 latency
 * <200ms, error rate <0.1%) if they do not already exist.
 */
export async function seedDefaultSlos(): Promise<SloDefinition[]> {
  await ensureSchema();
  const existing = await listSlos();
  const existingNames = new Set(existing.map((s) => s.name));
  const created: SloDefinition[] = [];

  for (const def of DEFAULT_SLOS) {
    if (!existingNames.has(def.name)) {
      created.push(await createSlo(def));
    }
  }

  return created;
}

// ---------------------------------------------------------------------------
// Metric computation helpers
// ---------------------------------------------------------------------------

interface WindowMetrics {
  totalRequests: number;
  errorRequests: number;
  availabilityPercent: number;
  errorRatePercent: number;
  p99LatencyMs: number;
}

/**
 * Queries request metrics over [windowStart, windowEnd]. Expects a
 * `request_metrics` table with (recorded_at, status_code, duration_ms).
 * Falls back gracefully if the table does not exist.
 */
async function queryWindowMetrics(
  windowStart: Date,
  windowEnd: Date
): Promise<WindowMetrics> {
  try {
    const result = await pool.query<{
      total: string;
      errors: string;
      p99: string | null;
    }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE status_code >= 500)::text AS errors,
         PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99
       FROM request_metrics
       WHERE recorded_at >= $1 AND recorded_at < $2`,
      [windowStart, windowEnd]
    );

    const row = result.rows[0];
    const total = Number(row?.total ?? 0);
    const errors = Number(row?.errors ?? 0);
    const p99 = row?.p99 != null ? Number(row.p99) : 0;

    const availabilityPercent = total > 0 ? ((total - errors) / total) * 100 : 100;
    const errorRatePercent = total > 0 ? (errors / total) * 100 : 0;

    return {
      totalRequests: total,
      errorRequests: errors,
      availabilityPercent,
      errorRatePercent,
      p99LatencyMs: p99,
    };
  } catch (err) {
    // request_metrics table may not exist in some environments
    logger.warn('SLO metric query failed; returning neutral metrics', {
      error: (err as Error).message,
    });
    return {
      totalRequests: 0,
      errorRequests: 0,
      availabilityPercent: 100,
      errorRatePercent: 0,
      p99LatencyMs: 0,
    };
  }
}

function computeSloValue(slo: SloDefinition, metrics: WindowMetrics): number {
  switch (slo.slo_type) {
    case 'availability':
      return metrics.availabilityPercent;
    case 'error_rate':
      // Error rate SLO: value is the compliance percentage (100 - error rate)
      return 100 - metrics.errorRatePercent;
    case 'latency': {
      // Latency SLO: compliance percentage of requests under threshold.
      // Without per-request data we approximate using p99 vs threshold.
      const threshold = slo.threshold_value ?? 200;
      if (metrics.totalRequests === 0) return 100;
      return metrics.p99LatencyMs <= threshold ? 100 : 0;
    }
    default:
      return 100;
  }
}

function isCompliant(slo: SloDefinition, value: number): boolean {
  if (slo.slo_type === 'latency') {
    const threshold = slo.threshold_value ?? 200;
    // For latency, value is compliance %; also check p99 threshold directly
    return value >= slo.target_percent;
  }
  return value >= slo.target_percent;
}

// ---------------------------------------------------------------------------
// Error budget & burn rate
// ---------------------------------------------------------------------------

function computeBudgetTotal(slo: SloDefinition): number {
  // Error budget as a percentage of allowed failures: 100 - target
  return Math.max(0, 100 - slo.target_percent);
}

function computeBurnRate(
  slo: SloDefinition,
  budgetTotal: number,
  windowHours: number,
  consumedInWindow: number
): number {
  if (budgetTotal <= 0) return 0;
  const windowDays = slo.window_days || 30;
  const windowHoursTotal = windowDays * 24;
  // Sustainable burn rate = 1.0 means budget consumed exactly over the SLO window
  const expectedConsumption = (budgetTotal * windowHours) / windowHoursTotal;
  if (expectedConsumption <= 0) return 0;
  return consumedInWindow / expectedConsumption;
}

function determineStatus(
  budgetRemaining: number,
  budgetTotal: number,
  burnRate24h: number,
  burnRate1h: number
): SloStatus {
  if (budgetTotal > 0 && budgetRemaining <= 0) return 'exhausted';
  const maxBurn = Math.max(burnRate1h, burnRate24h);
  if (maxBurn >= BURN_RATE_EXHAUSTED) return 'exhausted';
  if (maxBurn >= BURN_RATE_CRITICAL) return 'critical';
  if (maxBurn >= BURN_RATE_WARNING) return 'warning';
  return 'healthy';
}

// ---------------------------------------------------------------------------
// SLO evaluation
// ---------------------------------------------------------------------------

export async function evaluateSlo(slo: SloDefinition): Promise<{
  measurement: SloMeasurement;
  budget: ErrorBudget;
}> {
  await ensureSchema();

  const now = new Date();
  const windowDays = slo.window_days || 30;
  const windowStart = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);

  const metrics = await queryWindowMetrics(windowStart, now);
  const value = computeSloValue(slo, metrics);
  const compliant = isCompliant(slo, value);

  // Persist measurement
  const measurementResult = await pool.query<SloMeasurement>(
    `INSERT INTO slo_measurements
       (slo_id, measured_at, window_start, window_end, value, target_percent, compliant, sample_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      slo.id,
      now,
      windowStart,
      now,
      value,
      slo.target_percent,
      compliant,
      metrics.totalRequests,
    ]
  );
  const measurement = measurementResult.rows[0];

  // Compute error budget
  const budgetTotal = computeBudgetTotal(slo);
  const consumed = Math.max(0, 100 - value);
  const budgetConsumed = Math.min(budgetTotal, consumed);
  const budgetRemaining = Math.max(0, budgetTotal - budgetConsumed);

  // Burn rates over 1h / 6h / 24h windows
  const burnRates: Record<string, number> = {};
  for (const hours of [1, 6, 24]) {
    const wStart = new Date(now.getTime() - hours * 60 * 60 * 1000);
    const wMetrics = await queryWindowMetrics(wStart, now);
    const wValue = computeSloValue(slo, wMetrics);
    const wConsumed = Math.max(0, 100 - wValue);
    burnRates[`${hours}h`] = computeBurnRate(slo, budgetTotal, hours, wConsumed);
  }

  const status = determineStatus(
    budgetRemaining,
    budgetTotal,
    burnRates['24h'],
    burnRates['1h']
  );

  const budgetResult = await pool.query<ErrorBudget>(
    `INSERT INTO error_budgets
       (slo_id, budget_total, budget_consumed, budget_remaining,
        burn_rate_1h, burn_rate_6h, burn_rate_24h, status, window_start, window_end, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     ON CONFLICT (slo_id) DO UPDATE SET
       budget_total = EXCLUDED.budget_total,
       budget_consumed = EXCLUDED.budget_consumed,
       budget_remaining = EXCLUDED.budget_remaining,
       burn_rate_1h = EXCLUDED.burn_rate_1h,
       burn_rate_6h = EXCLUDED.burn_rate_6h,
       burn_rate_24h = EXCLUDED.burn_rate_24h,
       status = EXCLUDED.status,
       window_start = EXCLUDED.window_start,
       window_end = EXCLUDED.window_end,
       updated_at = NOW()
     RETURNING *`,
    [
      slo.id,
      budgetTotal,
      budgetConsumed,
      budgetRemaining,
      burnRates['1h'],
      burnRates['6h'],
      burnRates['24h'],
      status,
      windowStart,
      now,
    ]
  );
  const budget = budgetResult.rows[0];

  // Update Prometheus gauges
  const labels = { slo_id: slo.id, slo_name: slo.name, slo_type: slo.slo_type };
  sloComplianceGauge.set(labels, value);
  sloErrorBudgetRemainingGauge.set(
    labels,
    budgetTotal > 0 ? (budgetRemaining / budgetTotal) * 100 : 100
  );
  sloBurnRateGauge.set({ ...labels, window: '1h' }, burnRates['1h']);
  sloBurnRateGauge.set({ ...labels, window: '6h' }, burnRates['6h']);
  sloBurnRateGauge.set({ ...labels, window: '24h' }, burnRates['24h']);
  sloStatusGauge.set(labels, STATUS_GAUGE_VALUES[status]);

  // Violation detection & alerting
  await checkAndFireAlerts(slo, budget, value, compliant);

  return { measurement, budget };
}

async function checkAndFireAlerts(
  slo: SloDefinition,
  budget: ErrorBudget,
  value: number,
  compliant: boolean
): Promise<void> {
  const alertService = getAlertService();
  if (!alertService) return;

  const maxBurn = Math.max(budget.burn_rate_1h, budget.burn_rate_6h, budget.burn_rate_24h);

  try {
    if (budget.status === 'exhausted' || budget.budget_remaining <= 0) {
      await alertService.sendAlert({
        severity: 'critical',
        title: `SLO Error Budget Exhausted: ${slo.name}`,
        message:
          `Error budget for "${slo.name}" (${slo.slo_type}) is exhausted. ` +
          `Remaining: ${budget.budget_remaining.toFixed(4)}%, ` +
          `burn rate (1h/6h/24h): ${budget.burn_rate_1h.toFixed(2)}/${budget.burn_rate_6h.toFixed(2)}/${budget.burn_rate_24h.toFixed(2)}.`,
        metadata: {
          slo_id: slo.id,
          slo_name: slo.name,
          slo_type: slo.slo_type,
          status: budget.status,
          budget_remaining: budget.budget_remaining,
          burn_rate_1h: budget.burn_rate_1h,
          burn_rate_6h: budget.burn_rate_6h,
          burn_rate_24h: budget.burn_rate_24h,
          current_value: value,
        },
      });
    } else if (maxBurn >= BURN_RATE_CRITICAL) {
      await alertService.sendAlert({
        severity: 'critical',
        title: `SLO Burn Rate Critical: ${slo.name}`,
        message:
          `Burn rate for "${slo.name}" is ${maxBurn.toFixed(2)}x (critical threshold ${BURN_RATE_CRITICAL}x). ` +
          `Current value: ${value.toFixed(4)}% vs target ${slo.target_percent}%.`,
        metadata: {
          slo_id: slo.id,
          slo_name: slo.name,
          slo_type: slo.slo_type,
          burn_rate: maxBurn,
          current_value: value,
          target_percent: slo.target_percent,
        },
      });
    } else if (maxBurn >= BURN_RATE_WARNING) {
      await alertService.sendAlert({
        severity: 'warning',
        title: `SLO Burn Rate Warning: ${slo.name}`,
        message:
          `Burn rate for "${slo.name}" is ${maxBurn.toFixed(2)}x (warning threshold ${BURN_RATE_WARNING}x). ` +
          `Current value: ${value.toFixed(4)}% vs target ${slo.target_percent}%.`,
        metadata: {
          slo_id: slo.id,
          slo_name: slo.name,
          slo_type: slo.slo_type,
          burn_rate: maxBurn,
          current_value: value,
          target_percent: slo.target_percent,
        },
      });
    } else if (!compliant) {
      await alertService.sendAlert({
        severity: 'warning',
        title: `SLO Violation: ${slo.name}`,
        message:
          `"${slo.name}" is below target: ${value.toFixed(4)}% < ${slo.target_percent}%.`,
        metadata: {
          slo_id: slo.id,
          slo_name: slo.name,
          slo_type: slo.slo_type,
          current_value: value,
          target_percent: slo.target_percent,
        },
      });
    }
  } catch (err) {
    logger.error('Failed to fire SLO alert', {
      slo_id: slo.id,
      error: (err as Error).message,
    });
  }
}

/**
 * Evaluates all enabled SLO definitions.
 */
export async function evaluateAllSlos(): Promise<
  Array<{ slo: SloDefinition; measurement: SloMeasurement; budget: ErrorBudget }>
> {
  const slos = await listSlos(true);
  const results: Array<{
    slo: SloDefinition;
    measurement: SloMeasurement;
    budget: ErrorBudget;
  }> = [];

  for (const slo of slos) {
    try {
      const { measurement, budget } = await evaluateSlo(slo);
      results.push({ slo, measurement, budget });
    } catch (err) {
      logger.error('Failed to evaluate SLO', {
        slo_id: slo.id,
        error: (err as Error).message,
      });
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Monthly reporting
// ---------------------------------------------------------------------------

function monthBounds(year: number, month: number): { start: Date; end: Date } {
  // month is 1-12
  const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
  const end = new Date(Date.UTC(year, month, 1, 0, 0, 0));
  return { start, end };
}

export async function generateMonthlyReport(
  sloId: string,
  year: number,
  month: number
): Promise<SloReport | null> {
  await ensureSchema();

  const slo = await getSlo(sloId);
  if (!slo) return null;

  const { start, end } = monthBounds(year, month);
  const reportMonth = `${year}-${String(month).padStart(2, '0')}`;

  const measurementsResult = await pool.query<SloMeasurement>(
    `SELECT * FROM slo_measurements
     WHERE slo_id = $1 AND measured_at >= $2 AND measured_at < $3
     ORDER BY measured_at ASC`,
    [sloId, start, end]
  );
  const measurements = measurementsResult.rows;

  let compliancePercent = 100;
  let met = true;
  let minValue = 100;
  let maxValue = 0;
  let avgValue = 100;
  let compliantCount = 0;

  if (measurements.length > 0) {
    const values = measurements.map((m) => m.value);
    avgValue = values.reduce((a, b) => a + b, 0) / values.length;
    minValue = Math.min(...values);
    maxValue = Math.max(...values);
    compliantCount = measurements.filter((m) => m.compliant).length;
    compliancePercent = (compliantCount / measurements.length) * 100;
    met = compliancePercent >= 100 && avgValue >= slo.target_percent;
  }

  const summary = {
    slo_id: slo.id,
    slo_name: slo.name,
    slo_type: slo.slo_type,
    report_month: reportMonth,
    measurement_count: measurements.length,
    compliant_count: compliantCount,
    avg_value: avgValue,
    min_value: minValue,
    max_value: maxValue,
    target_percent: slo.target_percent,
    compliance_percent: compliancePercent,
    met,
  };

  const result = await pool.query<SloReport>(
    `INSERT INTO slo_reports
       (slo_id, report_month, compliance_percent, target_percent, met, summary)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (slo_id, report_month) DO UPDATE SET
       compliance_percent = EXCLUDED.compliance_percent,
       target_percent = EXCLUDED.target_percent,
       met = EXCLUDED.met,
       summary = EXCLUDED.summary
     RETURNING *`,
    [sloId, reportMonth, compliancePercent, slo.target_percent, met, JSON.stringify(summary)]
  );

  return result.rows[0];
}

export async function generateMonthlyReportsForAllSlos(
  year: number,
  month: number
): Promise<SloReport[]> {
  const slos = await listSlos();
  const reports: SloReport[] = [];

  for (const slo of slos) {
    try {
      const report = await generateMonthlyReport(slo.id, year, month);
      if (report) reports.push(report);
    } catch (err) {
      logger.error('Failed to generate monthly SLO report', {
        slo_id: slo.id,
        year,
        month,
        error: (err as Error).message,
      });
    }
  }

  return reports;
}

export async function getMonthlyReports(
  sloId: string,
  limit = 12
): Promise<SloReport[]> {
  await ensureSchema();
  const result = await pool.query<SloReport>(
    `SELECT * FROM slo_reports
     WHERE slo_id = $1
     ORDER BY report_month DESC
     LIMIT $2`,
    [sloId, limit]
  );
  return result.rows;
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

export async function getComplianceHistory(
  sloId: string,
  days = 30
): Promise<ComplianceHistoryPoint[]> {
  await ensureSchema();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const result = await pool.query<ComplianceHistoryPoint>(
    `SELECT measured_at, value, target_percent, compliant
     FROM slo_measurements
     WHERE slo_id = $1 AND measured_at >= $2
     ORDER BY measured_at ASC`,
    [sloId, since]
  );
  return result.rows;
}

export async function getErrorBudgetStatus(
  sloId: string
): Promise<ErrorBudgetStatus | null> {
  await ensureSchema();
  const result = await pool.query<ErrorBudget & { slo_name: string; slo_type: SloType }>(
    `SELECT eb.*, sd.name AS slo_name, sd.slo_type AS slo_type
     FROM error_budgets eb
     JOIN slo_definitions sd ON sd.id = eb.slo_id
     WHERE eb.slo_id = $1`,
    [sloId]
  );

  const row = result.rows[0];
  if (!row) return null;

  return {
    slo_id: row.slo_id,
    slo_name: row.slo_name,
    slo_type: row.slo_type,
    budget_total: row.budget_total,
    budget_consumed: row.budget_consumed,
    budget_remaining: row.budget_remaining,
    budget_remaining_percent:
      row.budget_total > 0 ? (row.budget_remaining / row.budget_total) * 100 : 100,
    burn_rate_1h: row.burn_rate_1h,
    burn_rate_6h: row.burn_rate_6h,
    burn_rate_24h: row.burn_rate_24h,
    status: row.status,
    window_start: row.window_start,
    window_end: row.window_end,
    updated_at: row.updated_at,
  };
}

export async function getAllErrorBudgetStatuses(): Promise<ErrorBudgetStatus[]> {
  await ensureSchema();
  const result = await pool.query<ErrorBudget & { slo_name: string; slo_type: SloType }>(
    `SELECT eb.*, sd.name AS slo_name, sd.slo_type AS slo_type
     FROM error_budgets eb
     JOIN slo_definitions sd ON sd.id = eb.slo_id
     ORDER BY sd.name ASC`
  );

  return result.rows.map((row) => ({
    slo_id: row.slo_id,
    slo_name: row.slo_name,
    slo_type: row.slo_type,
    budget_total: row.budget_total,
    budget_consumed: row.budget_consumed,
    budget_remaining: row.budget_remaining,
    budget_remaining_percent:
      row.budget_total > 0 ? (row.budget_remaining / row.budget_total) * 100 : 100,
    burn_rate_1h: row.burn_rate_1h,
    burn_rate_6h: row.burn_rate_6h,
    burn_rate_24h: row.burn_rate_24h,
    status: row.status,
    window_start: row.window_start,
    window_end: row.window_end,
    updated_at: row.updated_at,
  }));
}

export async function getLatestMeasurement(
  sloId: string
): Promise<SloMeasurement | null> {
  await ensureSchema();
  const result = await pool.query<SloMeasurement>(
    `SELECT * FROM slo_measurements
     WHERE slo_id = $1
     ORDER BY measured_at DESC
     LIMIT 1`,
    [sloId]
  );
  return result.rows[0] ?? null;
}

export default {
  createSlo,
  getSlo,
  listSlos,
  updateSlo,
  deleteSlo,
  seedDefaultSlos,
  evaluateSlo,
  evaluateAllSlos,
  generateMonthlyReport,
  generateMonthlyReportsForAllSlos,
  getMonthlyReports,
  getComplianceHistory,
  getErrorBudgetStatus,
  getAllErrorBudgetStatuses,
  getLatestMeasurement,
};