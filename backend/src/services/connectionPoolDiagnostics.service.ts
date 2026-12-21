import { EventEmitter } from 'events';
import { logger } from '../utils/logger';

/**
 * Connection Pool Diagnostics Service (#533)
 *
 * Consumes instrumented pool events from config/db.ts and provides:
 *  - Connection lifetime tracking with acquire stack traces
 *  - Leak detection (connections held longer than a configurable threshold)
 *  - Idle statistics (count, duration distribution, average idle time)
 *  - Query queue depth and wait-time tracking
 *  - Pool exhaustion prediction via linear trend projection
 *  - Health summary and snapshot/history API for connection-pool.routes.ts
 */

export interface PoolConfig {
  /** Total connections the pool can create */
  max: number;
  /** Minimum connections kept in the pool */
  min: number;
  /** Idle timeout in ms before a connection is released */
  idleTimeoutMillis: number;
  /** Max time to wait for a connection before timing out */
  connectionTimeoutMillis: number;
}

export interface ConnectionRecord {
  id: string;
  acquiredAt: number;
  releasedAt: number | null;
  acquireStack: string;
  /** Time spent waiting in the queue before acquisition (ms) */
  waitTimeMs: number;
  /** Whether this connection has been flagged as a potential leak */
  flaggedAsLeak: boolean;
  /** Whether the connection is currently checked out */
  inUse: boolean;
}

export interface IdleStats {
  idleCount: number;
  totalCount: number;
  activeCount: number;
  waitingCount: number;
  averageIdleMs: number;
  maxIdleMs: number;
  minIdleMs: number;
  /** Bucketed distribution of idle durations */
  idleDurationDistribution: {
    under1s: number;
    under10s: number;
    under1m: number;
    under5m: number;
    over5m: number;
  };
}

export interface QueueStats {
  currentDepth: number;
  maxDepthObserved: number;
  averageWaitMs: number;
  maxWaitMs: number;
  totalAcquisitions: number;
  totalTimeouts: number;
  recentWaitSamples: number[];
}

export interface ExhaustionPrediction {
  /** Whether exhaustion is predicted within the alert window */
  willExhaust: boolean;
  /** Estimated minutes until exhaustion (null if not predicted) */
  estimatedMinutesToExhaustion: number | null;
  /** Current utilization ratio (0-1) */
  utilization: number;
  /** Projected utilization at the end of the alert window */
  projectedUtilization: number;
  /** Confidence based on sample count (0-1) */
  confidence: number;
  /** Human-readable message */
  message: string;
}

export interface LeakReport {
  connectionId: string;
  heldForMs: number;
  thresholdMs: number;
  acquireStack: string;
  acquiredAt: number;
}

export interface PoolSnapshot {
  timestamp: number;
  totalCount: number;
  idleCount: number;
  activeCount: number;
  waitingCount: number;
  maxConnections: number;
  utilization: number;
  idleStats: IdleStats;
  queueStats: QueueStats;
  leakCount: number;
  activeLeaks: LeakReport[];
  exhaustionPrediction: ExhaustionPrediction;
  health: HealthSummary;
}

export interface HealthSummary {
  status: 'healthy' | 'degraded' | 'critical';
  score: number; // 0-100
  issues: string[];
}

export interface DiagnosticsOptions {
  /** Leak threshold in ms (default 30 minutes) */
  leakThresholdMs?: number;
  /** Sampling interval in ms (default 10s) */
  sampleIntervalMs?: number;
  /** Max history snapshots retained (default 360 = 1 hour at 10s) */
  maxHistorySize?: number;
  /** Exhaustion alert window in ms (default 15 minutes) */
  exhaustionAlertWindowMs?: number;
  /** Number of recent samples used for trend projection (default 30) */
  trendSampleCount?: number;
  /** Max wait samples retained for stats (default 100) */
  maxWaitSamples?: number;
  /** Max connection records retained (default 500) */
  maxConnectionRecords?: number;
}

