import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { Pool, PoolClient } from 'pg';

const PRIMARY_DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://bankerchanger:bankerchanger@localhost:5432/bankerchanger';

const REPLICA_DATABASE_URL = process.env.DATABASE_REPLICA_URL ?? PRIMARY_DATABASE_URL;

const FAILOVER_DATABASE_URL = process.env.DATABASE_FAILOVER_URL ?? REPLICA_DATABASE_URL;

const parseNumber = (value: string | undefined, defaultValue: number): number => {
  if (value) {
    const num = Number(value);
    if (!isNaN(num) && num > 0) {
      return num;
    }
  }
  return defaultValue;
};

const parseBoolean = (value: string | undefined, defaultValue: boolean): boolean => {
  if (value === undefined) {
    return defaultValue;
  }
  return value.toLowerCase() === 'true' || value === '1';
};

export type DatabaseRole = 'primary' | 'replica' | 'failover';

export interface DatabaseEndpoint {
  role: DatabaseRole;
  url: string;
}

export interface ReplicationStatus {
  role: DatabaseRole;
  inRecovery: boolean;
  replicationLagSeconds: number | null;
  syncStatus: 'synced' | 'lagging' | 'unknown';
  checkedAt: string;
}

export interface FailoverEvent {
  timestamp: string;
  from: DatabaseRole;
  to: DatabaseRole;
  reason: string;
}

const poolConfig = {
  max: parseNumber(process.env.DB_POOL_MAX, 10),
  idleTimeoutMillis: parseNumber(process.env.DB_POOL_IDLE_TIMEOUT_MS, 30000),
  connectionTimeoutMillis: parseNumber(process.env.DB_POOL_CONNECTION_TIMEOUT_MS, 5000),
};

const MAX_CONNECTION_RETRIES = parseNumber(process.env.DB_CONNECT_RETRIES, 3);
const RETRY_BASE_DELAY_MS = parseNumber(process.env.DB_RETRY_BASE_DELAY_MS, 250);
const REPLICATION_LAG_THRESHOLD_SECONDS = parseNumber(process.env.DB_REPLICATION_LAG_THRESHOLD_SECONDS, 900);
const FAILOVER_ENABLED = parseBoolean(process.env.DB_FAILOVER_ENABLED, true);

const endpoints: Record<DatabaseRole, string> = {
  primary: PRIMARY_DATABASE_URL,
  replica: REPLICA_DATABASE_URL,
  failover: FAILOVER_DATABASE_URL,
};

let activeRole: DatabaseRole = 'primary';
let activePool: Pool = createPool(activeRole);
const failoverEvents: FailoverEvent[] = [];

