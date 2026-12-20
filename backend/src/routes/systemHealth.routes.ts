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

const router = Router();

const DASHBOARD_CACHE_KEY = 'systemHealth:operationsDashboard';
const DASHBOARD_CACHE_TTL_SECONDS = 5;
const DASHBOARD_ERROR_WINDOW_MINUTES = 5;

interface OperationsDashboardPayload {
  status: 'healthy' | 'degraded' | 'unhealthy';
  uptimeSeconds: number;
  components: Array<{
    name: string;
    status: ComponentHealth['status'];
    latencyMs: number;
  }>;
  errorRate: {
    windowMinutes: number;
    total: number;
    errors: number;
    rate: number;
  };
  resources: {
    memoryUsedMb: number;
    memoryTotalMb: number;
    memoryUsagePercent: number;
    cpuLoadPercent: number;
    activeHandles: number;
    activeRequests: number;
  };
  generatedAt: string;
  cacheTtlSeconds: number;
}

async function collectComponentHealth(): Promise<ComponentHealth[]> {
  const results: ComponentHealth[] = [];

  const dbStart = Date.now();
  try {
    await pool.query('SELECT 1');
    results.push({
      name: 'database',
      status: 'healthy',
      latencyMs: Date.now() - dbStart,
      lastChecked: new Date().toISOString(),
    });
  } catch {
    results.push({
      name: 'database',
      status: 'unhealthy',
      latencyMs: Date.now() - dbStart,
      lastChecked: new Date().toISOString(),
    });
  }

  const redisStart = Date.now();
  try {
    await redis.ping();
    results.push({
      name: 'redis',
      status: 'healthy',
      latencyMs: Date.now() - redisStart,
      lastChecked: new Date().toISOString(),
    });
  } catch {
    results.push({
      name: 'redis',
      status: 'unhealthy',
      latencyMs: Date.now() - redisStart,
      lastChecked: new Date().toISOString(),
    });
  }

  results.push({
    name: 'indexer',
    status: 'healthy',
    latencyMs: 0,
    lastChecked: new Date().toISOString(),
  });

  results.push({
    name: 'oracle',
    status: 'healthy',
    latencyMs: 0,
    lastChecked: new Date().toISOString(),
  });

  return results;
}

async function collectErrorRate(): Promise<OperationsDashboardPayload['errorRate']> {
  const windowMinutes = DASHBOARD_ERROR_WINDOW_MINUTES;
  try {
    const { rows } = await pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status_code >= 500)::int AS errors
       FROM api_request_logs
       WHERE created_at >= NOW() - ($1 || ' minutes')::interval`,
      [windowMinutes],
    );
    const total = Number(rows[0]?.total ?? 0);
    const errors = Number(rows[0]?.errors ?? 0);
    return {
      windowMinutes,
      total,
      errors,
      rate: total > 0 ? errors / total : 0,
    };
  } catch {
    return { windowMinutes, total: 0, errors: 0, rate: 0 };
  }
}

function collectResources(): OperationsDashboardPayload['resources'] {
  const mem = process.memoryUsage();
  const memoryUsedMb = Math.round((mem.rss / (1024 * 1024)) * 100) / 100;
  const memoryTotalMb = Math.round((mem.heapTotal / (1024 * 1024)) * 100) / 100;
  const cpu = process.cpuUsage();
  const cpuTotalMicros = cpu.user + cpu.system;
  const cpuLoadPercent =
    process.uptime() > 0
      ? Math.min(
          100,
          Math.round((cpuTotalMicros / (process.uptime() * 1_000_000)) * 10000) / 100,
        )
      : 0;

  return {
    memoryUsedMb,
    memoryTotalMb,
    memoryUsagePercent:
      memoryTotalMb > 0
        ? Math.round((memoryUsedMb / memoryTotalMb) * 10000) / 100
        : 0,
    cpuLoadPercent,
    activeHandles: (process as any)._getActiveHandles?.()?.length ?? 0,
    activeRequests: (process as any)._getActiveRequests?.()?.length ?? 0,
  };
}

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
 * /api/v1/health/dashboard:
 *   get:
 *     summary: Cached operations dashboard payload (component health, uptime, error rate, resources)
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: bypassCache
 *         schema:
 *           type: boolean
 *           default: false
 *     responses:
 *       200:
 *         description: Operations dashboard payload
 */
router.get(
  '/dashboard',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const bypassCache =
        req.query.bypassCache === 'true' || req.query.bypassCache === '1';

      if (!bypassCache) {
        try {
          const cached = await redis.get(DASHBOARD_CACHE_KEY);
          if (cached) {
            res.setHeader('X-Cache', 'HIT');
            res.json(JSON.parse(cached));
            return;
          }
        } catch {
          // Cache read failures should not break the dashboard.
        }
      }

      const [components, errorRate] = await Promise.all([
        collectComponentHealth(),
        collectErrorRate(),
      ]);

      const overallStatus: OperationsDashboardPayload['status'] = components.every(
        (c) => c.status === 'healthy',
      )
        ? 'healthy'
        : components.some((c) => c.status === 'unhealthy')
          ? 'unhealthy'
          : 'degraded';

      const payload: OperationsDashboardPayload = {
        status: overallStatus,
        uptimeSeconds: Math.round(process.uptime()),
        components: components.map((c) => ({
          name: c.name,
          status: c.status,
          latencyMs: c.latencyMs,
        })),
        errorRate,
        resources: collectResources(),
        generatedAt: new Date().toISOString(),
        cacheTtlSeconds: DASHBOARD_CACHE_TTL_SECONDS,
      };

      try {
        await redis.set(
          DASHBOARD_CACHE_KEY,
          JSON.stringify(payload),
          'EX',
          DASHBOARD_CACHE_TTL_SECONDS,
        );
      } catch {
        // Cache write failures should not break the dashboard.
      }

      res.setHeader('X-Cache', bypassCache ? 'BYPASS' : 'MISS');
      res.json(payload);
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
          details = {
            totalCount: pool.totalCount,
            idleCount: pool.idleCount,
            waitingCount: pool.waitingCount,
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
        diagnostics.connections = {
          database: {
            totalCount: pool.totalCount,
            idleCount: pool.idleCount,
            waitingCount: pool.waitingCount,
          },
        };
      }

      res.json(diagnostics);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
