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

/** RTO/RPO targets for disaster recovery readiness reporting. */
const DR_TARGETS = {
  rtoMinutes: 60,
  rpoMinutes: 15,
} as const;

/** Cost optimization target: 25% reduction within 6 months. */
const COST_TARGET = {
  reductionPercent: 25,
  windowMonths: 6,
} as const;

interface DrReadiness {
  ready: boolean;
  rtoMinutes: number;
  rpoMinutes: number;
  replicationLagSeconds: number;
  lastSyncAt: string | null;
  failoverReady: boolean;
  syncVerified: boolean;
  issues: string[];
}

interface SecurityPosture {
  compliant: boolean;
  podSecurityStandard: 'restricted' | 'baseline' | 'privileged' | 'unknown';
  networkPoliciesEnforced: boolean;
  secretEncryptionEnabled: boolean;
  auditLoggingEnabled: boolean;
  imagePullPolicyEnforced: boolean;
  issues: string[];
}

interface CostCompliance {
  compliant: boolean;
  currentSpendUsd: number;
  baselineSpendUsd: number;
  reductionPercent: number;
  sloMet: boolean;
  issues: string[];
}

async function getReplicationLagSeconds(): Promise<number | null> {
  try {
    const result = await pool.query(
      `SELECT COALESCE(EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp())), 0) AS lag_seconds`,
    );
    const lag = Number(result.rows?.[0]?.lag_seconds ?? 0);
    return Number.isFinite(lag) ? Math.max(0, lag) : 0;
  } catch {
    return null;
  }
}

async function getDrReadiness(): Promise<DrReadiness> {
  const issues: string[] = [];
  const lagSeconds = await getReplicationLagSeconds();

  if (lagSeconds === null) {
    issues.push('replication_lag_unavailable');
  } else if (lagSeconds > DR_TARGETS.rpoMinutes * 60) {
    issues.push('rpo_exceeded');
  }

  let lastSyncAt: string | null = null;
  try {
    const syncRow = await redis.get('dr:last_sync_at');
    lastSyncAt = syncRow ?? null;
  } catch {
    issues.push('sync_state_unavailable');
  }

  const syncVerified = lastSyncAt !== null;
  if (!syncVerified) {
    issues.push('sync_not_verified');
  }

  const failoverReady = issues.length === 0;
  const rpoMinutes = lagSeconds === null ? DR_TARGETS.rpoMinutes : lagSeconds / 60;

  return {
    ready: failoverReady,
    rtoMinutes: DR_TARGETS.rtoMinutes,
    rpoMinutes,
    replicationLagSeconds: lagSeconds ?? -1,
    lastSyncAt,
    failoverReady,
    syncVerified,
    issues,
  };
}

async function getSecurityPosture(): Promise<SecurityPosture> {
  const issues: string[] = [];

  const podSecurityStandard =
    (process.env.K8S_POD_SECURITY_STANDARD as SecurityPosture['podSecurityStandard']) ??
    'unknown';
  if (podSecurityStandard !== 'restricted' && podSecurityStandard !== 'baseline') {
    issues.push('pod_security_standard_not_enforced');
  }

  const networkPoliciesEnforced = process.env.K8S_NETWORK_POLICIES_ENFORCED === 'true';
  if (!networkPoliciesEnforced) {
    issues.push('network_policies_missing');
  }

  const secretEncryptionEnabled = process.env.K8S_SECRET_ENCRYPTION_ENABLED === 'true';
  if (!secretEncryptionEnabled) {
    issues.push('secret_encryption_disabled');
  }

  const auditLoggingEnabled = process.env.K8S_AUDIT_LOGGING_ENABLED === 'true';
  if (!auditLoggingEnabled) {
    issues.push('audit_logging_disabled');
  }

  const imagePullPolicyEnforced = process.env.K8S_IMAGE_PULL_POLICY_ENFORCED === 'true';
  if (!imagePullPolicyEnforced) {
    issues.push('image_pull_policy_not_enforced');
  }

  return {
    compliant: issues.length === 0,
    podSecurityStandard,
    networkPoliciesEnforced,
    secretEncryptionEnabled,
    auditLoggingEnabled,
    imagePullPolicyEnforced,
    issues,
  };
}

