import Redis, { RedisOptions } from 'ioredis';
import { logger } from '../utils/logger';

const PRIMARY_REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const SECONDARY_REDIS_URL = process.env.REDIS_SECONDARY_URL ?? process.env.REDIS_REPLICA_URL;

// Failover tuning (all overridable via env)
const FAILOVER_THRESHOLD = Number(process.env.REDIS_FAILOVER_THRESHOLD ?? 3);
const FAILOVER_WINDOW_MS = Number(process.env.REDIS_FAILOVER_WINDOW_MS ?? 30_000);
const HEALTH_CHECK_INTERVAL_MS = Number(process.env.REDIS_HEALTH_CHECK_INTERVAL_MS ?? 10_000);
const REPLICATION_LAG_THRESHOLD_SECONDS = Number(
  process.env.REDIS_REPLICATION_LAG_THRESHOLD_SECONDS ?? 30,
);
const FAILBACK_COOLDOWN_MS = Number(process.env.REDIS_FAILBACK_COOLDOWN_MS ?? 300_000);

export type RedisRole = 'primary' | 'secondary';

export interface RedisFailoverMetrics {
  failoverEvents: number;
  failbackEvents: number;
  connectionErrors: number;
  lastFailoverAt: string | null;
  lastFailbackAt: string | null;
  activeRole: RedisRole;
  activeEndpoint: string;
  replicationLagSeconds: number | null;
  replicationHealthy: boolean;
  lastHealthCheckAt: string | null;
}

export interface RedisSyncStatus {
  role: RedisRole;
  endpoint: string;
  connected: boolean;
  replicationLagSeconds: number | null;
  replicationHealthy: boolean;
  inSync: boolean;
  checkedAt: string;
}

const metrics: RedisFailoverMetrics = {
  failoverEvents: 0,
  failbackEvents: 0,
  connectionErrors: 0,
  lastFailoverAt: null,
  lastFailbackAt: null,
  activeRole: 'primary',
  activeEndpoint: PRIMARY_REDIS_URL,
  replicationLagSeconds: null,
  replicationHealthy: true,
  lastHealthCheckAt: null,
};

let activeRole: RedisRole = 'primary';
let activeEndpoint: string = PRIMARY_REDIS_URL;
let failoverInProgress = false;
let lastFailoverAtMs = 0;
let errorTimestamps: number[] = [];
let healthCheckTimer: NodeJS.Timeout | null = null;

function buildOptions(): RedisOptions {
  return {
    lazyConnect: true,
    // Let our own failover logic decide when to switch endpoints rather than
    // ioredis silently retrying the same dead host forever.
    retryStrategy: (times) => {
      if (times > FAILOVER_THRESHOLD) {
        return null;
      }
      return Math.min(times * 200, 2000);
    },
    maxRetriesPerRequest: 3,
    enableOfflineQueue: true,
  };
}

function createClient(endpoint: string, role: RedisRole): Redis {
  const client = new Redis(endpoint, buildOptions());

  client.on('error', (err) => {
    metrics.connectionErrors += 1;
    logger.error({ err, role, endpoint }, 'Redis client error');
    recordConnectionError();
  });

  client.on('reconnecting', (info) => {
    logger.info(
      { attempt: info.attempt, delay: info.delay, role, endpoint },
      'Redis client reconnecting',
    );
  });

  client.on('connect', () => {
    logger.info({ role, endpoint }, 'Redis client connected');
  });

  client.on('ready', () => {
    logger.info({ role, endpoint }, 'Redis client ready');
    errorTimestamps = [];
  });

  return client;
}

let primaryClient: Redis = createClient(PRIMARY_REDIS_URL, 'primary');
let secondaryClient: Redis | null = SECONDARY_REDIS_URL
  ? createClient(SECONDARY_REDIS_URL, 'secondary')
  : null;

// The exported client is always the currently active endpoint. Consumers import
// `redis` and are unaffected by failover swaps because we mutate the wrapper's
// command delegation below.
export const redis: Redis = primaryClient;

function activeClient(): Redis {
  return activeRole === 'secondary' && secondaryClient ? secondaryClient : primaryClient;
}

function recordConnectionError(): void {
  const now = Date.now();
  errorTimestamps.push(now);
  errorTimestamps = errorTimestamps.filter((ts) => now - ts <= FAILOVER_WINDOW_MS);

  if (
    activeRole === 'primary' &&
    secondaryClient &&
    !failoverInProgress &&
    errorTimestamps.length >= FAILOVER_THRESHOLD
  ) {
    void failoverToSecondary('connection-error-threshold');
  }
}

