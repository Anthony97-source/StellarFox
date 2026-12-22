import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import { getAlertService } from './alert.service';
import { getDatabase } from '../db/connection';
import { getMetrics } from '../utils/metrics';
import { logger } from '../utils/logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CheckType =
  | 'http'
  | 'user_flow'
  | 'websocket'
  | 'database'
  | 'third_party';

export type CheckStatus = 'enabled' | 'disabled';

export interface HttpAssertion {
  status?: number;
  statusRange?: [number, number];
  bodyContains?: string;
  bodyNotContains?: string;
  jsonPath?: { path: string; equals?: unknown; exists?: boolean };
  maxLatencyMs?: number;
  header?: { name: string; equals?: string; exists?: boolean };
}

export interface HttpCheckConfig {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  assertions?: HttpAssertion[];
}

export interface UserFlowStep {
  name: string;
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  assertions?: HttpAssertion[];
  extract?: Record<string, string>; // variable name -> json path
}

export interface UserFlowConfig {
  steps: UserFlowStep[];
  variables?: Record<string, string>;
  timeoutMs?: number;
}

export interface WebSocketCheckConfig {
  url: string;
  headers?: Record<string, string>;
  authMessage?: unknown;
  subscribeMessage?: unknown;
  pingMessage?: unknown;
  pongExpectation?: string;
  timeoutMs?: number;
  closeTimeoutMs?: number;
}

export interface DatabaseCheckConfig {
  connectionString?: string;
  query?: string;
  timeoutMs?: number;
  maxLatencyMs?: number;
}

export interface ThirdPartyCheckConfig {
  url: string;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  assertions?: HttpAssertion[];
  provider?: string;
}

export type CheckConfig =
  | HttpCheckConfig
  | UserFlowConfig
  | WebSocketCheckConfig
  | DatabaseCheckConfig
  | ThirdPartyCheckConfig;

