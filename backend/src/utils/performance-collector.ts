/**
 * Performance Metrics Collector
 *
 * Collects real-time performance metrics and provides aggregation,
 * trend analysis, and regression detection.
 *
 * Usage:
 *   const collector = new PerformanceCollector();
 *   collector.recordLatency('GET /api/markets', 42);
 *   collector.recordLatency('GET /api/markets', 48);
 *   const summary = collector.getSummary('GET /api/markets');
 */

import logger from 'pino';

const log = logger();

export interface LatencySample {
  timestamp: number;
  value: number;
  labels?: Record<string, string>;
}

export interface LatencyStats {
  count: number;
  min: number;
  max: number;
  mean: number;
  median: number;
  p50: number;
  p75: number;
  p95: number;
  p99: number;
  stdDev: number;
  sum: number;
}

export interface PerformanceSummary {
  metric: string;
  timestamp: number;
  stats: LatencyStats;
  trend: 'improving' | 'stable' | 'degrading';
  trendPercent: number;
  baselineExceeded: boolean;
  alerts: string[];
}

export interface PerformanceBaseline {
  metric: string;
  p50: number;
  p95: number;
  p99: number;
  stdDev: number;
}

/**
 * Performance metrics collector with percentile calculations,
 * trend analysis, and regression detection
 */
export class PerformanceCollector {
  private samples: Map<string, LatencySample[]> = new Map();
  private baselines: Map<string, PerformanceBaseline> = new Map();
  private maxSamples: number = 1000;
  private windowMs: number = 60 * 60 * 1000; // 1 hour window

  constructor(maxSamples = 1000, windowMs = 60 * 60 * 1000) {
    this.maxSamples = maxSamples;
    this.windowMs = windowMs;
  }

  /**
   * Record a latency sample
   */
  recordLatency(metric: string, value: number, labels?: Record<string, string>): void {
    if (!this.samples.has(metric)) {
      this.samples.set(metric, []);
    }

    const samples = this.samples.get(metric)!;
    samples.push({
      timestamp: Date.now(),
      value,
      labels,
    });

    // Trim old samples and maintain window
    this.trimSamples(metric);
  }

  /**
   * Set a baseline for regression detection
   */
  setBaseline(baseline: PerformanceBaseline): void {
    this.baselines.set(baseline.metric, baseline);
    log.debug({ metric: baseline.metric, baseline }, 'Set performance baseline');
  }

  /**
   * Get current statistics for a metric
   */
  getStats(metric: string): LatencyStats | null {
    const samples = this.samples.get(metric);
    if (!samples || samples.length === 0) {
      return null;
    }

    const values = samples.map((s) => s.value).sort((a, b) => a - b);
    const count = values.length;
    const min = values[0];
    const max = values[count - 1];
    const sum = values.reduce((a, b) => a + b, 0);
    const mean = sum / count;

    // Percentiles
    const getPercentile = (p: number) => {
      const index = Math.ceil((p / 100) * count) - 1;
      return values[Math.max(0, Math.min(index, count - 1))];
    };

    const p50 = getPercentile(50);
    const p75 = getPercentile(75);
    const p95 = getPercentile(95);
    const p99 = getPercentile(99);
    const median = count % 2 === 0
      ? (values[count / 2 - 1] + values[count / 2]) / 2
      : values[Math.floor(count / 2)];

    // Standard deviation
    const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / count;
    const stdDev = Math.sqrt(variance);

    return { count, min, max, mean, median, p50, p75, p95, p99, stdDev, sum };
  }

  /**
   * Get a comprehensive performance summary with trend analysis
   */
  getSummary(metric: string): PerformanceSummary {
    const stats = this.getStats(metric);
    if (!stats) {
      return {
        metric,
        timestamp: Date.now(),
        stats: {
          count: 0,
          min: 0,
          max: 0,
          mean: 0,
          median: 0,
          p50: 0,
          p75: 0,
          p95: 0,
          p99: 0,
          stdDev: 0,
          sum: 0,
        },
        trend: 'stable',
        trendPercent: 0,
        baselineExceeded: false,
        alerts: [],
      };
    }

    const trend = this.analyzeTrend(metric);
    const baseline = this.baselines.get(metric);
    const baselineExceeded = baseline ? stats.p95 > baseline.p95 : false;
    const alerts: string[] = [];

    // Generate alerts
    if (baselineExceeded) {
      alerts.push(`p95 latency (${stats.p95.toFixed(0)}ms) exceeds baseline (${baseline!.p95.toFixed(0)}ms)`);
    }

    if (stats.stdDev > stats.mean * 0.5) {
      alerts.push(`High latency variance (stdDev: ${stats.stdDev.toFixed(0)}ms)`);
    }

    if (stats.p99 > stats.p95 * 2) {
      alerts.push(`Extreme tail latency (p99: ${stats.p99.toFixed(0)}ms vs p95: ${stats.p95.toFixed(0)}ms)`);
    }

    return {
      metric,
      timestamp: Date.now(),
      stats,
      trend: trend.direction,
      trendPercent: trend.percent,
      baselineExceeded,
      alerts,
    };
  }

