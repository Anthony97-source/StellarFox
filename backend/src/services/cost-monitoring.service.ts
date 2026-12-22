import { EventEmitter } from 'events';
import { v4 as uuidv4 } from 'uuid';
import { getAlertService } from './alert.service';
import { logger } from '../utils/logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CostProvider = 'aws' | 'gcp' | 'azure' | 'generic';

export interface CostRecord {
  id: string;
  provider: CostProvider;
  service: string;
  resourceId: string;
  resourceType?: string;
  customerId?: string;
  tags: Record<string, string>;
  amount: number;
  currency: string;
  usageQuantity?: number;
  usageUnit?: string;
  periodStart: string; // ISO date
  periodEnd: string; // ISO date
  granularity: 'hourly' | 'daily' | 'monthly';
  ingestedAt: string;
}

export interface CostAnomaly {
  id: string;
  detectedAt: string;
  periodStart: string;
  periodEnd: string;
  service?: string;
  resourceId?: string;
  customerId?: string;
  actualAmount: number;
  expectedAmount: number;
  deviationPercent: number;
  severity: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'acknowledged' | 'resolved';
  description: string;
}

export interface CostRecommendation {
  id: string;
  createdAt: string;
  type:
    | 'idle_resource'
    | 'underutilized_instance'
    | 'unattached_storage'
    | 'reserved_instance_candidate'
    | 'rightsizing'
    | 'other';
  service: string;
  resourceId: string;
  resourceType?: string;
  customerId?: string;
  estimatedMonthlySavings: number;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'applied' | 'dismissed';
  description: string;
  metadata: Record<string, any>;
}

export interface CostAllocationRule {
  id: string;
  name: string;
  tagKey: string;
  tagValue?: string;
  customerId: string;
  priority: number;
}

export interface BillingSourceConfig {
  provider: CostProvider;
  enabled: boolean;
  credentials?: Record<string, string>;
  region?: string;
  accountId?: string;
}

export interface CostMonitoringConfig {
  sources: BillingSourceConfig[];
  anomalyThresholdPercent: number;
  baselineWindowDays: number;
  forecastHorizonDays: number[];
  currency: string;
  allocationRules: CostAllocationRule[];
  reductionTarget?: {
    baselineMonthlySpend: number;
    targetReductionPercent: number;
    targetDate: string;
  };
}

export interface SpendSummary {
  total: number;
  currency: string;
  periodStart: string;
  periodEnd: string;
  byService: Record<string, number>;
  byCustomer: Record<string, number>;
  byResource: Record<string, number>;
  recordCount: number;
}

export interface TrendAnalysis {
  metric: 'day_over_day' | 'week_over_week' | 'month_over_month';
  currentPeriod: number;
  previousPeriod: number;
  changeAmount: number;
  changePercent: number;
  direction: 'up' | 'down' | 'flat';
}

export interface ForecastResult {
  generatedAt: string;
  horizonDays: number;
  method: 'linear' | 'seasonal';
  predictedTotal: number;
  dailyPredictions: Array<{ date: string; amount: number }>;
  confidence: number;
  currency: string;
}

export interface ReductionTargetStatus {
  baselineMonthlySpend: number;
  targetReductionPercent: number;
  targetDate: string;
  currentMonthlySpend: number;
  achievedReductionPercent: number;
  remainingReductionPercent: number;
  onTrack: boolean;
  projectedMonthlySpendAtTarget: number;
  monthsRemaining: number;
}

export interface IngestionResult {
  provider: CostProvider;
  recordsIngested: number;
  recordsSkipped: number;
  totalAmount: number;
  errors: string[];
}

// ---------------------------------------------------------------------------
// In-memory stores (replaceable with DB repositories)
// ---------------------------------------------------------------------------

const costRecords: CostRecord[] = [];
const costAnomalies: CostAnomaly[] = [];
const costRecommendations: CostRecommendation[] = [];
const allocationRules: CostAllocationRule[] = [];

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

