import Redis from 'ioredis';
import { logger } from '../utils/logger';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';

export const redis = new Redis(REDIS_URL, { lazyConnect: true });

// Error event handler - prevents uncaught exception crash
redis.on('error', (err) => {
  logger.error({ err }, 'Redis client error');
});

// Reconnecting event handler - logs reconnection attempts
redis.on('reconnecting', (info) => {
  logger.info({ attempt: info.attempt, delay: info.delay }, 'Redis client reconnecting');
});

// Connection established
redis.on('connect', () => {
  logger.info('Redis client connected');
});

// Connection ready and authenticated
redis.on('ready', () => {
  logger.info('Redis client ready');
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