  /**
   * Get all metrics summaries
   */
  getAllSummaries(): PerformanceSummary[] {
    return Array.from(this.samples.keys()).map((metric) => this.getSummary(metric));
  }

  /**
   * Reset all samples for a metric
   */
  reset(metric?: string): void {
    if (metric) {
      this.samples.delete(metric);
    } else {
      this.samples.clear();
    }
  }

  /**
   * Export metrics in Prometheus format
   */
  exportPrometheus(): string {
    const lines: string[] = [];

    for (const [metric, _samples] of this.samples) {
      const stats = this.getStats(metric);
      if (!stats) continue;

      // Replace spaces and special chars with underscores for Prometheus compatibility
      const promMetric = metric.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();

      lines.push(`# HELP perf_${promMetric}_seconds Performance metrics for ${metric}`);
      lines.push(`# TYPE perf_${promMetric}_seconds summary`);
      lines.push(`perf_${promMetric}_seconds_count ${stats.count}`);
      lines.push(`perf_${promMetric}_seconds_sum ${(stats.sum / 1000).toFixed(6)}`);
      lines.push(`perf_${promMetric}_seconds{quantile="0.5"} ${(stats.p50 / 1000).toFixed(6)}`);
      lines.push(`perf_${promMetric}_seconds{quantile="0.95"} ${(stats.p95 / 1000).toFixed(6)}`);
      lines.push(`perf_${promMetric}_seconds{quantile="0.99"} ${(stats.p99 / 1000).toFixed(6)}`);
      lines.push('');
    }

    return lines.join('\n');
  }

  /**
   * Get detailed report with charts and recommendations
   */
  getDetailedReport(metric: string): string {
    const summary = this.getSummary(metric);
    const stats = summary.stats;

    if (stats.count === 0) {
      return `No samples recorded for ${metric}`;
    }

    const report: string[] = [];

    report.push(`Performance Report: ${metric}`);
    report.push(`Generated: ${new Date().toISOString()}`);
    report.push('');

    report.push('Statistics:');
    report.push(`  Samples: ${stats.count}`);
    report.push(`  Min: ${stats.min.toFixed(2)}ms`);
    report.push(`  Max: ${stats.max.toFixed(2)}ms`);
    report.push(`  Mean: ${stats.mean.toFixed(2)}ms`);
    report.push(`  Median: ${stats.median.toFixed(2)}ms`);
    report.push('');

    report.push('Percentiles:');
    report.push(`  p50: ${stats.p50.toFixed(2)}ms`);
    report.push(`  p75: ${stats.p75.toFixed(2)}ms`);
    report.push(`  p95: ${stats.p95.toFixed(2)}ms`);
    report.push(`  p99: ${stats.p99.toFixed(2)}ms`);
    report.push(`  StdDev: ${stats.stdDev.toFixed(2)}ms`);
    report.push('');

    if (summary.trend !== 'stable') {
      report.push(`Trend: ${summary.trend} (${summary.trendPercent > 0 ? '+' : ''}${summary.trendPercent.toFixed(1)}%)`);
      report.push('');
    }

    if (summary.alerts.length > 0) {
      report.push('⚠️  Alerts:');
      summary.alerts.forEach((alert) => report.push(`  - ${alert}`));
      report.push('');
    }

    return report.join('\n');
  }

  /**
   * Analyze trend by comparing recent samples to older ones
   */
  private analyzeTrend(metric: string): { direction: 'improving' | 'stable' | 'degrading'; percent: number } {
    const samples = this.samples.get(metric);
    if (!samples || samples.length < 20) {
      return { direction: 'stable', percent: 0 };
    }

    const now = Date.now();
    const halfWindowMs = this.windowMs / 2;

    const recent = samples.filter((s) => now - s.timestamp < halfWindowMs).map((s) => s.value);
    const older = samples.filter((s) => now - s.timestamp >= halfWindowMs && now - s.timestamp < this.windowMs).map((s) => s.value);

    if (recent.length < 5 || older.length < 5) {
      return { direction: 'stable', percent: 0 };
    }

    const recentMean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const olderMean = older.reduce((a, b) => a + b, 0) / older.length;

    const percentChange = ((recentMean - olderMean) / olderMean) * 100;
    const direction = Math.abs(percentChange) < 5
      ? 'stable'
      : percentChange > 0
      ? 'degrading'
      : 'improving';

    return { direction, percent: percentChange };
  }

  /**
   * Remove samples outside the time window and enforce max samples limit
   */
  private trimSamples(metric: string): void {
    const samples = this.samples.get(metric);
    if (!samples) return;

    const now = Date.now();
    const cutoff = now - this.windowMs;

    // Remove old samples
    const filtered = samples.filter((s) => s.timestamp > cutoff);

    // If still too many samples, keep the most recent ones
    if (filtered.length > this.maxSamples) {
      filtered.splice(0, filtered.length - this.maxSamples);
    }

    this.samples.set(metric, filtered);
  }
}

/**
 * Global singleton instance
 */
let globalCollector: PerformanceCollector | null = null;

export function getGlobalCollector(): PerformanceCollector {
  if (!globalCollector) {
    globalCollector = new PerformanceCollector();
  }
  return globalCollector;
}

export function resetGlobalCollector(): void {
  globalCollector = null;
}