const DEFAULT_OPTIONS: Required<DiagnosticsOptions> = {
  leakThresholdMs: 30 * 60 * 1000, // 30 minutes
  sampleIntervalMs: 10 * 1000, // 10 seconds
  maxHistorySize: 360, // 1 hour at 10s intervals
  exhaustionAlertWindowMs: 15 * 60 * 1000, // 15 minutes
  trendSampleCount: 30,
  maxWaitSamples: 100,
  maxConnectionRecords: 500,
};

interface TrendSample {
  timestamp: number;
  activeCount: number;
  waitingCount: number;
  utilization: number;
}

export class ConnectionPoolDiagnosticsService extends EventEmitter {
  private readonly options: Required<DiagnosticsOptions>;
  private poolConfig: PoolConfig;

  private connections: Map<string, ConnectionRecord> = new Map();
  private connectionOrder: string[] = [];

  private waitSamples: number[] = [];
  private totalAcquisitions = 0;
  private totalTimeouts = 0;
  private maxDepthObserved = 0;

  private trendSamples: TrendSample[] = [];
  private history: PoolSnapshot[] = [];

  private currentCounts = {
    totalCount: 0,
    idleCount: 0,
    activeCount: 0,
    waitingCount: 0,
  };

  private sampleTimer: NodeJS.Timeout | null = null;
  private leakCheckTimer: NodeJS.Timeout | null = null;
  private started = false;

  constructor(poolConfig: PoolConfig, options: DiagnosticsOptions = {}) {
    super();
    this.poolConfig = { ...poolConfig };
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  start(): void {
    if (this.started) return;
    this.started = true;

    this.sampleTimer = setInterval(() => {
      try {
        this.sample();
      } catch (err) {
        logger.error('ConnectionPoolDiagnostics: sampling failed', { error: err });
      }
    }, this.options.sampleIntervalMs);
    if (typeof this.sampleTimer.unref === 'function') {
      this.sampleTimer.unref();
    }

    // Leak checks run more frequently than sampling to catch leaks promptly.
    const leakCheckInterval = Math.min(this.options.sampleIntervalMs, 30 * 1000);
    this.leakCheckTimer = setInterval(() => {
      try {
        this.checkForLeaks();
      } catch (err) {
        logger.error('ConnectionPoolDiagnostics: leak check failed', { error: err });
      }
    }, leakCheckInterval);
    if (typeof this.leakCheckTimer.unref === 'function') {
      this.leakCheckTimer.unref();
    }
  }

  stop(): void {
    this.started = false;
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }
    if (this.leakCheckTimer) {
      clearInterval(this.leakCheckTimer);
      this.leakCheckTimer = null;
    }
  }

  updatePoolConfig(config: Partial<PoolConfig>): void {
    this.poolConfig = { ...this.poolConfig, ...config };
  }

  // ---------------------------------------------------------------------------
  // Event ingestion (called from instrumented pool in config/db.ts)
  // ---------------------------------------------------------------------------

  /** Called when a connection is acquired (checked out) from the pool. */
  onConnectionAcquired(connectionId: string, waitTimeMs = 0, stack?: string): void {
    const now = Date.now();
    this.totalAcquisitions++;

    if (waitTimeMs > 0) {
      this.recordWaitSample(waitTimeMs);
    }

    const acquireStack = stack ?? this.captureStack();

    const record: ConnectionRecord = {
      id: connectionId,
      acquiredAt: now,
      releasedAt: null,
      acquireStack,
      waitTimeMs,
      flaggedAsLeak: false,
      inUse: true,
    };

    this.connections.set(connectionId, record);
    this.connectionOrder.push(connectionId);
    this.pruneConnectionRecords();

    this.currentCounts.activeCount = this.countInUse();
    this.currentCounts.idleCount = Math.max(0, this.currentCounts.totalCount - this.currentCounts.activeCount);
  }

  /** Called when a connection is released back to the pool. */
  onConnectionReleased(connectionId: string): void {
    const record = this.connections.get(connectionId);
    if (record) {
      record.releasedAt = Date.now();
      record.inUse = false;
    }
    this.currentCounts.activeCount = this.countInUse();
    this.currentCounts.idleCount = Math.max(0, this.currentCounts.totalCount - this.currentCounts.activeCount);
  }

