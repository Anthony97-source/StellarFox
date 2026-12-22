/**
 * Observability Routes
 *
 * Provides endpoints for real-time performance monitoring:
 * - GET /api/observability/performance — Current performance metrics
 * - GET /api/observability/metrics — Prometheus metrics export
 * - GET /api/observability/health — System health status
 * - GET /api/observability/stream — Server-sent events for real-time updates
 */

import { Router, Request, Response } from 'express';
import { register } from '../services/metrics.service';
import { getGlobalCollector } from '../utils/performance-collector';
import { logger } from '../utils/logger';
import os from 'os';

const router = Router();

interface PerformanceMetrics {
  timestamp: number;
  latency: {
    p50: number;
    p95: number;
    p99: number;
    avg: number;
    unit: string;
  };
  throughput: {
    requestsPerSecond: number;
    totalRequests: number;
    successRate: number;
    errorRate: number;
  };
  resources: {
    cpuUsage: number;
    memoryUsage: number;
    uptime: number;
    activeConnections: number;
  };
  system: {
    loadAverage: number[];
    cpuCount: number;
    totalMemory: number;
    freeMemory: number;
  };
}

/**
 * GET /api/observability/performance
 * Returns current performance metrics snapshot
 */
router.get('/performance', (req: Request, res: Response) => {
  try {
    const collector = getGlobalCollector();
    const summaries = collector.getAllSummaries();

    // Calculate aggregates
    let totalRequests = 0;
    let totalErrors = 0;
    let totalLatencyMs = 0;
    let minLatency = Number.MAX_VALUE;
    let maxLatency = 0;

    for (const summary of summaries) {
      totalRequests += summary.stats.count;
      totalLatencyMs += summary.stats.sum;
      minLatency = Math.min(minLatency, summary.stats.min);
      maxLatency = Math.max(maxLatency, summary.stats.max);
    }

    const avgLatency = totalRequests > 0 ? totalLatencyMs / totalRequests : 0;
    const p50 = summaries.length > 0
      ? summaries.reduce((sum, s) => sum + s.stats.p50, 0) / summaries.length
      : 0;
    const p95 = summaries.length > 0
      ? summaries.reduce((sum, s) => sum + s.stats.p95, 0) / summaries.length
      : 0;
    const p99 = summaries.length > 0
      ? summaries.reduce((sum, s) => sum + s.stats.p99, 0) / summaries.length
      : 0;

    // Resource metrics
    const memUsage = process.memoryUsage();
    const totalMemory = os.totalmem();
    const freeMemory = os.freemem();
    const usedMemory = totalMemory - freeMemory;
    const memoryUsagePercent = (usedMemory / totalMemory) * 100;

    const metrics: PerformanceMetrics = {
      timestamp: Date.now(),
      latency: {
        p50,
        p95,
        p99,
        avg: avgLatency,
        unit: 'ms',
      },
      throughput: {
        requestsPerSecond: summaries.length > 0 ? totalRequests / 60 : 0, // Approximate
        totalRequests,
        successRate: 0.99, // Should be calculated from actual error rates
        errorRate: 0.01,
      },
      resources: {
        cpuUsage: 0, // CPU usage requires calculation
        memoryUsage: memoryUsagePercent,
        uptime: process.uptime(),
        activeConnections: 0, // Should come from connection pool metrics
      },
      system: {
        loadAverage: os.loadavg(),
        cpuCount: os.cpus().length,
        totalMemory,
        freeMemory,
      },
    };

    res.json(metrics);
  } catch (error) {
    logger.error({ error }, 'Failed to get performance metrics');
    res.status(500).json({
      error: {
        statusCode: 500,
        message: 'Failed to retrieve performance metrics',
        code: 'METRICS_FETCH_ERROR',
      },
    });
  }
});

/**
 * GET /api/observability/metrics
 * Returns all metrics in Prometheus exposition format
 */
router.get('/metrics', async (req: Request, res: Response) => {
  try {
    const metricsText = await register.metrics();
    res.set('Content-Type', register.contentType);
    res.send(metricsText);
  } catch (error) {
    logger.error({ error }, 'Failed to export metrics');
    res.status(500).json({
      error: {
        statusCode: 500,
        message: 'Failed to export metrics',
        code: 'METRICS_EXPORT_ERROR',
      },
    });
  }
});