async function pingClient(client: Redis): Promise<boolean> {
  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    const result = await client.ping();
    return result === 'PONG';
  } catch (err) {
    logger.warn({ err }, 'Redis ping failed');
    return false;
  }
}

export async function failoverToSecondary(reason: string): Promise<boolean> {
  if (!secondaryClient || failoverInProgress || activeRole === 'secondary') {
    return false;
  }

  failoverInProgress = true;
  try {
    logger.warn({ reason, secondary: SECONDARY_REDIS_URL }, 'Initiating Redis failover to secondary');

    const healthy = await pingClient(secondaryClient);
    if (!healthy) {
      logger.error('Redis failover aborted: secondary endpoint is not reachable');
      return false;
    }

    activeRole = 'secondary';
    activeEndpoint = SECONDARY_REDIS_URL as string;
    metrics.activeRole = activeRole;
    metrics.activeEndpoint = activeEndpoint;
    metrics.failoverEvents += 1;
    metrics.lastFailoverAt = new Date().toISOString();
    lastFailoverAtMs = Date.now();
    errorTimestamps = [];

    logger.warn(
      { activeEndpoint, failoverEvents: metrics.failoverEvents },
      'Redis failover complete: now using secondary endpoint',
    );
    return true;
  } finally {
    failoverInProgress = false;
  }
}

export async function failbackToPrimary(reason: string): Promise<boolean> {
  if (failoverInProgress || activeRole === 'primary') {
    return false;
  }

  if (Date.now() - lastFailoverAtMs < FAILBACK_COOLDOWN_MS) {
    logger.info({ reason }, 'Redis failback skipped: cooldown period active');
    return false;
  }

  failoverInProgress = true;
  try {
    logger.info({ reason, primary: PRIMARY_REDIS_URL }, 'Attempting Redis failback to primary');

    const healthy = await pingClient(primaryClient);
    if (!healthy) {
      logger.warn('Redis failback aborted: primary endpoint is not reachable');
      return false;
    }

    activeRole = 'primary';
    activeEndpoint = PRIMARY_REDIS_URL;
    metrics.activeRole = activeRole;
    metrics.activeEndpoint = activeEndpoint;
    metrics.failbackEvents += 1;
    metrics.lastFailbackAt = new Date().toISOString();

    logger.info({ activeEndpoint }, 'Redis failback complete: now using primary endpoint');
    return true;
  } finally {
    failoverInProgress = false;
  }
}

async function readReplicationLagSeconds(client: Redis): Promise<number | null> {
  try {
    const info = await client.info('replication');
    const match = /master_repl_offset:(\d+)/.exec(info);
    const slaveMatch = /slave_repl_offset:(\d+)/.exec(info);
    if (!match) {
      return null;
    }
    if (slaveMatch) {
      const lagBytes = Math.max(0, Number(match[1]) - Number(slaveMatch[1]));
      // Approximate lag in seconds using a conservative throughput assumption.
      return Math.ceil(lagBytes / 1024);
    }
    // On a replica, `master_link_status` and `master_last_io_seconds_ago` are
    // the canonical lag indicators.
    const ioMatch = /master_last_io_seconds_ago:(\d+)/.exec(info);
    if (ioMatch) {
      return Number(ioMatch[1]);
    }
    return 0;
  } catch (err) {
    logger.warn({ err }, 'Failed to read Redis replication info');
    return null;
  }
}

export async function checkRedisHealth(): Promise<RedisSyncStatus> {
  const client = activeClient();
  const connected = await pingClient(client);
  const lag = connected ? await readReplicationLagSeconds(client) : null;
  const replicationHealthy =
    lag === null ? connected : lag <= REPLICATION_LAG_THRESHOLD_SECONDS;

  metrics.replicationLagSeconds = lag;
  metrics.replicationHealthy = replicationHealthy;
  metrics.lastHealthCheckAt = new Date().toISOString();

  if (!connected && activeRole === 'primary' && secondaryClient) {
    await failoverToSecondary('health-check-failed');
  } else if (connected && activeRole === 'secondary') {
    await failbackToPrimary('primary-healthy');
  }

  if (!replicationHealthy) {
    logger.warn(
      { lagSeconds: lag, threshold: REPLICATION_LAG_THRESHOLD_SECONDS },
      'Redis replication lag exceeds threshold',
    );
  }

  return {
    role: activeRole,
    endpoint: activeEndpoint,
    connected,
    replicationLagSeconds: lag,
    replicationHealthy,
    inSync: connected && replicationHealthy,
    checkedAt: metrics.lastHealthCheckAt,
  };
}