function loadConfig(): CostMonitoringConfig {
  const threshold = Number(process.env.COST_ANOMALY_THRESHOLD_PERCENT || '25');
  const baselineWindow = Number(process.env.COST_BASELINE_WINDOW_DAYS || '30');
  const currency = process.env.COST_CURRENCY || 'USD';

  const sources: BillingSourceConfig[] = [
    {
      provider: 'aws',
      enabled: process.env.AWS_COST_EXPLORER_ENABLED === 'true',
      region: process.env.AWS_REGION,
      accountId: process.env.AWS_ACCOUNT_ID,
    },
    {
      provider: 'gcp',
      enabled: process.env.GCP_BILLING_ENABLED === 'true',
      accountId: process.env.GCP_PROJECT_ID,
    },
    {
      provider: 'generic',
      enabled: true,
    },
  ];

  const reductionTarget = process.env.COST_REDUCTION_TARGET_PERCENT
    ? {
        baselineMonthlySpend: Number(process.env.COST_BASELINE_MONTHLY_SPEND || '0'),
        targetReductionPercent: Number(process.env.COST_REDUCTION_TARGET_PERCENT),
        targetDate:
          process.env.COST_REDUCTION_TARGET_DATE ||
          new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString(),
      }
    : undefined;

  return {
    sources,
    anomalyThresholdPercent: Number.isFinite(threshold) ? threshold : 25,
    baselineWindowDays: Number.isFinite(baselineWindow) ? baselineWindow : 30,
    forecastHorizonDays: [30, 90],
    currency,
    allocationRules: [...allocationRules],
    reductionTarget,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setUTCHours(0, 0, 0, 0);
  return copy;
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d);
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function formatDate(d: Date): string {
  return startOfDay(d).toISOString().slice(0, 10);
}

function daysBetween(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / (24 * 60 * 60 * 1000));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function linearRegression(points: Array<{ x: number; y: number }>): { slope: number; intercept: number } {
  if (points.length === 0) return { slope: 0, intercept: 0 };
  if (points.length === 1) return { slope: 0, intercept: points[0].y };
  const n = points.length;
  const sumX = points.reduce((s, p) => s + p.x, 0);
  const sumY = points.reduce((s, p) => s + p.y, 0);
  const sumXY = points.reduce((s, p) => s + p.x * p.y, 0);
  const sumXX = points.reduce((s, p) => s + p.x * p.x, 0);
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return { slope: 0, intercept: sumY / n };
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept };
}

function resolveCustomerId(record: CostRecord, rules: CostAllocationRule[]): string | undefined {
  if (record.customerId) return record.customerId;
  const sorted = [...rules].sort((a, b) => a.priority - b.priority);
  for (const rule of sorted) {
    const tagValue = record.tags?.[rule.tagKey];
    if (tagValue === undefined) continue;
    if (rule.tagValue === undefined || rule.tagValue === tagValue) {
      return rule.customerId;
    }
  }
  return undefined;
}