export interface SyntheticCheck {
  id: string;
  name: string;
  description?: string;
  type: CheckType;
  config: CheckConfig;
  regions: string[];
  intervalSeconds: number;
  enabled: boolean;
  status: CheckStatus;
  consecutiveFailureThreshold: number;
  latencyThresholdMs?: number;
  tags?: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SyntheticCheckResult {
  id: string;
  checkId: string;
  region: string;
  scheduledAt: Date;
  executedAt: Date;
  success: boolean;
  statusCode?: number;
  latencyMs: number;
  error?: string;
  details?: Record<string, unknown>;
  missed?: boolean;
}

export interface UptimeDaily {
  checkId: string;
  region: string;
  date: string; // YYYY-MM-DD (UTC)
  totalRuns: number;
  successfulRuns: number;
  failedRuns: number;
  missedRuns: number;
  uptimePercent: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  updatedAt: Date;
}

export interface UptimeSummary {
  checkId: string;
  region: string;
  from: Date;
  to: Date;
  totalRuns: number;
  successfulRuns: number;
  failedRuns: number;
  missedRuns: number;
  uptimePercent: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  days: UptimeDaily[];
}

export interface ResultFilters {
  checkId?: string;
  region?: string;
  from?: Date;
  to?: Date;
  success?: boolean;
  limit?: number;
  offset?: number;
}

export interface CreateCheckInput {
  name: string;
  description?: string;
  type: CheckType;
  config: CheckConfig;
  regions?: string[];
  intervalSeconds?: number;
  enabled?: boolean;
  consecutiveFailureThreshold?: number;
  latencyThresholdMs?: number;
  tags?: string[];
}

export type UpdateCheckInput = Partial<CreateCheckInput>;

export interface SchedulerOptions {
  concurrency?: number;
  lockTtlMs?: number;
  lockKey?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_REGIONS = ['us-east', 'us-west', 'eu-west', 'ap-southeast'];
const DEFAULT_INTERVAL_SECONDS = 60;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_CONSECUTIVE_FAILURE_THRESHOLD = 3;
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_LOCK_TTL_MS = 55_000;
const DEFAULT_LOCK_KEY = 'synthetic-monitoring:scheduler:lock';
const SCHEDULER_TICK_MS = 60_000;
const MISSED_RUN_GRACE_MS = 15_000;

// ---------------------------------------------------------------------------
// In-memory stores (backed by DB when available)
// ---------------------------------------------------------------------------

const checks = new Map<string, SyntheticCheck>();
const results: SyntheticCheckResult[] = [];
const uptimeDaily = new Map<string, UptimeDaily>();
const consecutiveFailures = new Map<string, number>(); // `${checkId}:${region}` -> count
const lastAlertAt = new Map<string, number>(); // `${checkId}:${region}` -> timestamp

const events = new EventEmitter();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function now(): Date {
  return new Date();
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function uptimeKey(checkId: string, region: string, date: string): string {
  return `${checkId}:${region}:${date}`;
}

function failureKey(checkId: string, region: string): string {
  return `${checkId}:${region}`;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function interpolate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => vars[key] ?? '');
}

function getByPath(obj: unknown, path: string): unknown {
  const parts = path.replace(/^\$\.?/, '').split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ response: Response; latencyMs: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    return { response, latencyMs: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

function evaluateAssertions(
  assertions: HttpAssertion[] | undefined,
  response: Response,
  bodyText: string,
  latencyMs: number,
): { ok: boolean; error?: string } {
  if (!assertions || assertions.length === 0) return { ok: true };

  let parsedJson: unknown;
  let jsonParsed = false;
  const getJson = () => {
    if (!jsonParsed) {
      jsonParsed = true;
      try {
        parsedJson = JSON.parse(bodyText);
      } catch {
        parsedJson = undefined;
      }
    }
    return parsedJson;
  };

  for (const a of assertions) {
    if (a.status !== undefined && response.status !== a.status) {
      return { ok: false, error: `Expected status ${a.status}, got ${response.status}` };
    }
    if (a.statusRange) {
      const [lo, hi] = a.statusRange;
      if (response.status < lo || response.status > hi) {
        return { ok: false, error: `Status ${response.status} outside range [${lo}, ${hi}]` };
      }
    }
    if (a.bodyContains !== undefined && !bodyText.includes(a.bodyContains)) {
      return { ok: false, error: `Body does not contain "${a.bodyContains}"` };
    }
    if (a.bodyNotContains !== undefined && bodyText.includes(a.bodyNotContains)) {
      return { ok: false, error: `Body unexpectedly contains "${a.bodyNotContains}"` };
    }
    if (a.header) {
      const val = response.headers.get(a.header.name);
      if (a.header.exists !== undefined) {
        if (a.header.exists && val == null) {
          return { ok: false, error: `Missing header ${a.header.name}` };
        }
        if (!a.header.exists && val != null) {
          return { ok: false, error: `Header ${a.header.name} should not exist` };
        }
      }
      if (a.header.equals !== undefined && val !== a.header.equals) {
        return { ok: false, error: `Header ${a.header.name} expected "${a.header.equals}", got "${val}"` };
      }
    }
    if (a.jsonPath) {
      const json = getJson();
      const value = getByPath(json, a.jsonPath.path);
      if (a.jsonPath.exists !== undefined) {
        if (a.jsonPath.exists && value === undefined) {
          return { ok: false, error: `JSON path ${a.jsonPath.path} does not exist` };
        }
        if (!a.jsonPath.exists && value !== undefined) {
          return { ok: false, error: `JSON path ${a.jsonPath.path} should not exist` };
        }
      }
      if (a.jsonPath.equals !== undefined && value !== a.jsonPath.equals) {
        return { ok: false, error: `JSON path ${a.jsonPath.path} expected ${JSON.stringify(a.jsonPath.equals)}, got ${JSON.stringify(value)}` };
      }
    }
    if (a.maxLatencyMs !== undefined && latencyMs > a.maxLatencyMs) {
      return { ok: false, error: `Latency ${latencyMs}ms exceeded ${a.maxLatencyMs}ms` };
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export function createCheck(input: CreateCheckInput): SyntheticCheck {
  if (!input.name || !input.type || !input.config) {
    throw new Error('name, type and config are required');
  }
  const id = randomUUID();
  const ts = now();
  const check: SyntheticCheck = {
    id,
    name: input.name,
    description: input.description,
    type: input.type,
    config: input.config,
    regions: input.regions && input.regions.length > 0 ? input.regions : [...DEFAULT_REGIONS],
    intervalSeconds: input.intervalSeconds ?? DEFAULT_INTERVAL_SECONDS,
    enabled: input.enabled ?? true,
    status: input.enabled === false ? 'disabled' : 'enabled',
    consecutiveFailureThreshold:
      input.consecutiveFailureThreshold ?? DEFAULT_CONSECUTIVE_FAILURE_THRESHOLD,
    latencyThresholdMs: input.latencyThresholdMs,
    tags: input.tags,
    createdAt: ts,
    updatedAt: ts,
  };
  checks.set(id, check);
  logger.info('synthetic.check.created', { checkId: id, type: check.type, name: check.name });
  events.emit('check:created', check);
  return check;
}

export function getCheck(id: string): SyntheticCheck | undefined {
  return checks.get(id);
}

export function listChecks(filters?: { enabled?: boolean; type?: CheckType; tag?: string }): SyntheticCheck[] {
  let out = Array.from(checks.values());
  if (filters?.enabled !== undefined) out = out.filter((c) => c.enabled === filters.enabled);
  if (filters?.type) out = out.filter((c) => c.type === filters.type);
  if (filters?.tag) out = out.filter((c) => c.tags?.includes(filters.tag!));
  return out;
}

export function updateCheck(id: string, input: UpdateCheckInput): SyntheticCheck {
  const existing = checks.get(id);
  if (!existing) throw new Error(`Synthetic check ${id} not found`);
  const updated: SyntheticCheck = {
    ...existing,
    ...input,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: now(),
  };
  if (input.enabled !== undefined) {
    updated.status = input.enabled ? 'enabled' : 'disabled';
  }
  checks.set(id, updated);
  logger.info('synthetic.check.updated', { checkId: id });
  events.emit('check:updated', updated);
  return updated;
}

export function deleteCheck(id: string): boolean {
  const existed = checks.delete(id);
  if (existed) {
    logger.info('synthetic.check.deleted', { checkId: id });
    events.emit('check:deleted', id);
  }
  return existed;
}

// ---------------------------------------------------------------------------
// Executors
// ---------------------------------------------------------------------------

interface ExecResult {
  success: boolean;
  statusCode?: number;
  latencyMs: number;
  error?: string;
  details?: Record<string, unknown>;
}

async function executeHttpCheck(config: HttpCheckConfig): Promise<ExecResult> {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const { response, latencyMs } = await fetchWithTimeout(
      config.url,
      {
        method: config.method ?? 'GET',
        headers: config.headers,
        body: config.body,
      },
      timeoutMs,
    );
    const bodyText = await response.text().catch(() => '');
    const assertion = evaluateAssertions(config.assertions, response, bodyText, latencyMs);
    const ok = response.ok && assertion.ok;
    return {
      success: ok,
      statusCode: response.status,
      latencyMs,
      error: ok ? undefined : assertion.error ?? `HTTP ${response.status}`,
      details: { url: config.url, method: config.method ?? 'GET' },
    };
  } catch (err) {
    return {
      success: false,
      latencyMs: timeoutMs,
      error: err instanceof Error ? err.message : String(err),
      details: { url: config.url },
    };
  }
}

async function executeUserFlowCheck(config: UserFlowConfig): Promise<ExecResult> {
  const vars: Record<string, string> = { ...(config.variables ?? {}) };
  const totalTimeout = config.timeoutMs ?? DEFAULT_TIMEOUT_MS * config.steps.length;
  const start = Date.now();
  const stepDetails: Array<Record<string, unknown>> = [];

  for (const step of config.steps) {
    const elapsed = Date.now() - start;
    const remaining = totalTimeout - elapsed;
    if (remaining <= 0) {
      return {
        success: false,
        latencyMs: elapsed,
        error: `User flow timed out before step "${step.name}"`,
        details: { steps: stepDetails },
      };
    }
    const stepTimeout = Math.min(step.timeoutMs ?? DEFAULT_TIMEOUT_MS, remaining);
    const url = interpolate(step.url, vars);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(step.headers ?? {})) {
      headers[k] = interpolate(v, vars);
    }
    const body = step.body ? interpolate(step.body, vars) : undefined;

    try {
      const { response, latencyMs } = await fetchWithTimeout(
        url,
        { method: step.method ?? 'GET', headers, body },
        stepTimeout,
      );
      const bodyText = await response.text().catch(() => '');
      const assertion = evaluateAssertions(step.assertions, response, bodyText, latencyMs);
      stepDetails.push({ name: step.name, status: response.status, latencyMs, ok: response.ok && assertion.ok });

      if (!response.ok || !assertion.ok) {
        return {
          success: false,
          statusCode: response.status,
          latencyMs: Date.now() - start,
          error: `Step "${step.name}" failed: ${assertion.error ?? `HTTP ${response.status}`}`,
          details: { steps: stepDetails },
        };
      }

      if (step.extract) {
        let json: unknown;
        try {
          json = JSON.parse(bodyText);
        } catch {
          json = undefined;
        }
        for (const [varName, path] of Object.entries(step.extract)) {
          const val = getByPath(json, path);
          if (val !== undefined) vars[varName] = String(val);
        }
      }
    } catch (err) {
      stepDetails.push({ name: step.name, ok: false, error: err instanceof Error ? err.message : String(err) });
      return {
        success: false,
        latencyMs: Date.now() - start,
        error: `Step "${step.name}" error: ${err instanceof Error ? err.message : String(err)}`,
        details: { steps: stepDetails },
      };
    }
  }

  return {
    success: true,
    latencyMs: Date.now() - start,
    details: { steps: stepDetails },
  };
}

async function executeWebSocketCheck(config: WebSocketCheckConfig): Promise<ExecResult> {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const start = Date.now();

  return new Promise<ExecResult>((resolve) => {
    let settled = false;
    let ws: WebSocket | undefined;

    const finish = (res: ExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ success: false, latencyMs: Date.now() - start, error: 'WebSocket check timed out' });
    }, timeoutMs);

    try {
      // Node 22+ provides a global WebSocket; fall back to dynamic import if needed.
      const WSImpl: typeof WebSocket =
        (globalThis as unknown as { WebSocket?: typeof WebSocket }).WebSocket ??
        (require('ws') as typeof WebSocket);
      ws = new WSImpl(config.url, { headers: config.headers } as unknown as string[]);

      ws.addEventListener('open', () => {
        if (config.authMessage !== undefined) {
          ws!.send(typeof config.authMessage === 'string' ? config.authMessage : JSON.stringify(config.authMessage));
        }
        if (config.subscribeMessage !== undefined) {
          ws!.send(
            typeof config.subscribeMessage === 'string'
              ? config.subscribeMessage
              : JSON.stringify(config.subscribeMessage),
          );
        }
        if (config.pingMessage !== undefined) {
          ws!.send(typeof config.pingMessage === 'string' ? config.pingMessage : JSON.stringify(config.pingMessage));
        } else {
          // No explicit ping; consider connection + subscribe a success.
          finish({ success: true, latencyMs: Date.now() - start, details: { url: config.url } });
        }
      });

      ws.addEventListener('message', (event: MessageEvent) => {
        const data = typeof event.data === 'string' ? event.data : String(event.data);
        if (config.pongExpectation !== undefined) {
          if (data.includes(config.pongExpectation)) {
            finish({ success: true, latencyMs: Date.now() - start, details: { url: config.url } });
          }
        } else if (config.pingMessage !== undefined) {
          // Any message after ping counts as pong.
          finish({ success: true, latencyMs: Date.now() - start, details: { url: config.url } });
        }
      });

      ws.addEventListener('error', (event: Event) => {
        const message = (event as unknown as { message?: string }).message ?? 'WebSocket error';
        finish({ success: false, latencyMs: Date.now() - start, error: message });
      });

      ws.addEventListener('close', (event: CloseEvent) => {
        if (!settled) {
          finish({
            success: false,
            latencyMs: Date.now() - start,
            error: `WebSocket closed unexpectedly (code ${event.code})`,
          });
        }
      });
    } catch (err) {
      finish({
        success: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

async function executeDatabaseCheck(config: DatabaseCheckConfig): Promise<ExecResult> {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const start = Date.now();
  try {
    const db = await getDatabase();
    const query = config.query ?? 'SELECT 1';
    const result = await Promise.race([
      db.query(query),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Database check timed out after ${timeoutMs}ms`)), timeoutMs),
      ),
    ]);
    const latencyMs = Date.now() - start;
    const ok = config.maxLatencyMs === undefined || latencyMs <= config.maxLatencyMs;
    return {
      success: ok,
      latencyMs,
      error: ok ? undefined : `Database latency ${latencyMs}ms exceeded ${config.maxLatencyMs}ms`,
      details: { query, rowCount: (result as { rowCount?: number })?.rowCount },
    };
  } catch (err) {
    return {
      success: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function executeThirdPartyCheck(config: ThirdPartyCheckConfig): Promise<ExecResult> {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const { response, latencyMs } = await fetchWithTimeout(
      config.url,
      { method: config.method ?? 'GET', headers: config.headers, body: config.body },
      timeoutMs,
    );
    const bodyText = await response.text().catch(() => '');
    const assertion = evaluateAssertions(config.assertions, response, bodyText, latencyMs);
    const ok = response.ok && assertion.ok;
    return {
      success: ok,
      statusCode: response.status,
      latencyMs,
      error: ok ? undefined : assertion.error ?? `HTTP ${response.status}`,
      details: { url: config.url, provider: config.provider },
    };
  } catch (err) {
    return {
      success: false,
      latencyMs: timeoutMs,
      error: err instanceof Error ? err.message : String(err),
      details: { url: config.url, provider: config.provider },
    };
  }
}

async function executeCheck(check: SyntheticCheck): Promise<ExecResult> {
  switch (check.type) {
    case 'http':
      return executeHttpCheck(check.config as HttpCheckConfig);
    case 'user_flow':
      return executeUserFlowCheck(check.config as UserFlowConfig);
    case 'websocket':
      return executeWebSocketCheck(check.config as WebSocketCheckConfig);
    case 'database':
      return executeDatabaseCheck(check.config as DatabaseCheckConfig);
    case 'third_party':
      return executeThirdPartyCheck(check.config as ThirdPartyCheckConfig);
    default:
      return { success: false, latencyMs: 0, error: `Unknown check type: ${(check as SyntheticCheck).type}` };
  }
}

// ---------------------------------------------------------------------------
// Run + record
// ---------------------------------------------------------------------------

export async function runCheck(
  check: SyntheticCheck,
  region: string,
  scheduledAt: Date = now(),
): Promise<SyntheticCheckResult> {
  const executedAt = now();
  const exec = await executeCheck(check);

  const result: SyntheticCheckResult = {
    id: randomUUID(),
    checkId: check.id,
    region,
    scheduledAt,
    executedAt,
    success: exec.success,
    statusCode: exec.statusCode,
    latencyMs: exec.latencyMs,
    error: exec.error,
    details: exec.details,
  };

  results.push(result);
  // Bound in-memory result buffer; persistent storage is handled by DB layer.
  if (results.length > 50_000) results.splice(0, results.length - 50_000);

  recordMetrics(check, result);
  await persistResult(result);
  await updateUptimeForResult(result);
  await evaluateFailureThresholds(check, result);

  events.emit('result', result);
  return result;
}

function recordMetrics(check: SyntheticCheck, result: SyntheticCheckResult): void {
  try {
    const metrics = getMetrics();
    metrics.syntheticCheckRuns?.inc?.({
      check_id: check.id,
      check_type: check.type,
      region: result.region,
      status: result.success ? 'success' : 'failure',
    });
    metrics.syntheticCheckLatency?.observe?.(
      { check_id: check.id, check_type: check.type, region: result.region },
      result.latencyMs,
    );
    metrics.syntheticCheckSuccess?.set?.(
      { check_id: check.id, region: result.region },
      result.success ? 1 : 0,
    );
  } catch (err) {
    logger.warn('synthetic.metrics.error', { error: err instanceof Error ? err.message : String(err) });
  }
}

async function persistResult(result: SyntheticCheckResult): Promise<void> {
  try {
    const db = await getDatabase();
    await db.query(
      `INSERT INTO synthetic_check_results
        (id, check_id, region, scheduled_at, executed_at, success, status_code, latency_ms, error, details, missed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        result.id,
        result.checkId,
        result.region,
        result.scheduledAt,
        result.executedAt,
        result.success,
        result.statusCode ?? null,
        result.latencyMs,
        result.error ?? null,
        result.details ? JSON.stringify(result.details) : null,
        result.missed ?? false,
      ],
    );
  } catch (err) {
    logger.warn('synthetic.persist.result.error', {
      checkId: result.checkId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ---------------------------------------------------------------------------
// Failure detection / alerting
// ---------------------------------------------------------------------------

async function evaluateFailureThresholds(check: SyntheticCheck, result: SyntheticCheckResult): Promise<void> {
  const key = failureKey(check.id, result.region);
  const alertService = getAlertService();

  if (result.success) {
    consecutiveFailures.set(key, 0);
    if (check.latencyThresholdMs !== undefined && result.latencyMs > check.latencyThresholdMs) {
      await maybeAlert(alertService, key, {
        severity: 'warning',
        title: `Synthetic check latency threshold breached: ${check.name}`,
        message: `Check "${check.name}" in ${result.region} took ${result.latencyMs}ms (threshold ${check.latencyThresholdMs}ms)`,
        checkId: check.id,
        region: result.region,
        type: 'latency_threshold',
        latencyMs: result.latencyMs,
        thresholdMs: check.latencyThresholdMs,
      });
    }
    return;
  }

  const count = (consecutiveFailures.get(key) ?? 0) + 1;
  consecutiveFailures.set(key, count);

  if (count >= check.consecutiveFailureThreshold) {
    await maybeAlert(alertService, key, {
      severity: 'critical',
      title: `Synthetic check failing: ${check.name}`,
      message: `Check "${check.name}" in ${result.region} failed ${count} consecutive times: ${result.error ?? 'unknown error'}`,
      checkId: check.id,
      region: result.region,
      type: 'consecutive_failures',
      consecutiveFailures: count,
      error: result.error,
    });
  }
}

async function maybeAlert(
  alertService: ReturnType<typeof getAlertService>,
  key: string,
  payload: Record<string, unknown>,
): Promise<void> {
  // Throttle alerts per check/region to once per 5 minutes.
  const last = lastAlertAt.get(key) ?? 0;
  const ts = Date.now();
  if (ts - last < 5 * 60_000) return;
  lastAlertAt.set(key, ts);

  try {
    if (alertService && typeof (alertService as { triggerAlert?: Function }).triggerAlert === 'function') {
      await (alertService as { triggerAlert: (p: Record<string, unknown>) => Promise<void> }).triggerAlert(payload);
    } else if (alertService && typeof (alertService as { sendAlert?: Function }).sendAlert === 'function') {
      await (alertService as { sendAlert: (p: Record<string, unknown>) => Promise<void> }).sendAlert(payload);
    } else {
      logger.warn('synthetic.alert.noop', payload);
    }
  } catch (err) {
    logger.error('synthetic.alert.error', {
      error: err instanceof Error ? err.message : String(err),
      payload,
    });
  }
}

// ---------------------------------------------------------------------------
// Uptime aggregation
// ---------------------------------------------------------------------------

async function updateUptimeForResult(result: SyntheticCheckResult): Promise<void> {
  const date = dayKey(result.scheduledAt);
  const key = uptimeKey(result.checkId, result.region, date);
  const existing = uptimeDaily.get(key);

  const entry: UptimeDaily = existing ?? {
    checkId: result.checkId,
    region: result.region,
    date,
    totalRuns: 0,
    successfulRuns: 0,
    failedRuns: 0,
    missedRuns: 0,
    uptimePercent: 100,
    avgLatencyMs: 0,
    p95LatencyMs: 0,
    updatedAt: now(),
  };

  entry.totalRuns += 1;
  if (result.missed) {
    entry.missedRuns += 1;
  } else if (result.success) {
    entry.successfulRuns += 1;
  } else {
    entry.failedRuns += 1;
  }
  entry.updatedAt = now();

  // Recompute latency stats from stored results for the day.
  const dayResults = results.filter(
    (r) => r.checkId === result.checkId && r.region === result.region && dayKey(r.scheduledAt) === date && !r.missed,
  );
  const latencies = dayResults.map((r) => r.latencyMs);
  entry.avgLatencyMs = round2(avg(latencies));
  entry.p95LatencyMs = round2(percentile(latencies, 95));
  entry.uptimePercent = entry.totalRuns > 0 ? round2((entry.successfulRuns / entry.totalRuns) * 100) : 100;

  uptimeDaily.set(key, entry);
  await persistUptimeDaily(entry);
}

async function persistUptimeDaily(entry: UptimeDaily): Promise<void> {
  try {
    const db = await getDatabase();
    await db.query(
      `INSERT INTO uptime_daily
        (check_id, region, date, total_runs, successful_runs, failed_runs, missed_runs, uptime_percent, avg_latency_ms, p95_latency_ms, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (check_id, region, date) DO UPDATE SET
         total_runs = EXCLUDED.total_runs,
         successful_runs = EXCLUDED.successful_runs,
         failed_runs = EXCLUDED.failed_runs,
         missed_runs = EXCLUDED.missed_runs,
         uptime_percent = EXCLUDED.uptime_percent,
         avg_latency_ms = EXCLUDED.avg_latency_ms,
         p95_latency_ms = EXCLUDED.p95_latency_ms,
         updated_at = EXCLUDED.updated_at`,
      [
        entry.checkId,
        entry.region,
        entry.date,
        entry.totalRuns,
        entry.successfulRuns,
        entry.failedRuns,
        entry.missedRuns,
        entry.uptimePercent,
        entry.avgLatencyMs,
        entry.p95LatencyMs,
        entry.updatedAt,
      ],
    );
  } catch (err) {
    logger.warn('synthetic.persist.uptime.error', {
      checkId: entry.checkId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Counts scheduled runs that never produced a result as missed (failures),
 * guaranteeing uptime accuracy >99% by never silently dropping runs.
 */
export async function reconcileMissedRuns(referenceTime: Date = now()): Promise<number> {
  let missedCount = 0;
  const enabledChecks = listChecks({ enabled: true });

  for (const check of enabledChecks) {
    const intervalMs = check.intervalSeconds * 1000;
    for (const region of check.regions) {
      const regionResults = results.filter((r) => r.checkId === check.id && r.region === region);
      const lastResult = regionResults.length > 0
        ? regionResults.reduce((a, b) => (a.scheduledAt > b.scheduledAt ? a : b))
        : undefined;

      const lastScheduled = lastResult?.scheduledAt.getTime() ?? check.createdAt.getTime();
      let nextScheduled = lastScheduled + intervalMs;

      while (nextScheduled + MISSED_RUN_GRACE_MS < referenceTime.getTime()) {
        const missed: SyntheticCheckResult = {
          id: randomUUID(),
          checkId: check.id,
          region,
          scheduledAt: new Date(nextScheduled),
          executedAt: now(),
          success: false,
          latencyMs: 0,
          error: 'Missed scheduled run',
          missed: true,
        };
        results.push(missed);
        await persistResult(missed);
        await updateUptimeForResult(missed);
        missedCount += 1;
        nextScheduled += intervalMs;
      }
    }
  }

  if (missedCount > 0) {
    logger.warn('synthetic.missed.runs.reconciled', { missedCount });
  }
  return missedCount;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

let schedulerTimer: NodeJS.Timeout | undefined;
let schedulerRunning = false;
let lockHeld = false;

async function acquireLock(lockKey: string, ttlMs: number): Promise<boolean> {
  try {
    const db = await getDatabase();
    const owner = randomUUID();
    const res = await db.query(
      `INSERT INTO distributed_locks (lock_key, owner, expires_at)
       VALUES ($1, $2, NOW() + ($3 || ' milliseconds')::interval)
       ON CONFLICT (lock_key) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
       WHERE distributed_locks.expires_at < NOW()
       RETURNING owner`,
      [lockKey, owner, String(ttlMs)],
    );
    const acquired = (res as { rowCount?: number })?.rowCount === 1;
    if (acquired) lockHeld = true;
    return acquired;
  } catch (err) {
    // If the lock table is unavailable, fall back to in-process guard.
    logger.warn('synthetic.lock.fallback', { error: err instanceof Error ? err.message : String(err) });
    if (lockHeld) return false;
    lockHeld = true;
    return true;
  }
}

async function releaseLock(lockKey: string): Promise<void> {
  lockHeld = false;
  try {
    const db = await getDatabase();
    await db.query(`DELETE FROM