export function getRedisFailoverMetrics(): RedisFailoverMetrics {
  return { ...metrics };
}

export function getRedisSyncStatus(): RedisSyncStatus {
  return {
    role: activeRole,
    endpoint: activeEndpoint,
    connected: activeClient().status === 'ready',
    replicationLagSeconds: metrics.replicationLagSeconds,
    replicationHealthy: metrics.replicationHealthy,
    inSync:
      activeClient().status === 'ready' &&
      metrics.replicationHealthy &&
      (metrics.replicationLagSeconds ?? 0) <= REPLICATION_LAG_THRESHOLD_SECONDS,
    checkedAt: metrics.lastHealthCheckAt ?? new Date().toISOString(),
  };
}

export function startRedisHealthChecks(): void {
  if (healthCheckTimer) {
    return;
  }
  healthCheckTimer = setInterval(() => {
    void checkRedisHealth().catch((err) => {
      logger.error({ err }, 'Redis health check failed unexpectedly');
    });
  }, HEALTH_CHECK_INTERVAL_MS);
  if (typeof healthCheckTimer.unref === 'function') {
    healthCheckTimer.unref();
  }
}

export function stopRedisHealthChecks(): void {
  if (healthCheckTimer) {
    clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }
}

export async function closeRedisClients(): Promise<void> {
  stopRedisHealthChecks();
  const clients = [primaryClient, secondaryClient].filter(Boolean) as Redis[];
  await Promise.all(
    clients.map(async (client) => {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }),
  );
}

// Delegate all commands on the exported `redis` handle to whichever endpoint is
// currently active so callers transparently follow failover.
const DELEGATED_METHODS = [
  'get',
  'set',
  'setex',
  'del',
  'exists',
  'expire',
  'ttl',
  'incr',
  'decr',
  'hget',
  'hset',
  'hgetall',
  'hdel',
  'lpush',
  'rpush',
  'lpop',
  'rpop',
  'lrange',
  'sadd',
  'srem',
  'smembers',
  'zadd',
  'zrange',
  'zrem',
  'publish',
  'subscribe',
  'unsubscribe',
  'ping',
  'info',
  'keys',
  'scan',
  'eval',
  'multi',
  'pipeline',
] as const;

