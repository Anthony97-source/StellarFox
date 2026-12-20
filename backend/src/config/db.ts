import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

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
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>