function filterRecords(params: {
  start?: string;
  end?: string;
  service?: string;
  customerId?: string;
  resourceId?: string;
  provider?: CostProvider;
}): CostRecord[] {
  const start = params.start ? startOfDay(toDate(params.start)) : undefined;
  const end = params.end ? startOfDay(toDate(params.end)) : undefined;
  return costRecords.filter((r) => {
    const rs = startOfDay(toDate(r.periodStart));
    if (start && rs < start) return false;
    if (end && rs > end) return false;
    if (params.service && r.service !== params.service) return false;
    if (params.customerId && r.customerId !== params.customerId) return false;
    if (params.resourceId && r.resourceId !== params.resourceId) return false;
    if (params.provider && r.provider !== params.provider) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class CostMonitoringService extends EventEmitter {
  private config: CostMonitoringConfig;

  constructor(config?: Partial<CostMonitoringConfig>) {
    super();
    this.config = { ...loadConfig(), ...config };
    if (config?.allocationRules) {
      allocationRules.length = 0;
      allocationRules.push(...config.allocationRules);
    }
  }

  getConfig(): CostMonitoringConfig {
    return { ...this.config, allocationRules: [...allocationRules] };
  }

  // -------------------------------------------------------------------------
  // Allocation rules
  // -------------------------------------------------------------------------

  addAllocationRule(rule: Omit<CostAllocationRule, 'id'>): CostAllocationRule {
    const created: CostAllocationRule = { ...rule, id: uuidv4() };
    allocationRules.push(created);
    return created;
  }

  listAllocationRules(): CostAllocationRule[] {
    return [...allocationRules];
  }

  removeAllocationRule(id: string): boolean {
    const idx = allocationRules.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    allocationRules.splice(idx, 1);
    return true;
  }

  // -------------------------------------------------------------------------
  // Ingestion
  // -------------------------------------------------------------------------

  async ingestFromConfiguredSources(): Promise<IngestionResult[]> {
    const results: IngestionResult[] = [];
    for (const source of this.config.sources) {
      if (!source.enabled) continue;
      try {
        if (source.provider === 'aws') {
          results.push(await this.ingestFromAwsCostExplorer(source));
        } else if (source.provider === 'gcp') {
          results.push(await this.ingestFromGcpBilling(source));
        }
      } catch (err: any) {
        logger.error(`[cost-monitoring] ingestion failed for ${source.provider}: ${err?.message}`);
        results.push({
          provider: source.provider,
          recordsIngested: 0,
          recordsSkipped: 0,
          totalAmount: 0,
          errors: [err?.message || String(err)],
        });
      }
    }
    return results;
  }

  /**
   * AWS Cost Explorer ingestion. When the AWS SDK is available and credentials
   * are configured, this fetches daily cost-and-usage data grouped by service.
   * Otherwise it returns an empty result with a descriptive error.
   */
  async ingestFromAwsCostExplorer(source: BillingSourceConfig): Promise<IngestionResult> {
    const errors: string[] = [];
    let recordsIngested = 0;
    let recordsSkipped = 0;
    let totalAmount = 0;

    if (!source.enabled) {
      return { provider: 'aws', recordsIngested: 0, recordsSkipped: 0, totalAmount: 0, errors: ['AWS source disabled'] };
    }

    try {
      // Lazy require so the service can load without the SDK installed.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { CostExplorerClient, GetCostAndUsageCommand } = require('@aws-sdk/client-cost-explorer');
      const client = new CostExplorerClient({ region: source.region || process.env.AWS_REGION });

      const end = startOfDay(new Date());
      const start = addDays(end, -this.config.baselineWindowDays);

      const command = new GetCostAndUsageCommand({
        TimePeriod: { Start: formatDate(start), End: formatDate(end) },
        Granularity: 'DAILY',
        Metrics: ['UnblendedCost'],
        GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
      });

      const response = await client.send(command);
      const resultsByTime = response?.ResultsByTime || [];

      for (const day of resultsByTime) {
        const periodStart = day.TimePeriod?.Start;
        const periodEnd = day.TimePeriod?.End;
        if (!periodStart || !periodEnd) continue;
        for (const group of day.Groups || []) {
          const service = group.Keys?.[0] || 'unknown';
          const amount = Number(group.Metrics?.UnblendedCost?.Amount || '0');
          if (!Number.isFinite(amount)) {
            recordsSkipped++;
            continue;
          }
          this.recordCost({
            provider: 'aws',
            service,
            resourceId: `aws:${service}`,
            resourceType: 'service',
            tags: {},
            amount,
            currency: group.Metrics?.UnblendedCost?.Unit || this.config.currency,
            periodStart,
            periodEnd,
            granularity: 'daily',
          });
          recordsIngested++;
          totalAmount += amount;
        }
      }
    } catch (err: any) {
      errors.push(err?.message || String(err));
    }

    return { provider: 'aws', recordsIngested, recordsSkipped, totalAmount: round2(totalAmount), errors };
  }

  /**
   * GCP Billing ingestion. Uses the Cloud Billing BigQuery export when
   * configured; otherwise returns an empty result with a descriptive error.
   */
  async ingestFromGcpBilling(source: BillingSourceConfig): Promise<IngestionResult> {
    const errors: string[] = [];
    let recordsIngested = 0;
    let recordsSkipped = 0;
    let totalAmount = 0;

    if (!source.enabled) {
      return { provider: 'gcp', recordsIngested: 0, recordsSkipped: 0, totalAmount: 0, errors: ['GCP source disabled'] };
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { BigQuery } = require('@google-cloud/bigquery');
      const bigquery = new BigQuery({ projectId: source.accountId || process.env.GCP_PROJECT_ID });
      const dataset = process.env.GCP_BILLING_DATASET;
      const table = process.env.GCP_BILLING_TABLE;
      if (!dataset || !table) {
        throw new Error('GCP_BILLING_DATASET and GCP_BILLING_TABLE must be configured');
      }

      const end = startOfDay(new Date());
      const start = addDays(end, -this.config.baselineWindowDays);

      const query = `
        SELECT
          DATE(usage_start_time) AS usage_date,
          service.description AS service,
          SUM(cost) AS cost,
          currency
        FROM \`${source.accountId || process.env.GCP_PROJECT_ID}.${dataset}.${table}\`
        WHERE DATE(usage_start_time) BETWEEN @start AND @end
        GROUP BY usage_date, service, currency
        ORDER BY usage_date
      `;

      const [rows] = await bigquery.query({
        query,
        params: { start: formatDate(start), end: formatDate(end) },
      });

      for (const row of rows || []) {
        const amount = Number(row.cost || 0);
        if (!Number.isFinite(amount)) {
          recordsSkipped++;
          continue;
        }
        const periodStart = formatDate(toDate(row.usage_date?.value || row.usage_date));
        this.recordCost({
          provider: 'gcp',
          service: row.service || 'unknown',
          resourceId: `gcp:${row.service || 'unknown'}`,
          resourceType: 'service',
          tags: {},
          amount,
          currency: row.currency || this.config.currency,
          periodStart,
          periodEnd: formatDate(addDays(toDate(periodStart), 1)),
          granularity: 'daily',
        });
        recordsIngested++;
        totalAmount += amount;
      }
    } catch (err: any) {
      errors.push(err?.message || String(err));
    }

    return { provider: 'gcp', recordsIngested, recordsSkipped, totalAmount: round2(totalAmount), errors };
  }

  /**
   * Generic CSV/JSON import endpoint. Accepts an array of raw records or a CSV
   * string. Expected fields: provider, service, resourceId, resourceType,
   * customerId, tags, amount, currency, periodStart, periodEnd, granularity.
   */
  importCostData(input: string | Array<Record<string, any>>): IngestionResult {
    const errors: string[] = [];
    let recordsIngested = 0;
    let recordsSkipped = 0;
    let totalAmount = 0;

    let rows: Array<Record<string, any>> = [];
    if (typeof input === 'string') {
      try {
        const trimmed = input.trim();
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
          const parsed = JSON.parse(trimmed);
          rows = Array.isArray(parsed) ? parsed : [parsed];
        } else {
          rows = this.parseCsv(trimmed);
        }
      } catch (err: any) {
        errors.push(`parse error: ${err?.message || String(err)}`);
        return { provider: 'generic', recordsIngested: 0, recordsSkipped: 0, totalAmount: 0, errors };
      }
    } else if (Array.isArray(input)) {
      rows = input;
    }

    for (const row of rows) {
      try {
        const amount = Number(row.amount);
        if (!Number.isFinite(amount)) {
          recordsSkipped++;
          continue;
        }
        const periodStart = row.periodStart || row.period_start || row.date;
        if (!periodStart) {
          recordsSkipped++;
          continue;
        }
        const periodEnd =
          row.periodEnd || row.period_end || formatDate(addDays(toDate(periodStart), 1));

        let tags: Record<string, string> = {};
        if (row.tags) {
          if (typeof row.tags === 'string') {
            try {
              tags = JSON.parse(row.tags);
            } catch {
              tags = {};
            }
          } else if (typeof row.tags === 'object') {
            tags = row.tags;
          }
        }

        this.recordCost({
          provider: (row.provider as CostProvider) || 'generic',
          service: row.service || 'unknown',
          resourceId: row.resourceId || row.resource_id || `generic:${row.service || 'unknown'}`,
          resourceType: row.resourceType || row.resource_type,
          customerId: row.customerId || row.customer_id,
          tags,
          amount,
          currency: row.currency || this.config.currency,
          usageQuantity: row.usageQuantity !== undefined ? Number(row.usageQuantity) : undefined,
          usageUnit: row.usageUnit || row.usage_unit,
          periodStart: formatDate(toDate(periodStart)),
          periodEnd: formatDate(toDate(periodEnd)),
          granularity: (row.granularity as CostRecord['granularity']) || 'daily',
        });
        recordsIngested++;
        totalAmount += amount;
      } catch (err: any) {
        recordsSkipped++;
        errors.push(err?.message || String(err));
      }
    }

    return { provider: 'generic', recordsIngested, recordsSkipped, totalAmount: round2(totalAmount), errors };
  }

  private parseCsv(csv: string): Array<Record<string, any>> {
    const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const headers = this.splitCsvLine(lines[0]).map((h) => h.trim());
    const rows: Array<Record<string, any>> = [];
    for (let i = 1; i < lines.length; i++) {
      const values = this.splitCsvLine(lines[i]);
      const row: Record<string, any> = {};
      headers.forEach((h, idx) => {
        row[h] = values[idx] !== undefined ? values[idx].trim() : '';
      });
      rows.push(row);
    }
    return rows;
  }

  private splitCsvLine(line: string): string[] {
    const result: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        result.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    result.push(current);
    return result;
  }

  recordCost(input: Omit<CostRecord, 'id' | 'ingestedAt'>): CostRecord {
    const record: CostRecord = {
      ...input,
      id: uuidv4(),
      ingestedAt: new Date().toISOString(),
    };
    record.customerId = resolveCustomerId(record, allocationRules);
    costRecords.push(record);
    return record;
  }

  // -------------------------------------------------------------------------
  // Aggregation
  // -------------------------------------------------------------------------

  getSpendSummary(params: {
    start?: string;
    end?: string;
    service?: string;
    customerId?: string;
    resourceId?: string;
    provider?: CostProvider;
  }): SpendSummary {
    const records = filterRecords(params);
    const byService: Record<string, number> = {};
    const byCustomer: Record<string, number> = {};
    const byResource: Record<string, number> = {};
    let total = 0;

    for (const r of records) {
      total += r.amount;
      byService[r.service] = round2((byService[r.service] || 0) + r.amount);
      byResource[r.resourceId] = round2((byResource[r.resourceId] || 0) + r.amount);
      const cust = r.customerId || 'unallocated';
      byCustomer[cust] = round2((byCustomer[cust] || 0) + r.amount);
    }

    const start = params.start || (records.length ? records.reduce((min, r) => (r.periodStart < min ? r.periodStart : min), records[0].periodStart) : formatDate(new Date()));
    const end = params.end || (records.length ? records.reduce((max, r) => (r.periodStart > max ? r.periodStart : max), records[0].periodStart) : formatDate(new Date()));

    return {
      total: round2(total),
      currency: this.config.currency,
      periodStart: start,
      periodEnd: end,
      byService,
      byCustomer,
      byResource,
      recordCount: records.length,
    };
  }

  getSpendByService(start?: string, end?: string): Record<string, number> {
    return this.getSpendSummary({ start, end }).byService;
  }

  getSpendByCustomer(start?: string, end?: string): Record<string, number> {
    return this.getSpendSummary({ start, end }).byCustomer;
  }

  getSpendByResource(start?: string, end?: string): Record<string, number> {
    return this.getSpendSummary({ start, end }).byResource;
  }

  getCustomerCost(customerId: string, start?: string, end?: string): number {
    return this.getSpendSummary({ customerId, start, end }).total;
  }

  // -------------------------------------------------------------------------
  // Trend analysis
  // -------------------------------------------------------------------------

  analyzeTrend(
    metric: TrendAnalysis['metric'],
    params: { service?: string; customerId?: string; endDate?: string } = {}
  ): TrendAnalysis {
    const end = params.endDate ? startOfDay(toDate(params.endDate)) : startOfDay(new Date());
    let currentStart: Date;
    let previousStart: Date;
    let previousEnd: Date;

    if (metric === 'day_over_day') {
      currentStart = addDays(end, -1);
      previousStart = addDays(end, -2);
      previousEnd = addDays(end, -1);
    } else if (metric === 'week_over_week') {
      currentStart = addDays(end, -7);
      previousStart = addDays(end, -14);
      previousEnd = addDays(end, -7);
    } else {
      currentStart = addDays(end, -30);
      previousStart = addDays(end, -60);
      previousEnd = addDays(end, -30);
    }

    const current = this.getSpendSummary({
      start: formatDate(currentStart),
      end: formatDate(end),
      service: params.service,
      customerId: params.customerId,
    }).total;

    const previous = this.getSpendSummary({
      start: formatDate(previousStart),
      end: formatDate(previousEnd),
      service: params.service,
      customerId: params.customerId,
    }).total;

    const changeAmount = round2(current - previous);
    const changePercent = previous > 0 ? round2((changeAmount / previous) * 100) : current > 0 ? 100 : 0;
    const direction: TrendAnalysis['direction'] =
      Math.abs(changePercent) < 0.5 ? 'flat' : changeAmount > 0 ? 'up' : 'down';

    return {
      metric,
      currentPeriod: current,
      previousPeriod: previous,
      changeAmount,
      changePercent,
      direction,
    };
  }

  // -------------------------------------------------------------------------
  // Forecasting
  // -------------------------------------------------------------------------

  forecast(
    horizonDays: number,
    params: { service?: string; customerId?: string; method?: 'linear' | 'seasonal' } = {}
  ): ForecastResult {
    const method = params.method || 'linear';
    const end = startOfDay(new Date());
    const lookback = Math.max(this.config.baselineWindowDays, 30);
    const start = addDays(end, -lookback);

    const records = filterRecords({
      start: formatDate(start),
      end: formatDate(end),
      service: params.service,
      customerId: params.customerId,
    });

    // Aggregate daily totals
    const dailyTotals = new Map<string, number>();
    for (const r of records) {
      const key = formatDate(toDate(r.periodStart));
      dailyTotals.set(key, (dailyTotals.get(key) || 0) + r.amount);
    }

    const series: Array<{ x: number; y: number; date: string }> = [];
    for (let i = 0; i <= lookback; i++) {
      const d = addDays(start, i);
      const key = formatDate(d);
      series.push({ x: i, y: dailyTotals.get(key) || 0, date: key });
    }

    const predictions: Array<{ date: string; amount: number }> = [];
    let predictedTotal = 0;
    let confidence = 0.5;

    if (method === 'seasonal' && series.length >= 14) {
      // Weekly seasonality: average by day-of-week plus linear trend on residuals.
      const byDow: number[][] = Array.from({ length: 7 }, () => []);
      for (const p of series) {
        const dow = toDate(p.date).getUTCDay();
        byDow[dow].push(p.y);
      }
      const dowAvg = byDow.map((vals) => mean(vals));
      const overallAvg = mean(series.map((s) => s.y));
      const seasonalFactor = dowAvg.map((v) => (overallAvg > 0 ? v / overallAvg : 1));

      const residuals = series.map((p) => {
        const dow = toDate(p.date).getUTCDay();
        const factor = seasonalFactor[dow] || 1;
        return { x: p.x, y: factor > 0 ? p.y / factor : p.y };
      });
      const { slope, intercept } = linearRegression(residuals);

      for (let i = 1; i <= horizonDays; i++) {
        const d = addDays(end, i);
        const x = lookback + i;
        const dow = d.getUTCDay();
        const base = Math.max(0, intercept + slope * x);
        const amount = round2(base * (seasonalFactor[dow] || 1));
        predictions.push({ date: formatDate(d), amount });
        predictedTotal += amount;
      }
      const residualStd = stdDev(residuals.map((r) => r.y - (intercept + slope * r.x)));
      const avg = mean(residuals.map((r) => r.y));
      confidence = avg > 0 ? Math.max(0.3, Math.min(0.95, 1 - residualStd / avg)) : 0.5;
    } else {
      const { slope, intercept } = linearRegression(series.map((s) => ({ x: s.x, y: s.y })));
      for (let i = 1; i <= horizonDays; i++) {
        const d = addDays(end, i);
        const x = lookback + i;
        const amount = round2(Math.max(0, intercept + slope * x));
        predictions.push({ date: formatDate(d), amount });
        predictedTotal += amount;
      }
      const residualStd = stdDev(series.map((s) => s.y - (intercept + slope * s.x)));
      const avg = mean(series.map((s) => s.y));
      confidence = avg > 0 ? Math.max(0.3, Math.min(0.95, 1 - residualStd / avg)) : 0.5;
    }

    return {
      generatedAt: new Date().toISOString(),
      horizonDays,
      method,
      predictedTotal: round2(predictedTotal),
      dailyPredictions: predictions,
      confidence: round2(confidence),
      currency: this.config.currency,
    };
  }

  forecastAllHorizons(params: { service?: string; customerId?: string } = {}): ForecastResult[] {
    return this.config.forecastHorizonDays.map((days) => this.forecast(days, params));
  }

  // -------------------------------------------------------------------------
  // Anomaly detection
  // -------------------------------------------------------------------------

  async detectAnomalies(params: { service?: string; customerId?: string; lookbackDays?: number } = {}): Promise<CostAnomaly[]> {
    const lookback = params.lookbackDays || this.config.baselineWindowDays;
    const end = startOfDay(new Date());
    const start = addDays(end, -lookback);
    const threshold = this.config.anomalyThresholdPercent;

    const records = filterRecords({
      start: formatDate(start),
      end: formatDate(end),
      service: params.service,
      customerId: params.customerId,
    });

    // Group by service + resource + customer + day
    const groups = new Map<string, Map<string, number>>();
    for (const r of records) {
      const key = `${r.service}|${r.resourceId}|${r.customerId || 'unallocated'}`;
      if (!groups.has(key)) groups.set(key, new Map());
      const day = formatDate(toDate(r.periodStart));
      const dayMap = groups.get(key)!;
      dayMap.set(day, (dayMap.get(day) || 0) + r.amount);
    }

    const detected: CostAnomaly[] = [];
    const todayKey = formatDate(end);

    for (const [key, dayMap] of groups.entries()) {
      const [service, resourceId, customerId] = key.split('|');
      const sortedDays = Array.from(dayMap.keys()).sort();
      if (sortedDays.length < 3) continue;

      // Baseline: all days except the most recent day
      const baselineDays = sortedDays.filter((d) => d !== todayKey);
      if (baselineDays.length < 2) continue;
      const baselineValues = baselineDays.map((d) => dayMap.get(d) || 0);
      const baselineMean = mean(baselineValues);
      const baselineStd = stdDev(baselineValues);

      const latestDay = sortedDays[sortedDays.length - 1];
      const actual = dayMap.get(latestDay) || 0;

      // Expected = baseline mean; allow for std-based tolerance
      const expected = baselineMean;
      if (expected <= 0) continue;

      const deviationPercent = round2(((actual - expected) / expected) * 100);
      if (Math.abs(deviationPercent) < threshold) continue;

      // Also require deviation beyond 2 std devs when we have enough data
      if (baselineValues.length >= 5 && baselineStd > 0) {
        const zScore = Math.abs(actual - expected) / baselineStd;
        if (zScore < 2) continue;
      }

      const severity: CostAnomaly['severity'] =
        Math.abs(deviationPercent) >= 200
          ? 'critical'
          : Math.abs(deviationPercent) >= 100
          ? 'high'
          : Math.abs(deviationPercent) >= 50
          ? 'medium'
          : 'low';

      const anomaly: CostAnomaly = {
        id: uuidv4(),
        detectedAt: new Date().toISOString(),
        periodStart: latestDay,
        periodEnd: formatDate(addDays(toDate(latestDay), 1)),
        service,
        resourceId,
        customerId: customerId === 'unallocated' ? undefined : customerId,
        actualAmount: round2(actual),
        expectedAmount: round2(expected),
        deviationPercent,
        severity,
        status: 'open',
        description: `Spend for ${service} (${resourceId}) on ${latestDay} was ${round2(actual)} vs expected ${round2(expected)} (${deviationPercent}% deviation).`,
      };

      costAnomalies.push(anomaly);
      detected.push(anomaly);

      await this.triggerAnomalyAlert(anomaly);
    }

    return detected;
  }

  private async triggerAnomalyAlert(anomaly: CostAnomaly): Promise<void> {
    try {
      const alertService = getAlertService();
      if (!alertService) return;
      const message = `Cost anomaly detected: ${anomaly.description}`;
      if (typeof (alertService as any).sendAlert === 'function') {
        await (alertService as any).sendAlert({
          type: 'cost_anomaly',
          severity: anomaly.severity,
          title: `Cost Anomaly: ${anomaly.service || 'unknown'}`,
          message,
          metadata: {
            anomalyId: anomaly.id,
            service: anomaly.service,
            resourceId: anomaly.resourceId,
            customerId: anomaly.customerId,
            actualAmount: anomaly.actualAmount,
            expectedAmount: anomaly.expectedAmount,
            deviationPercent: anomaly.de