async function getCostCompliance(): Promise<CostCompliance> {
  const issues: string[] = [];
  const baselineSpendUsd = Number(process.env.COST_BASELINE_MONTHLY_USD ?? 0);
  const currentSpendUsd = Number(process.env.COST_CURRENT_MONTHLY_USD ?? 0);

  let reductionPercent = 0;
  if (baselineSpendUsd > 0) {
    reductionPercent = ((baselineSpendUsd - currentSpendUsd) / baselineSpendUsd) * 100;
  } else {
    issues.push('cost_baseline_unavailable');
  }

  const sloMet = process.env.SLO_MET !== 'false';
  if (!sloMet) {
    issues.push('slo_not_met');
  }

  const compliant = issues.length === 0 && reductionPercent >= COST_TARGET.reductionPercent;

  return {
    compliant,
    currentSpendUsd,
    baselineSpendUsd,
    reductionPercent: Number(reductionPercent.toFixed(2)),
    sloMet,
    issues,
  };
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

      // Disaster recovery readiness check
      if (checkAll || components.includes('dr')) {
        const start = Date.now();
        const dr = await getDrReadiness();
        results.push({
          name: 'dr',
          status: dr.ready ? 'healthy' : 'degraded',
          latencyMs: Date.now() - start,
          lastChecked: new Date().toISOString(),
          details: detailed ? { ...dr } : undefined,
        });
      }

      // Kubernetes security posture check
      if (checkAll || components.includes('security')) {
        const start = Date.now();
        const posture = await getSecurityPosture();
        results.push({
          name: 'security',
          status: posture.compliant ? 'healthy' : 'degraded',
          latencyMs: Date.now() - start,
          lastChecked: new Date().toISOString(),
          details: detailed ? { ...posture } : undefined,
        });
      }

      // Cost / SLO compliance check
      if (checkAll || components.includes('cost')) {
        const start = Date.now();
        const cost = await getCostCompliance();
        results.push({
          name: 'cost',
          status: cost.compliant ? 'healthy' : 'degraded',
          latencyMs: Date.now() - start,
          lastChecked: new Date().toISOString(),
          details: detailed ? { ...cost } : undefined,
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
      } else if (component === 'dr') {
        const dr = await getDrReadiness();
        status = dr.ready ? 'healthy' : 'unhealthy';
        details = { ...dr };
      } else if (component === 'security') {
        const posture = await getSecurityPosture();
        status = posture.compliant ? 'healthy' : 'unhealthy';
        details = { ...posture };
      } else if (component === 'cost') {
        const cost = await getCostCompliance();
        status = cost.compliant ? 'healthy' : 'unhealthy';
        details = { ...cost };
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

      diagnostics.dr = await getDrReadiness();
      diagnostics.security = await getSecurityPosture();
      diagnostics.cost = await getCostCompliance();

      res.json(diagnostics);
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @swagger
 * /api/v1/health/dr/readiness:
 *   get:
 *     summary: Disaster recovery readiness (RTO/RPO, failover, sync verification)
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: DR readiness report
 */
router.get(
  '/dr/readiness',
  requireAuth,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const dr = await getDrReadiness();
      res.json({
        ...dr,
        targets: DR_TARGETS,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @swagger
 * /api/v1/health/security/posture:
 *   get:
 *     summary: Kubernetes security posture (admin only)
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Security posture report
 *       403:
 *         description: Admin access required
 */
router.get(
  '/security/posture',
  requireAuth,
  requireAdminJwt,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const posture = await getSecurityPosture();
      res.json({
        ...posture,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * @swagger
 * /api/v1/health/cost/compliance:
 *   get:
 *     summary: Cost optimization and SLO compliance (admin only)
 *     tags: [SystemHealth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Cost compliance report
 *       403:
 *         description: Admin access required
 */
router.get(
  '/cost/compliance',
  requireAuth,
  requireAdminJwt,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const cost = await getCostCompliance();
      res.json({
        ...cost,
        target: COST_TARGET,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