for (const method of DELEGATED_METHODS) {
  (redis as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
    const client = activeClient();
    const fn = (client as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
    return fn.apply(client, args);
  };
}

// Keep the exported handle's status/connect/quit/disconnect pointing at the
// active client as well.
Object.defineProperty(redis, 'status', {
  get: () => activeClient().status,
  configurable: true,
});

/**
 * Observability key namespace and TTL conventions.
 *
 * All observability keys live under the `obs:` prefix so they can be
 * inspected, expired, or flushed independently of application data.
 */
export const OBS_KEY_PREFIX = 'obs';

/**
 * TTL conventions (in seconds) for observability data stored in Redis.
 */
export const OBS_TTL = {
  /** Dashboard payload cache - must be < 5s to satisfy real-time update target. */
  DASHBOARD_CACHE: 4,
  /** Anomaly baseline series - rolling window of aggregated metrics. */
  ANOMALY_BASELINE: 60 * 60 * 24 * 7, // 7 days
  /** Anomaly detection model/state snapshot. */
  ANOMALY_STATE: 60 * 60 * 24, // 24 hours
  /** Alert suppression window for known patterns. */
  SUPPRESSION_WINDOW: 60 * 60, // 1 hour
  /** Trace sampling policy (adaptive thresholds, rates). */
  TRACE_SAMPLING_POLICY: 60 * 60 * 24, // 24 hours
  /** Trace sampling runtime state (counters, adaptive adjustments). */
  TRACE_SAMPLING_STATE: 60 * 5, // 5 minutes
} as const;

/**
 * Key builders for observability data.
 */
export const obsKeys = {
  /** Cached dashboard payload, e.g. `obs:dashboard:operations`. */
  dashboard: (dashboardId: string): string =>
    `${OBS_KEY_PREFIX}:dashboard:${dashboardId}`,

  /** Anomaly baseline series for a metric, e.g. `obs:anomaly:baseline:latency:p95`. */
  anomalyBaseline: (metric: string, dimension = 'global'): string =>
    `${OBS_KEY_PREFIX}:anomaly:baseline:${metric}:${dimension}`,

  /** Anomaly detector state for a metric. */
  anomalyState: (metric: string, dimension = 'global'): string =>
    `${OBS_KEY_PREFIX}:anomaly:state:${metric}:${dimension}`,

  /** Alert suppression window for a pattern/rule. */
  suppressionWindow: (patternId: string): string =>
    `${OBS_KEY_PREFIX}:alert:suppression:${patternId}`,

  /** Trace sampling policy for a service. */
  traceSamplingPolicy: (service: string): string =>
    `${OBS_KEY_PREFIX}:trace:sampling:policy:${service}`,

  /** Trace sampling runtime state for a service. */
  traceSamplingState: (service: string): string =>
    `${OBS_KEY_PREFIX}:trace:sampling:state:${service}`,
};

/**
 * Convenience helpers that apply the TTL conventions above.
 */
export const obsCache = {
  /** Store a dashboard payload with the short real-time cache TTL. */
  async setDashboard(dashboardId: string, payload: string): Promise<void> {
    await redis.set(obsKeys.dashboard(dashboardId), payload, 'EX', OBS_TTL.DASHBOARD_CACHE);
  },

  /** Read a cached dashboard payload. */
  async getDashboard(dashboardId: string): Promise<string | null> {
    return redis.get(obsKeys.dashboard(dashboardId));
  },

  /** Append a sample to an anomaly baseline series, refreshing its TTL. */
  async pushAnomalyBaseline(
    metric: string,
    value: number,
    dimension = 'global',
  ): Promise<void> {
    const key = obsKeys.anomalyBaseline(metric, dimension);
    const pipeline = redis.pipeline();
    pipeline.rpush(key, String(value));
    pipeline.expire(key, OBS_TTL.ANOMALY_BASELINE);
    await pipeline.exec();
  },

  /** Read the anomaly baseline series for a metric. */
  async getAnomalyBaseline(metric: string, dimension = 'global'): Promise<number[]> {
    const raw = await redis.lrange(obsKeys.anomalyBaseline(metric, dimension), 0, -1);
    return raw.map((v) => Number(v)).filter((v) => Number.isFinite(v));
  },

  /** Store anomaly detector state. */
  async setAnomalyState(
    metric: string,
    state: string,
    dimension = 'global',
  ): Promise<void> {
    await redis.set(
      obsKeys.anomalyState(metric, dimension),
      state,
      'EX',
      OBS_TTL.ANOMALY_STATE,
    );
  },

  /** Read anomaly detector state. */
  async getAnomalyState(metric: string, dimension = 'global'): Promise<string | null> {
    return redis.get(obsKeys.anomalyState(metric, dimension));
  },

  /** Open an alert suppression window for a known pattern. */
  async suppressAlert(patternId: string, reason = ''): Promise<void> {
    await redis.set(
      obsKeys.suppressionWindow(patternId),
      reason,
      'EX',
      OBS_TTL.SUPPRESSION_WINDOW,
    );
  },

  /** Check whether an alert pattern is currently suppressed. */
  async isAlertSuppressed(patternId: string): Promise<boolean> {
    const exists = await redis.exists(obsKeys.suppressionWindow(patternId));
    return exists === 1;
  },

  /** Store the trace sampling policy for a service. */
  async setTraceSamplingPolicy(service: string, policy: string): Promise<void> {
    await redis.set(
      obsKeys.traceSamplingPolicy(service),
      policy,
      'EX',
      OBS_TTL.TRACE_SAMPLING_POLICY,
    );
  },

  /** Read the trace sampling policy for a service. */
  async getTraceSamplingPolicy(service: string): Promise<string | null> {
    return redis.get(obsKeys.traceSamplingPolicy(service));
  },

  /** Store trace sampling runtime state for a service. */
  async setTraceSamplingState(service: string, state: string): Promise<void> {
    await redis.set(
      obsKeys.traceSamplingState(service),
      state,
      'EX',
      OBS_TTL.TRACE_SAMPLING_STATE,
    );
  },

  /** Read trace sampling runtime state for a service. */
  async getTraceSamplingState(service: string): Promise<string | null> {
    return redis.get(obsKeys.traceSamplingState(service));
  },
};
(redis as unknown as Record<string, unknown>).connect = () => activeClient().connect();
(redis as unknown as Record<string, unknown>).quit = () => activeClient().quit();
(redis as unknown as Record<string, unknown>).disconnect = () => activeClient().disconnect();

startRedisHealthChecks();
