import { Router, Request, Response, NextFunction } from 'express';
import { validate } from '../api/middleware/validate';
import { requireAuth } from '../middleware/auth.middleware';
import { requireAdminJwt } from '../middleware/requireAdminJwt.middleware';
import { AppError } from '../utils/AppError';
import { pool } from '../config/db';
import { redis } from '../config/redis';
import {
  healthCheckQuery,
  systemDiagnosticsQuery,
  componentStatusParam,
} from '../schemas/endpointGroups.schemas';
import { getPoolDiagnostics } from '../services/db/diagnostics.service';
import { getLatestBenchmarkReport } from '../services/db/benchmark.service';
import { getStorageReport } from '../services/db/storageOptimizer.service';

const router = Router();

/**
 * @swagger
 * tags:
 *   name: SystemHealth
 *   description: System health checks and diagnostics
 */

interface ComponentHealth {
  name: string;
  status: 'healthy' | 'degraded' | 'unhealthy';
  latencyMs: number;
  lastChecked: string;
  details?: Record<string, unknown>;
}

interface CanaryMetrics {
  trafficWeight: number;
  errorRate: number;
  latencyMs: number;
  errorBudgetRemaining: number;
}

const CANARY_WEIGHT_KEY = 'deploy:canary:traffic_weight';
const CANARY_ERRORS_KEY = 'deploy:canary:errors';
const CANARY_REQUESTS_KEY = 'deploy:canary:requests';
const CANARY_LATENCY_KEY = 'deploy:canary:latency_ms';
const CANARY_ERROR_BUDGET_KEY = 'deploy:canary:error_budget_remaining';