  /** Called when a new connection is created by the pool. */
  onConnectionCreated(connectionId: string): void {
    this.currentCounts.totalCount++;
    if (!this.connections.has(connectionId)) {
      const record: ConnectionRecord = {
        id: connectionId,
        acquiredAt: Date.now(),
        releasedAt: Date.now(),
        acquireStack: '',
        waitTimeMs: 0,
        flaggedAsLeak: false,
        inUse: false,
      };
      this.connections.set(connectionId, record);
      this.connectionOrder.push(connectionId);
      this.pruneConnectionRecords();
    }
    this.currentCounts.activeCount = this.countInUse();
    this.currentCounts.idleCount = Math.max(0, this.currentCounts.totalCount - this.currentCounts.activeCount);
  }

  /** Called when a connection is destroyed/closed by the pool. */
  onConnectionDestroyed(connectionId: string): void {
    this.connections.delete(connectionId);
    this.currentCounts.totalCount = Math.max(0, this.currentCounts.totalCount - 1);
    this.currentCounts.activeCount = this.countInUse();
    this.currentCounts.idleCount = Math.max(0, this.currentCounts.totalCount - this.currentCounts.activeCount);
  }

  /** Called when a connection request is queued (pool exhausted). */
  onConnectionQueued(waitingCount: number): void {
    this.currentCounts.waitingCount = waitingCount;
    if (waitingCount > this.maxDepthObserved) {
      this.maxDepthObserved = waitingCount;
    }
  }

  /** Called when a queued request is dequeued (acquired or timed out). */
  onConnectionDequeued(waitingCount: number): void {
    this.currentCounts.waitingCount = Math.max(0, waitingCount);
  }

  /** Called when a connection request times out waiting for a connection. */
  onConnectionTimeout(): void {
    this.totalTimeouts++;
  }

  /** Called when the pool emits a generic state update. */
  onPoolStateUpdate(state: Partial<PoolConfig> & {
    totalCount?: number;
    idleCount?: number;
    waitingCount?: number;
  }): void {
    if (state.max !== undefined || state.min !== undefined || state.idleTimeoutMillis !== undefined || state.connectionTimeoutMillis !== undefined) {
      this.updatePoolConfig({
        max: state.max ?? this.poolConfig.max,
        min: state.min ?? this.poolConfig.min,
        idleTimeoutMillis: state.idleTimeoutMillis ?? this.poolConfig.idleTimeoutMillis,
        connectionTimeoutMillis: state.connectionTimeoutMillis ?? this.poolConfig.connectionTimeoutMillis,
      });
    }
    if (state.totalCount !== undefined) this.currentCounts.totalCount = state.totalCount;
    if (state.idleCount !== undefined) this.currentCounts.idleCount = state.idleCount;
    if (state.waitingCount !== undefined) {
      this.currentCounts.waitingCount = state.waitingCount;
      if (state.waitingCount > this.maxDepthObserved) {
        this.maxDepthObserved = state.waitingCount;
      }
    }
    this.currentCounts.activeCount = Math.max(0, this.currentCounts.totalCount - this.currentCounts.idleCount);
  }

  // ---------------------------------------------------------------------------
  // Leak detection
  // ---------------------------------------------------------------------------

  checkForLeaks(): LeakReport[] {
    const now = Date.now();
    const threshold = this.options.leakThresholdMs;
    const newLeaks: LeakReport[] = [];

    for (const record of this.connections.values()) {
      if (!record.inUse || record.releasedAt !== null) continue;
      const heldForMs = now - record.acquiredAt;
      if (heldForMs > threshold && !record.flaggedAsLeak) {
        record.flaggedAsLeak = true;
        const report: LeakReport = {
          connectionId: record.id,
          heldForMs,
          thresholdMs: threshold,
          acquireStack: record.acquireStack,
          acquiredAt: record.acquiredAt,
        };
        newLeaks.push(report);
        logger.warn('ConnectionPoolDiagnostics: potential connection leak detected', {
          connectionId: record.id,
          heldForMs,
          thresholdMs: threshold,
          acquireStack: record.acquireStack,
        });
        this.emit('leak', report);
      }
    }

    return newLeaks;
  }