function createPool(role: DatabaseRole): Pool {
  return new Pool({
    connectionString: endpoints[role],
    ...poolConfig,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getActiveRole(): DatabaseRole {
  return activeRole;
}

export function getActivePool(): Pool {
  return activePool;
}

export function getFailoverEvents(): FailoverEvent[] {
  return [...failoverEvents];
}

export function getReplicationLagSeconds(): number | null {
  const latest = lastReplicationStatus;
  return latest ? latest.replicationLagSeconds : null;
}

export function getFailoverCount(): number {
  return failoverEvents.length;
}

let lastReplicationStatus: ReplicationStatus | null = null;

function recordFailover(from: DatabaseRole, to: DatabaseRole, reason: string): void {
  const event: FailoverEvent = {
    timestamp: new Date().toISOString(),
    from,
    to,
    reason,
  };
  failoverEvents.push(event);
  if (failoverEvents.length > 100) {
    failoverEvents.shift();
  }
  // eslint-disable-next-line no-console
  console.warn(`[db] failover event: ${from} -> ${to} (${reason})`);
}

function candidateRoles(current: DatabaseRole): DatabaseRole[] {
  const order: DatabaseRole[] = ['primary', 'replica', 'failover'];
  const candidates = order.filter((role) => role !== current);
  return [current, ...candidates];
}

export async function switchRole(role: DatabaseRole, reason = 'manual'): Promise<void> {
  if (role === activeRole) {
    return;
  }
  const previousPool = activePool;
  const previousRole = activeRole;
  activeRole = role;
  activePool = createPool(role);
  recordFailover(previousRole, role, reason);
  try {
    await previousPool.end();
  } catch {
    // ignore errors while draining the old pool
  }
}

async function withRetry<T>(operation: (pool: Pool) => Promise<T>): Promise<T> {
  const roles = FAILOVER_ENABLED ? candidateRoles(activeRole) : [activeRole];
  let lastError: unknown;

  for (const role of roles) {
    for (let attempt = 0; attempt < MAX_CONNECTION_RETRIES; attempt += 1) {
      try {
        if (role !== activeRole) {
          await switchRole(role, `connection failure on ${activeRole}`);
        }
        return await operation(activePool);
      } catch (error) {
        lastError = error;
        if (attempt < MAX_CONNECTION_RETRIES - 1) {
          await sleep(RETRY_BASE_DELAY_MS * Math.pow(2, attempt));
        }
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('database operation failed');
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  return withRetry((pool) => pool.query<T>(text, params));
}

export async function queryRead<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  const readRole: DatabaseRole = activeRole === 'primary' ? 'replica' : activeRole;
  const readPool = readRole === activeRole ? activePool : createPool(readRole);
  try {
    return await readPool.query<T>(text, params);
  } catch {
    // fall back to the active (writable) pool if the replica is unavailable
    return withRetry((pool) => pool.query<T>(text, params));
  } finally {
    if (readPool !== activePool) {
      try {
        await readPool.end();
      } catch {
        // ignore
      }
    }
  }
}

export async function withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withRetry(async (pool) => {
    const client = await pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  });
}

export async function checkReplicationStatus(): Promise<ReplicationStatus> {
  const checkedAt = new Date().toISOString();
  try {
    const result = await withRetry((pool) =>
      pool.query<{ in_recovery: boolean; lag_seconds: string | null }>(
        `SELECT pg_is_in_recovery() AS in_recovery,
                CASE WHEN pg_is_in_recovery()
                     THEN EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))
                     ELSE 0 END AS lag_seconds`,
      ),
    );
    const row = result.rows[0];
    const inRecovery = Boolean(row?.in_recovery);
    const lagSeconds = row?.lag_seconds !== null && row?.lag_seconds !== undefined ? Number(row.lag_seconds) : 0;
    const syncStatus: ReplicationStatus['syncStatus'] =
      lagSeconds <= REPLICATION_LAG_THRESHOLD_SECONDS ? 'synced' : 'lagging';
    const status: ReplicationStatus = {
      role: activeRole,
      inRecovery,
      replicationLagSeconds: lagSeconds,
      syncStatus,
      checkedAt,
    };
    lastReplicationStatus = status;
    return status;
  } catch {
    const status: ReplicationStatus = {
      role: activeRole,
      inRecovery: false,
      replicationLagSeconds: null,
      syncStatus: 'unknown',
      checkedAt,
    };
    lastReplicationStatus = status;
    return status;
  }
}

export async function healthCheck(): Promise<{
  healthy: boolean;
  role: DatabaseRole;
  replication: ReplicationStatus;
  failoverCount: number;
}> {
  let healthy = false;
  try {
    await withRetry((pool) => pool.query('SELECT 1'));
    healthy = true;
  } catch {
    healthy = false;
  }
  const replication = await checkReplicationStatus();
  return {
    healthy,
    role: activeRole,
    replication,
    failoverCount: failoverEvents.length,
  };
}

export const pool = activePool;
const POOL_MAX = parseNumber(process.env.DB_POOL_MAX, 10);
const POOL_IDLE_TIMEOUT_MS = parseNumber(process.env.DB_POOL_IDLE_TIMEOUT_MS, 30000);
const POOL_CONNECTION_TIMEOUT_MS = parseNumber(process.env.DB_POOL_CONNECTION_TIMEOUT_MS, 5000);
const POOL_STATEMENT_TIMEOUT_MS = parseNumber(process.env.DB_POOL_STATEMENT_TIMEOUT_MS, 30000);

// Diagnostics tuning
const LEAK_THRESHOLD_MS = parseNumber(process.env.DB_LEAK_THRESHOLD_MS, 5 * 60 * 1000); // 5 minutes (well under 1 hour)
const STALE_IDLE_THRESHOLD_MS = parseNumber(process.env.DB_STALE_IDLE_THRESHOLD_MS, 10 * 60 * 1000);
const RATE_SAMPLE_WINDOW_MS = parseNumber(process.env.DB_RATE_SAMPLE_WINDOW_MS, 5 * 60 * 1000);
const MAX_STACK_TRACE_LENGTH = 2000;

export const pool = new Pool({
  connectionString: DATABASE_URL,
  max: POOL_MAX,
  idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
  statement_timeout: POOL_STATEMENT_TIMEOUT_MS,
  query_timeout: POOL_STATEMENT_TIMEOUT_MS,
});

export interface ConnectionRecord {
  id: number;
  createdAt: number;
  acquiredAt: number | null;
  releasedAt: number | null;
  lastReleasedAt: number | null;
  acquireCount: number;
  releaseCount: number;
  acquireStack: string | null;
  inUse: boolean;
  ageMs: number;
  heldMs: number | null;
  idleMs: number | null;
}

export interface QueueStats {
  waitingCount: number;
  idleCount: number;
  totalCount: number;
  max: number;
  utilization: number;
  oldestWaitingMs: number | null;
}

export interface ExhaustionPrediction {
  willExhaust: boolean;
  predictedExhaustionAt: number | null;
  minutesUntilExhaustion: number | null;
  currentUtilization: number;
  acquisitionRatePerMinute: number;
  availableConnections: number;
  confidence: 'low' | 'medium' | 'high';
  reason: string;
}

export interface PoolDiagnostics {
  config: {
    max: number;
    idleTimeoutMillis: number;
    connectionTimeoutMillis: number;
    statementTimeoutMillis: number;
    leakThresholdMs: number;
  };
  totals: {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
    activeCount: number;
    utilization: number;
  };
  connections: ConnectionRecord[];
  leaks: ConnectionRecord[];
  queue: QueueStats;
  idleStats: {
    averageIdleMs: number | null;
    maxIdleMs: number | null;
    staleIdleConnections: number;
  };
  acquisitionRatePerMinute: number;
  exhaustion: ExhaustionPrediction;
  timestamp: number;
}

// Registry of connections keyed by the underlying pg client object
const connectionRegistry = new Map<PoolClient, ConnectionRecord>();
let nextConnectionId = 1;

// Waiting client tracking
const waitingSince: number[] = [];

// Acquisition rate samples: timestamps of acquisitions within the sample window
const acquisitionSamples: number[] = [];

const pruneSamples = (now: number): void => {
  const cutoff = now - RATE_SAMPLE_WINDOW_MS;
  while (acquisitionSamples.length > 0 && acquisitionSamples[0] < cutoff) {
    acquisitionSamples.shift();
  }
};

const captureStack = (): string | null => {
  const stack = new Error('connection acquired').stack;
  if (!stack) return null;
  return stack.length > MAX_STACK_TRACE_LENGTH ? stack.slice(0, MAX_STACK_TRACE_LENGTH) : stack;
};

const toRecord = (record: ConnectionRecord, now: number): ConnectionRecord => {
  const ageMs = now - record.createdAt;
  const heldMs = record.inUse && record.acquiredAt !== null ? now - record.acquiredAt : null;
  const idleMs =
    !record.inUse && record.lastReleasedAt !== null ? now - record.lastReleasedAt : null;
  return {
    ...record,
    ageMs,
    heldMs,
    idleMs,
  };
};

pool.on('connect', (client: PoolClient) => {
  const now = Date.now();
  connectionRegistry.set(client, {
    id: nextConnectionId++,
    createdAt: now,
    acquiredAt: null,
    releasedAt: null,
    lastReleasedAt: null,
    acquireCount: 0,
    releaseCount: 0,
    acquireStack: null,
    inUse: false,
    ageMs: 0,
    heldMs: null,
    idleMs: null,
  });
});

pool.on('acquire', (client: PoolClient) => {
  const now = Date.now();
  let record = connectionRegistry.get(client);
  if (!record) {
    record = {
      id: nextConnectionId++,
      createdAt: now,
      acquiredAt: null,
      releasedAt: null,
      lastReleasedAt: null,
      acquireCount: 0,
      releaseCount: 0,
      acquireStack: null,
      inUse: false,
      ageMs: 0,
      heldMs: null,
      idleMs: null,
    };
    connectionRegistry.set(client, record);
  }
  record.acquiredAt = now;
  record.releasedAt = null;
  record.inUse = true;
  record.acquireCount += 1;
  record.acquireStack = captureStack();

  acquisitionSamples.push(now);
  pruneSamples(now);

  // Remove the oldest waiting marker if present
  if (waitingSince.length > 0) {
    waitingSince.shift();
  }
});

pool.on('release', (client: PoolClient) => {
  const now = Date.now();
  const record = connectionRegistry.get(client);
  if (record) {
    record.releasedAt = now;
    record.lastReleasedAt = now;
    record.inUse = false;
    record.releaseCount += 1;
  }
});

pool.on('remove', (client: PoolClient) => {
  connectionRegistry.delete(client);
});

pool.on('error', (err: Error, client: PoolClient) => {
  // Remove the errored connection from the registry; pg will discard it.
  connectionRegistry.delete(client);
  // eslint-disable-next-line no-console
  console.error('[db] pool error:', err.message);
});

// Track waiting clients by observing the pool's waitingCount on an interval.
// pg does not emit a dedicated 'waiting' event, so we sample the counter.
const WAITING_SAMPLE_INTERVAL_MS = 1000;
let waitingSampleTimer: NodeJS.Timeout | null = null;

const sampleWaiting = (): void => {
  const waiting = (pool as unknown as { waitingCount?: number }).waitingCount ?? 0;
  const now = Date.now();
  while (waitingSince.length < waiting) {
    waitingSince.push(now);
  }
  while (waitingSince.length > waiting) {
    waitingSince.shift();
  }
};

if (typeof setInterval === 'function') {
  waitingSampleTimer = setInterval(sampleWaiting, WAITING_SAMPLE_INTERVAL_MS);
  if (typeof waitingSampleTimer.unref === 'function') {
    waitingSampleTimer.unref();
  }
}

export const getActiveConnections = (): ConnectionRecord[] => {
  const now = Date.now();
  const active: ConnectionRecord[] = [];
  for (const record of connectionRegistry.values()) {
    if (record.inUse) {
      active.push(toRecord(record, now));
    }
  }
  return active.sort((a, b) => (b.heldMs ?? 0) - (a.heldMs ?? 0));
};

export const getQueueStats = (): QueueStats => {
  const now = Date.now();
  const waitingCount = (pool as unknown as { waitingCount?: number }).waitingCount ?? 0;
  const idleCount = pool.idleCount ?? 0;
  const totalCount = pool.totalCount ?? 0;
  const oldestWaitingMs = waitingSince.length > 0 ? now - waitingSince[0] : null;
  return {
    waitingCount,
    idleCount,
    totalCount,
    max: POOL_MAX,
    utilization: POOL_MAX > 0 ? totalCount / POOL_MAX : 0,
    oldestWaitingMs,
  };
};

export const predictExhaustion = (): ExhaustionPrediction => {
  const now = Date.now();
  pruneSamples(now);

  const windowMinutes = RATE_SAMPLE_WINDOW_MS / 60000;
  const acquisitionRatePerMinute = windowMinutes > 0 ? acquisitionSamples.length / windowMinutes : 0;

  const totalCount = pool.totalCount ?? 0;
  const idleCount = pool.idleCount ?? 0;
  const waitingCount = (pool as unknown as { waitingCount?: number }).waitingCount ?? 0;
  const availableConnections = Math.max(0, POOL_MAX - totalCount);
  const currentUtilization = POOL_MAX > 0 ? totalCount / POOL_MAX : 0;

  // If we are already at capacity with waiters, we are exhausted now.
  if (waitingCount > 0 && idleCount === 0 && totalCount >= POOL_MAX) {
    return {
      willExhaust: true,
      predictedExhaustionAt: now,
      minutesUntilExhaustion: 0,
      currentUtilization,
      acquisitionRatePerMinute,
      availableConnections,
      confidence: 'high',
      reason: 'Pool is at capacity with clients waiting',
    };
  }

  if (availableConnections <= 0) {
    return {
      willExhaust: true,
      predictedExhaustionAt: now,
      minutesUntilExhaustion: 0,
      currentUtilization,
      acquisitionRatePerMinute,
      availableConnections,
      confidence: 'high',
      reason: 'Pool has no available connection slots',
    };
  }

  if (acquisitionRatePerMinute <= 0) {
    return {
      willExhaust: false,
      predictedExhaustionAt: null,
      minutesUntilExhaustion: null,
      currentUtilization,
      acquisitionRatePerMinute,
      availableConnections,
      confidence: 'low',
      reason: 'No recent acquisition activity to extrapolate from',
    };
  }

  const minutesUntilExhaustion = availableConnections / acquisitionRatePerMinute;
  const predictedExhaustionAt = now + minutesUntilExhaustion * 60000;

  // Confidence scales with the number of samples in the window.
  let confidence: 'low' | 'medium' | 'high' = 'low';
  if (acquisitionSamples.length >= 20) confidence = 'high';
  else if (acquisitionSamples.length >= 5) confidence = 'medium';

  const willExhaust = minutesUntilExhaustion <= 15;

  return {
    willExhaust,
    predictedExhaustionAt: willExhaust ? predictedExhaustionAt : null,
    minutesUntilExhaustion,
    currentUtilization,
    acquisitionRatePerMinute,
    availableConnections,
    confidence,
    reason: willExhaust
      ? `Projected to reach capacity in ~${minutesUntilExhaustion.toFixed(1)} minutes`
      : `Projected capacity reached in ~${minutesUntilExhaustion.toFixed(1)} minutes`,
  };
};

export const getPoolDiagnostics = (): PoolDiagnostics => {
  const now = Date.now();
  const connections: ConnectionRecord[] = [];
  const leaks: ConnectionRecord[] = [];

  for (const record of connectionRegistry.values()) {
    const enriched = toRecord(record, now);
    connections.push(enriched);
    if (enriched.inUse && enriched.heldMs !== null && enriched.heldMs >= LEAK_THRESHOLD_MS) {
      leaks.push(enriched);
    }
  }

  connections.sort((a, b) => b.ageMs - a.ageMs);
  leaks.sort((a, b) => (b.heldMs ?? 0) - (a.heldMs ?? 0));

  const idleDurations: number[] = [];
  let staleIdleConnections = 0;
  for (const record of connections) {
    if (!record.inUse && record.idleMs !== null) {
      idleDurations.push(record.idleMs);
      if (record.idleMs >= STALE_IDLE_THRESHOLD_MS) {
        staleIdleConnections += 1;
      }
    }
  }

  const averageIdleMs =
    idleDurations.length > 0
      ? idleDurations.reduce((sum, d) => sum + d, 0) / idleDurations.length
      : null;
  const maxIdleMs = idleDurations.length > 0 ? Math.max(...idleDurations) : null;

  const queue = getQueueStats();
  const exhaustion = predictExhaustion();

  pruneSamples(now);
  const windowMinutes = RATE_SAMPLE_WINDOW_MS / 60000;
  const acquisitionRatePerMinute = windowMinutes > 0 ? acquisitionSamples.length / windowMinutes : 0;

  return {
    config: {
      max: POOL_MAX,
      idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
      statementTimeoutMillis: POOL_STATEMENT_TIMEOUT_MS,
      leakThresholdMs: LEAK_THRESHOLD_MS,
    },
    totals: {
      totalCount: pool.totalCount ?? 0,
      idleCount: pool.idleCount ?? 0,
      waitingCount: queue.waitingCount,
      activeCount: connections.filter((c) => c.inUse).length,
      utilization: queue.utilization,
    },
    connections,
    leaks,
    queue,
    idleStats: {
      averageIdleMs,
      maxIdleMs,
      staleIdleConnections,
    },
    acquisitionRatePerMinute,
    exhaustion,
    timestamp: now,
  };
};

export const stopDiagnosticsSampling = (): void => {
  if (waitingSampleTimer) {
    clearInterval(waitingSampleTimer);
    waitingSampleTimer = null;
  }
};
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>