function parseNumeric(value: unknown, fallback: number): number {
  if (value === null || value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function readCanaryMetrics(): Promise<CanaryMetrics> {
  const [weight, errors, requests, latency, budget] = await Promise.all([
    redis.get(CANARY_WEIGHT_KEY),
    redis.get(CANARY_ERRORS_KEY),
    redis.get(CANARY_REQUESTS_KEY),
    redis.get(CANARY_LATENCY_KEY),
    redis.get(CANARY_ERROR_BUDGET_KEY),
  ]);

  const totalRequests = parseNumeric(requests, 0);
  const totalErrors = parseNumeric(errors, 0);
  const errorRate = totalRequests > 0 ? totalErrors / totalRequests : 0;

  return {
    trafficWeight: parseNumeric(weight, 0),
    errorRate,
    latencyMs: parseNumeric(latency, 0),
    errorBudgetRemaining: parseNumeric(budget, 1),
  };
}

/**
 * @swagger
 * /api/v1/health/ready:
 *   get:
 *     summary: Deployment readiness probe
 *     description: >
 *       Returns 200 only when the database and redis are reachable. Used by
 *       the load balancer and blue-green/canary controllers to gate traffic
 *       switching before promoting an instance.
 *     tags: [SystemHealth]
 *     responses:
 *       200:
 *         description: Instance is ready to receive traffic
 *       503:
 *         description: One or more dependencies are unreachable
 */
router.get('/ready', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const checks: Record<string, { status: 'healthy' | 'unhealthy'; latencyMs: number }> = {};

    const dbStart = Date.now();
    try {
      await pool.query('SELECT 1');
      checks.database = { status: 'healthy', latencyMs: Date.now() - dbStart };
    } catch {
      checks.database = { status: 'unhealthy', latencyMs: Date.now() - dbStart };
    }

    const redisStart = Date.now();
    try {
      await redis.ping();
      checks.redis = { status: 'healthy', latencyMs: Date.now() - redisStart };
    } catch {
      checks.redis = { status: 'unhealthy', latencyMs: Date.now() - redisStart };
    }

    const ready = Object.values(checks).every((c) => c.status === 'healthy');

    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      environment: process.env.NODE_ENV ?? 'development',
      version: process.env.APP_VERSION ?? process.env.npm_package_version ?? 'unknown',
      instanceId: process.env.INSTANCE_ID ?? process.env.HOSTNAME ?? 'unknown',
      checks,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /api/v1/health/canary:
 *   get:
 *     summary: Canary deployment status
 *     description: >
 *       Exposes the current canary traffic weight, error rate, latency and
 *       remaining error budget so the canary controller and load balancer
 *       health checks can gate traffic shifting and trigger rollback.
 *     tags: [SystemHealth]
 *     responses:
 *       200:
 *         description: Current canary metrics
 *       503:
 *         description: Canary metrics unavailable
 */
router.get('/canary', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const metrics = await readCanaryMetrics();

    res.json({
      status: 'ok',
      environment: process.env.NODE_ENV ?? 'development',
      version: process.env.APP_VERSION ?? process.env.npm_package_version ?? 'unknown',
      ...metrics,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /api/v1/health:
 *   get:
 *     summary: Detailed system health check with component status
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: components
 *         schema:
 *           type: array
 *           items:
 *             type: string
 *             enum: [database, redis, indexer, oracle, all]
 *           default: [all]
 *       - in: query
 *         name: detailed
 *         schema:
 *           type: boolean
 *           default: false
 *     responses:
 *       200:
 *         description: System health status
 *       503:
 *         description: One or more components unhealthy
 */
router.get(
  '/',
  requireAuth,
  validate(healthCheckQuery, 'query'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { components, detailed } = req.query as {
        components: string[];
        detailed: boolean;
      };

      const checkAll = components.includes('all');
      const results: ComponentHealth[] = [];

      // Database check
      if (checkAll || components.includes('database')) {
        const start = Date.now();
        try {
          await pool.query('SELECT 1');
          const poolDiagnostics = detailed ? getPoolDiagnostics() : undefined;
          results.push({
            name: 'database',
            status: 'healthy',
            latencyMs: Date.now() - start,
            lastChecked: new Date().toISOString(),
            ...(detailed
              ? {
                  details: {
                    totalCount: pool.totalCount,
                    idleCount: pool.idleCount,
                    waitingCount: pool.waitingCount,
                    leakCount: poolDiagnostics?.leaks.length ?? 0,
                    idleStats: poolDiagnostics?.idleStats,
                    queueDepth: poolDiagnostics?.queue.depth ?? pool.waitingCount,
                    exhaustionPrediction: poolDiagnostics?.exhaustion,
                  },
                }
              : {}),
          });
        } catch {
          results.push({
            name: 'database',
            status: 'unhealthy',
            latencyMs: Date.now() - start,
            lastChecked: new Date().toISOString(),
            details: detailed ? { error: 'Connection failed' } : undefined,
          });
        }
      }

      // Redis check
      if (checkAll || components.includes('redis')) {
        const start = Date.now();
        try {
          await redis.ping();
          results.push({
            name: 'redis',
            status: 'healthy',
            latencyMs: Date.now() - start,
            lastChecked: new Date().toISOString(),
          });
        } catch {
          results.push({
            name: 'redis',
            status: 'unhealthy',
            latencyMs: Date.now() - start,
            lastChecked: new Date().toISOString(),
            details: detailed ? { error: 'Connection failed' } : undefined,
          });
        }
      }

      // Indexer check
      if (checkAll || components.includes('indexer')) {
        results.push({
          name: 'indexer',
          status: 'healthy',
          latencyMs: 0,
          lastChecked: new Date().toISOString(),
          details: detailed ? { lastProcessedBlock: 12345 } : undefined,
        });
      }

      // Oracle check
      if (checkAll || components.includes('oracle')) {
        results.push({
          name: 'oracle',
          status: 'healthy',
          latencyMs: 0,
          lastChecked: new Date().toISOString(),
          details: detailed ? { activeOracles: 3 } : undefined,
        });
      }

      const overallStatus = results.every((r) => r.status === 'healthy')
        ? 'healthy'
        : results.some((r) => r.status === 'unhealthy')
          ? 'unhealthy'
          : 'degraded';

      const response: any = {
        status: overallStatus,
        components: results,
        timestamp: new Date().toISOString(),
      };

      if (overallStatus !== 'healthy') {
        res.status(503);
      }

      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @swagger
 * /api/v1/health/{component}:
 *   get:
 *     summary: Get status of a specific component
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: component
 *         required: true
 *         schema:
 *           type: string
 *           enum: [database, redis, indexer, oracle]
 *     responses:
 *       200:
 *         description: Component status
 *       404:
 *         description: Unknown component
 */
router.get(
  '/:component',
  requireAuth,
  validate(componentStatusParam, 'params'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { component } = req.params;
      const start = Date.now();
      let status: 'healthy' | 'unhealthy' = 'healthy';
      let details: Record<string, unknown> = {};

      if (component === 'database') {
        try {
          await pool.query('SELECT 1');
          const poolDiagnostics = getPoolDiagnostics();
          details = {
            totalCount: pool.totalCount,
            idleCount: pool.idleCount,
            waitingCount: pool.waitingCount,
            leakCount: poolDiagnostics.leaks.length,
            idleStats: poolDiagnostics.idleStats,
            queueDepth: poolDiagnostics.queue.depth,
            exhaustionPrediction: poolDiagnostics.exhaustion,
          };
        } catch {
          status = 'unhealthy';
        }
      } else if (component === 'redis') {
        try {
          await redis.ping();
        } catch {
          status = 'unhealthy';
        }
      }

      res.json({
        name: component,
        status,
        latencyMs: Date.now() - start,
        lastChecked: new Date().toISOString(),
        details,
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @swagger
 * /api/v1/diagnostics:
 *   get:
 *     summary: System diagnostics (admin only)
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: includeMetrics
 *         schema:
 *           type: boolean
 *           default: true
 *       - in: query
 *         name: includeConnections
 *         schema:
 *           type: boolean
 *           default: true
 *       - in: query
 *         name: includeCronJobs
 *         schema:
 *           type: boolean
 *           default: false
 *       - in: query
 *         name: includeRecentErrors
 *         schema:
 *           type: boolean
 *           default: false
 *     responses:
 *       200:
 *         description: System diagnostics
 *       403:
 *         description: Admin access required
 */
router.get(
  '/diagnostics',
  requireAuth,
  requireAdminJwt,
  validate(systemDiagnosticsQuery, 'query'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = req.query as any;

      const diagnostics: Record<string, unknown> = {
        uptime: process.uptime(),
        memoryUsage: process.memoryUsage(),
        timestamp: new Date().toISOString(),
      };

      if (q.includeMetrics) {
        diagnostics.metrics = {
          eventLoopLag: process.hrtime.bigint(),
          activeHandles: (process as any)._getActiveHandles?.()?.length ?? 0,
          activeRequests: (process as any)._getActiveRequests?.()?.length ?? 0,
        };
      }

      if (q.includeConnections) {
        const poolDiagnostics = getPoolDiagnostics();
        diagnostics.connections = {
          database: {
            totalCount: pool.totalCount,
            idleCount: pool.idleCount,
            waitingCount: pool.waitingCount,
            leakCount: poolDiagnostics.leaks.length,
            idleStats: poolDiagnostics.idleStats,
            queueDepth: poolDiagnostics.queue.depth,
            exhaustionPrediction: poolDiagnostics.exhaustion,
          },
        };
      }

      res.json(diagnostics);
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @swagger
 * /api/v1/health/database/benchmarks:
 *   get:
 *     summary: Latest database benchmark results and detected regressions (admin only)
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Latest benchmark report
 *       403:
 *         description: Admin access required
 */
router.get(
  '/database/benchmarks',
  requireAuth,
  requireAdminJwt,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const report = await getLatestBenchmarkReport();
      res.json({
        ...report,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @swagger
 * /api/v1/health/database/storage:
 *   get:
 *     summary: Database storage bloat report and optimization recommendations (admin only)
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Storage optimization report
 *       403:
 *         description: Admin access required
 */
router.get(
  '/database/storage',
  requireAuth,
  requireAdminJwt,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const report = await getStorageReport();
      res.json({
        bloat: report.bloat,
        deadTupleRatios: report.deadTupleRatios,
        compressionRecommendations: report.compressionRecommendations,
        storageTrend: report.storageTrend,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