  getActiveLeaks(): LeakReport[] {
    const now = Date.now();
    const threshold = this.options.leakThresholdMs;
    const leaks: LeakReport[] = [];
    for (const record of this.connections.values()) {
      if (!record.inUse || record.releasedAt !== null) continue;
      const heldForMs = now - record.acquiredAt;
      if (heldForMs > threshold) {
        leaks.push({
          connectionId: record.id,
          heldForMs,
          thresholdMs: threshold,
          acquireStack: record.acquireStack,
          acquiredAt: record.acquiredAt,
        });
      }
    }
    return leaks;
  }

  // ---------------------------------------------------------------------------
  // Idle statistics
  // ---------------------------------------------------------------------------

  getIdleStats(): IdleStats {
    const now = Date.now();
    const idleDurations: number[] = [];

    for (const record of this.connections.values()) {
      if (record.inUse) continue;
      const idleSince = record.releasedAt ?? record.acquiredAt;
      idleDurations.push(Math.max(0, now - idleSince));
    }

    const distribution = {
      under1s: 0,
      under10s: 0,
      under1m: 0,
      under5m: 0,
      over5m: 0,
    };

    let sum = 0;
    let max = 0;
    let min = idleDurations.length > 0 ? Infinity : 0;

    for (const d of idleDurations) {
      sum += d;
      if (d > max) max = d;
      if (d < min) min = d;
      if (d < 1000) distribution.under1s++;
      else if (d < 10_000) distribution.under10s++;
      else if (d < 60_000) distribution.under1m++;
      else if (d < 300_000) distribution.under5m++;
      else distribution.over5m++;
    }

    const idleCount = idleDurations.length;
    const averageIdleMs = idleCount > 0 ? sum / idleCount : 0;

    return {
      idleCount,
      totalCount: this.currentCounts.totalCount,
      activeCount: this.currentCounts.activeCount,
      waitingCount: this.currentCounts.waitingCount,
      averageIdleMs,
      maxIdleMs: max,
      minIdleMs: idleCount > 0 ? min : 0,
      idleDurationDistribution: distribution,
    };
  }

  // ---------------------------------------------------------------------------
  // Queue statistics
  // ---------------------------------------------------------------------------

  getQueueStats(): QueueStats {
    const samples = this.waitSamples;
    const sum = samples.reduce((a, b) => a + b, 0);
    const averageWaitMs = samples.length > 0 ? sum / samples.length : 0;
    const maxWaitMs = samples.length > 0 ? Math.max(...samples) : 0;

    return {
      currentDepth: this.currentCounts.waitingCount,
      maxDepthObserved: this.maxDepthObserved,
      averageWaitMs,
      maxWaitMs,
      totalAcquisitions: this.totalAcquisitions,
      totalTimeouts: this.totalTimeouts,
      recentWaitSamples: samples.slice(-this.options.maxWaitSamples),
    };
  }

  private recordWaitSample(waitMs: number): void {
    this.waitSamples.push(waitMs);
    if (this.waitSamples.length > this.options.maxWaitSamples) {
      this.waitSamples.splice(0, this.waitSamples.length - this.options.maxWaitSamples);
    }
  }

  // ---------------------------------------------------------------------------
  // Exhaustion prediction
  // ---------------------------------------------------------------------------