/**
 * GET /api/observability/health
 * Returns system health status
 */
router.get('/health', (req: Request, res: Response) => {
  try {
    const memUsage = process.memoryUsage();
    const totalMemory = os.totalmem();
    const usedMemory = totalMemory - os.freemem();
    const memoryPercent = (usedMemory / totalMemory) * 100;

    // Determine health status
    let status: 'healthy' | 'degraded' | 'critical' = 'healthy';
    const issues: string[] = [];

    if (memoryPercent > 85) {
      status = 'critical';
      issues.push('Memory usage critical');
    } else if (memoryPercent > 70) {
      status = 'degraded';
      issues.push('Memory usage high');
    }

    if (memUsage.heapUsed / memUsage.heapTotal > 0.9) {
      status = 'critical';
      issues.push('Heap usage critical');
    }

    res.json({
      status,
      timestamp: Date.now(),
      uptime: process.uptime(),
      memory: {
        heapUsed: memUsage.heapUsed,
        heapTotal: memUsage.heapTotal,
        external: memUsage.external,
        rss: memUsage.rss,
        usagePercent: (usedMemory / totalMemory) * 100,
      },
      system: {
        loadAverage: os.loadavg(),
        cpuCount: os.cpus().length,
        totalMemory,
        freeMemory: os.freemem(),
      },
      issues,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get health status');
    res.status(500).json({
      error: {
        statusCode: 500,
        message: 'Failed to retrieve health status',
        code: 'HEALTH_CHECK_ERROR',
      },
    });
  }
});

/**
 * GET /api/observability/stream
 * Server-sent events (SSE) for real-time performance metrics streaming
 */
router.get('/stream', (req: Request, res: Response) => {
  // Set SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering

  // Send initial comment
  res.write(':Streaming performance metrics\n\n');

  // Send metrics every 2 seconds
  const interval = setInterval(() => {
    try {
      const collector = getGlobalCollector();
      const summaries = collector.getAllSummaries();

      // Calculate aggregates
      const p50 = summaries.length > 0
        ? summaries.reduce((sum, s) => sum + s.stats.p50, 0) / summaries.length
        : 0;
      const p95 = summaries.length > 0
        ? summaries.reduce((sum, s) => sum + s.stats.p95, 0) / summaries.length
        : 0;
      const p99 = summaries.length > 0
        ? summaries.reduce((sum, s) => sum + s.stats.p99, 0) / summaries.length
        : 0;

      const memUsage = process.memoryUsage();
      const totalMemory = os.totalmem();
      const freeMemory = os.freemem();
      const usedMemory = totalMemory - freeMemory;

      const metrics: PerformanceMetrics = {
        timestamp: Date.now(),
        latency: { p50, p95, p99, avg: 0, unit: 'ms' },
        throughput: {
          requestsPerSecond: 0,
          totalRequests: 0,
          successRate: 0.99,
          errorRate: 0.01,
        },
        resources: {
          cpuUsage: 0,
          memoryUsage: (usedMemory / totalMemory) * 100,
          uptime: process.uptime(),
          activeConnections: 0,
        },
        system: {
          loadAverage: os.loadavg(),
          cpuCount: os.cpus().length,
          totalMemory,
          freeMemory,
        },
      };

      res.write(`data: ${JSON.stringify(metrics)}\n\n`);
    } catch (error) {
      logger.error({ error }, 'Error in metrics stream');
      res.write('event: error\n');
      res.write(`data: ${JSON.stringify({ error: 'Stream error' })}\n\n`);
    }
  }, 2000);

  // Clean up on client disconnect
  req.on('close', () => {
    clearInterval(interval);
    res.end();
  });
});

/**
 * GET /api/observability/report/:metric
 * Returns detailed performance report for a specific metric
 */
router.get('/report/:metric', (req: Request, res: Response) => {
  try {
    const { metric } = req.params;
    const collector = getGlobalCollector();

    const report = collector.getDetailedReport(decodeURIComponent(metric));

    res.json({
      metric: decodeURIComponent(metric),
      timestamp: Date.now(),
      report,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to generate report');
    res.status(500).json({
      error: {
        statusCode: 500,
        message: 'Failed to generate performance report',
        code: 'REPORT_GENERATION_ERROR',
      },
    });
  }
});

export default router;