  predictExhaustion(): ExhaustionPrediction {
    const max = Math.max(1, this.poolConfig.max);
    const utilization = Math.min(1, this.currentCounts.totalCount / max);
    const samples = this.trendSamples.slice(-this.options.trendSampleCount);
    const alertWindowMs = this.options.exhaustionAlertWindowMs;

    if (samples.length < 3) {
      return {
        willExhaust: false,
        estimatedMinutesToExhaustion: null,
        utilization,
        projectedUtilization: utilization,
        confidence: 0,
        message: 'Insufficient samples for exhaustion prediction',
      };
    }

    // Linear regression over (time, utilization) samples.
    const n = samples.length;
    const t0 = samples[0].timestamp;
    let sumX = 0;
    let sumY = 0;
    let sumXY = 0;
    let sumXX = 0;

    for (const s of samples) {
      const x = (s.timestamp - t0) / 1000; // seconds
      const y = s.utilization;
      sumX += x;
      sumY += y;
      sumXY += x * y;
      sumXX += x * x;
    }

    const denom = n * sumXX - sumX * sumX;
    const slope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0; // utilization per second
    const intercept = (sumY - slope * sumX) / n;

    const lastSample = samples[n - 1];
    const lastX = (lastSample.timestamp - t0) / 1000;
    const currentProjected = slope * lastX + intercept;

    const windowSeconds = alertWindowMs / 1000;
    const projectedUtilization = Math.min(1, Math.max(0, currentProjected + slope * windowSeconds));

    const confidence = Math.min(1, n / this.options.trendSampleCount);

    let willExhaust = false;
    let estimatedMinutesToExhaustion: number | null = null;

    if (slope > 0) {
      const secondsToExhaust = (1 - currentProjected) / slope;
      if (secondsToExhaust > 0 && secondsToExhaust * 1000 <= alertWindowMs) {
        willExhaust = true;
        estimatedMinutesToExhaustion = secondsToExhaust / 60;
      }
    }

    // Also flag if utilization is already at/near capacity with waiting requests.
    if (!willExhaust && utilization >= 0.95 && this.currentCounts.waitingCount > 0) {
      willExhaust = true;
      estimatedMinutesToExhaustion = 0;
    }

    let message: string;
    if (willExhaust) {
      message =
        estimatedMinutesToExhaustion !== null && estimatedMinutesToExhaustion > 0
          ? `Pool exhaustion predicted in ~${estimatedMinutesToExhaustion.toFixed(1)} minutes`
          : 'Pool is at or near exhaustion';
    } else {
      message = 'No exhaustion predicted within alert window';
    }

    return {
      willExhaust,
      estimatedMinutesToExhaustion,
      utilization,
      projectedUtilization,
      confidence,
      message,
    };
  }

  // ---------------------------------------------------------------------------
  // Health summary
  // ---------------------------------------------------------------------------

  getHealthSummary(): HealthSummary {
    const issues: string[] = [];
    let score = 100;

    const max = Math.max(1, this.poolConfig.max);
    const utilization = this.currentCounts.totalCount / max;

    if (utilization >= 0.95) {
      score -= 30;
      issues.push(`Pool utilization critical (${(utilization * 100).toFixed(0)}%)`);
    } else if (utilization >= 0.8) {
      score -= 15;
      issues.push(`Pool utilization high (${(utilization * 100).toFixed(0)}%)`);
    }

    if (this.currentCounts.waitingCount > 0) {
      score -= Math.min(25, this.currentCounts.waitingCount * 5);
      issues.push(`${this.currentCounts.waitingCount} requests waiting for a connection`);
    }

    const leaks = this.getActiveLeaks();
    if (leaks.length > 0) {
      score -= Math.min(30, leaks.length * 10);
      issues.push(`${leaks.length} potential connection leak(s) detected`);
    }

    const prediction = this.predictExhaustion();
    if (prediction.willExhaust) {
      score -= 20;
      issues.push(prediction.message);
    }

    if (this.totalTimeouts > 0) {
      const timeoutRate = this.totalAcquisitions > 0 ? this.totalTimeouts / this.totalAcquisitions : 0;
      if (timeoutRate > 0.05) {
        score -= 15;
        issues.push(`High connection timeout rate (${(timeoutRate * 100).toFixed(1)}%)`);
      }
    }

    score = Math.max(0, Math.min(100, score));

    let status: HealthSummary['status'];
    if (score >= 80) status = 'healthy';
    else if (score >= 50) status = 'degraded';
    else status = 'critical';

    return { status, score, issues };
  }

  // ---------------------------------------------------------------------------
  // Snapshot & history API
  // ---------------------------------------------------------------------------

  getSnapshot(): PoolSnapshot {
    const idleStats = this.getIdleStats();
    const queueStats = this.getQueueStats();
    const leaks = this.getActiveLeaks();
    const exhaustionPrediction = this.predictExhaustion();
    const health = this.getHealthSummary();
    const max = Math.max(1, this.poolConfig.max);

    return {
      timestamp: Date.now(),
      totalCount: this.currentCounts.totalCount,
      idleCount: this.currentCounts.idleCount,
      activeCount: this.currentCounts.activeCount,
      waitingCount: this.currentCounts.waitingCount,
      maxConnections: this.poolConfig.max,
      utilization: Math.min(1, this.currentCounts.totalCount / max),
      idleStats,
      queueStats,
      leakCount: leaks.length,
      activeLeaks: leaks,
      exhaustionPrediction,
      health,
    };
  }

  getHistory(limit?: number): PoolSnapshot[] {
    if (limit !== undefined && limit > 0) {
      return this.history.slice(-limit);
    }
    return [...this.history];
  }

  getConnectionRecords(): ConnectionRecord[] {
    return Array.from(this.connections.values());
  }

  // ---------------------------------------------------------------------------
  // Sampling
  // ---------------------------------------------------------------------------

  private sample(): void {
    const snapshot = this.getSnapshot();

    this.history.push(snapshot);
    if (this.history.length > this.options.maxHistorySize) {
      this.history.splice(0, this.history.length - this.options.maxHistorySize);
    }

    this.trendSamples.push({
      timestamp: snapshot.timestamp,
      activeCount: snapshot.activeCount,
      waitingCount: snapshot.waitingCount,
      utilization: snapshot.utilization,
    });
    if (this.trendSamples.length > this.options.trendSampleCount * 2) {
      this.trendSamples.splice(0, this.trendSamples.length - this.options.trendSampleCount * 2);
    }

    if (snapshot.exhaustionPrediction.willExhaust) {
      logger.warn('ConnectionPoolDiagnostics: pool exhaustion predicted', {
        message: snapshot.exhaustionPrediction.message,
        utilization: snapshot.exhaustionPrediction.utilization,
        waitingCount: snapshot.waitingCount,
      });
      this.emit('exhaustion-predicted', snapshot.exhaustionPrediction);
    }

    if (snapshot.health.status !== 'healthy') {
      this.emit('health-degraded', snapshot.health);
    }

    this.emit('snapshot', snapshot);
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private countInUse(): number {
    let count = 0;
    for (const record of this.connections.values()) {
      if (record.inUse) count++;
    }
    return count;
  }

  private pruneConnectionRecords(): void {
    const max = this.options.maxConnectionRecords;
    while (this.connectionOrder.length > max) {
      const oldestId = this.connectionOrder.shift();
      if (!oldestId) break;
      const record = this.connections.get(oldestId);
      // Only prune records that are no longer in use to avoid losing leak tracking.
      if (record && !record.inUse) {
        this.connections.delete(oldestId);
      } else if (record && record.inUse) {
        // Keep in-use records; re-append to end so they aren't pruned next.
        this.connectionOrder.push(oldestId);
        break;
      }
    }
  }

  private captureStack(): string {
    const err = new Error('acquire stack');
    const stack = err.stack ?? '';
    // Drop the first two lines (Error message + this method).
    return stack.split('\n').slice(2).join('\n');
  }
}

// -----------------------------------------------------------------------------
// Singleton factory for use by routes and config/db.ts
// -----------------------------------------------------------------------------

let defaultInstance: ConnectionPoolDiagnosticsService | null = null;

export function initConnectionPoolDiagnostics(
  poolConfig: PoolConfig,
  options?: DiagnosticsOptions
): ConnectionPoolDiagnosticsService {
  if (defaultInstance) {
    defaultInstance.stop();
  }
  defaultInstance = new ConnectionPoolDiagnosticsService(poolConfig, options);
  defaultInstance.start();
  return defaultInstance;
}

export function getConnectionPoolDiagnostics(): ConnectionPoolDiagnosticsService | null {
  return defaultInstance;
}

export function resetConnectionPoolDiagnostics(): void {
  if (defaultInstance) {
    defaultInstance.stop();
    defaultInstance = null;
  }
}

export default ConnectionPoolDiagnosticsService;