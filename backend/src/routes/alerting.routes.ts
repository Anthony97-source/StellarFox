/**
 * Alerting API Routes
 * Endpoints for alert management and on-call scheduling
 */

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../utils/logger';
import { getAlertService } from '../services/alert.service';
import { getOnCallService } from '../services/oncall.service';
import { getPagerDutyService } from '../services/pagerduty.service';
import { getAnomalyDetectionService } from '../services/anomaly-detection.service';
import { getAlertSuppressionService } from '../services/alert-suppression.service';
import {
  AlertTriggerRequest,
  AlertSeverity,
  AlertChannel,
  ScheduleType,
} from '../types/alerting.types';

const router = Router();

// Sources emitted by the observability services (synthetic monitoring, SLO
// tracking and cost monitoring). Alerts from these sources are surfaced via
// the observability convenience endpoints below.
const OBSERVABILITY_SOURCES = ['synthetic', 'slo', 'cost'] as const;
type ObservabilitySource = (typeof OBSERVABILITY_SOURCES)[number];

// Validation schemas
const alertTriggerSchema = z.object({
  title: z.string().min(1).max(255),
  description: z.string().min(1).max(5000),
  severity: z.enum([
    AlertSeverity.CRITICAL,
    AlertSeverity.HIGH,
    AlertSeverity.MEDIUM,
    AlertSeverity.LOW,
    AlertSeverity.INFO,
  ]),
  source: z.string().min(1).max(255),
  tags: z.record(z.string()).optional(),
  channels: z.array(z.enum(Object.values(AlertChannel))).optional(),
  metadata: z.record(z.any()).optional(),
});

const observabilityTestSchema = z.object({
  source: z.enum(OBSERVABILITY_SOURCES).optional(),
  triggeredBy: z.string().min(1).max(255).optional(),
});

const observabilityQuerySchema = z.object({
  source: z.enum(OBSERVABILITY_SOURCES).optional(),
  severity: z
    .enum([
      AlertSeverity.CRITICAL,
      AlertSeverity.HIGH,
      AlertSeverity.MEDIUM,
      AlertSeverity.LOW,
      AlertSeverity.INFO,
    ])
    .optional(),
});

const createScheduleSchema = z.object({
  name: z.string().min(1).max(255),
  type: z.enum([ScheduleType.WEEKLY, ScheduleType.BIWEEKLY, ScheduleType.CUSTOM]),
  timezone: z.string(),
});

const addLayerSchema = z.object({
  name: z.string().min(1).max(255),
  rotationTurnLength: z.number().int().positive(),
  members: z.array(
    z.object({
      name: z.string(),
      email: z.string().email(),
      phone: z.string().optional(),
      slackId: z.string().optional(),
    }),
  ),
});

const anomalyScoreSchema = z.object({
  metric: z.string().min(1).max(255),
  value: z.number(),
  timestamp: z.string().datetime().optional(),
  labels: z.record(z.string()).optional(),
});

const suppressionRuleSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(1000).optional(),
  metricSignatures: z.array(z.string().min(1)).optional(),
  pattern: z.string().max(500).optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  maintenance: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const backtestSchema = z.object({
  metric: z.string().min(1).max(255).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  samples: z
    .array(
      z.object({
        metric: z.string().min(1),
        value: z.number(),
        timestamp: z.string().datetime(),
        anomalous: z.boolean(),
      }),
    )
    .optional(),
});

// Admin protection middleware for anomaly/suppression management endpoints
function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const role = (req as any).user?.role ?? req.header('x-user-role');
  if (role !== 'admin') {
    return res.status(403).json({
      success: false,
      error: 'Admin privileges required',
    });
  }
  next();
}

// Error handler middleware
function asyncHandler(fn: Function) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// ============================================================================
// ALERT ENDPOINTS
// ============================================================================

/**
 * Trigger a new alert
 * POST /api/alerts/trigger
 */
router.post(
  '/trigger',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const validatedData = alertTriggerSchema.parse(req.body);

      const alertService = getAlertService();
      const alert = await alertService.triggerAlert(validatedData as AlertTriggerRequest);

      res.status(201).json({
        success: true,
        alert,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

/**
 * List observability-driven alerts (synthetic / slo / cost)
 * GET /api/alerts/observability
 */
router.get(
  '/observability',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const query = observabilityQuerySchema.parse(req.query);
      const sources: readonly string[] = query.source
        ? [query.source]
        : OBSERVABILITY_SOURCES;

      const alertService = getAlertService();
      const activeAlerts = await alertService.getActiveAlerts();

      const alerts = activeAlerts.filter((alert) => {
        const source = (alert as { source?: string }).source;
        if (!source || !sources.includes(source)) {
          return false;
        }
        if (query.severity && alert.severity !== query.severity) {
          return false;
        }
        return true;
      });

      res.json({
        success: true,
        alerts,
        count: alerts.length,
        sources,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

/**
 * Trigger a test observability alert through the alert service
 * POST /api/alerts/observability/test
 */
router.post(
  '/observability/test',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const validatedData = observabilityTestSchema.parse(req.body || {});
      const sources: readonly ObservabilitySource[] = validatedData.source
        ? [validatedData.source]
        : OBSERVABILITY_SOURCES;

      const alertService = getAlertService();
      const triggeredBy = validatedData.triggeredBy || 'observability-test';

      const results: Array<{ source: ObservabilitySource; alertId?: string; error?: string }> = [];

      for (const source of sources) {
        try {
          const alert = await alertService.triggerAlert({
            title: `[TEST] Observability alert (${source})`,
            description: `Synthetic test alert generated for observability source "${source}" by ${triggeredBy}`,
            severity: AlertSeverity.INFO,
            source,
            tags: {
              observability: 'true',
              test: 'true',
              source,
            },
            metadata: {
              test: true,
              source,
              triggeredBy,
              triggeredAt: new Date().toISOString(),
            },
          } as AlertTriggerRequest);

          results.push({ source, alertId: (alert as { id?: string }).id });
        } catch (error) {
          logger.error('Failed to trigger observability test alert', { source, error });
          results.push({
            source,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }

      const failed = results.filter((r) => r.error);

      res.status(failed.length === results.length ? 500 : 201).json({
        success: failed.length === 0,
        results,
        triggered: results.length - failed.length,
        failed: failed.length,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

/**
 * List active SLO violation alerts
 * GET /api/alerts/slo-violations
 */
router.get(
  '/slo-violations',
  asyncHandler(async (req: Request, res: Response) => {
    const alertService = getAlertService();
    const activeAlerts = await alertService.getActiveAlerts();

    const alerts = activeAlerts.filter(
      (alert) => (alert as { source?: string }).source === 'slo',
    );

    res.json({
      success: true,
      alerts,
      count: alerts.length,
    });
  }),
);

/**
 * List active cost anomaly alerts
 * GET /api/alerts/cost-anomalies
 */
router.get(
  '/cost-anomalies',
  asyncHandler(async (req: Request, res: Response) => {
    const alertService = getAlertService();
    const activeAlerts = await alertService.getActiveAlerts();

    const alerts = activeAlerts.filter(
      (alert) => (alert as { source?: string }).source === 'cost',
    );

    res.json({
      success: true,
      alerts,
      count: alerts.length,
    });
  }),
);

/**
 * Get alert by ID
 * GET /api/alerts/:id
 */
router.get(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const alertService = getAlertService();
    const alert = await alertService.getAlert(req.params.id);

    if (!alert) {
      return res.status(404).json({
        success: false,
        error: 'Alert not found',
      });
    }

    res.json({
      success: true,
      alert,
    });
  }),
);

/**
 * Get active alerts
 * GET /api/alerts
 */
router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const alertService = getAlertService();
    const alerts = await alertService.getActiveAlerts();

    res.json({
      success: true,
      alerts,
      count: alerts.length,
    });
  }),
);

/**
 * Acknowledge alert
 * PUT /api/alerts/:id/acknowledge
 */
router.put(
  '/:id/acknowledge',
  asyncHandler(async (req: Request, res: Response) => {
    const { acknowledgedBy } = req.body;

    if (!acknowledgedBy) {
      return res.status(400).json({
        success: false,
        error: 'acknowledgedBy is required',
      });
    }

    const alertService = getAlertService();
    const alert = await alertService.acknowledgeAlert(req.params.id, acknowledgedBy);

    res.json({
      success: true,
      alert,
    });
  }),
);

/**
 * Resolve alert
 * PUT /api/alerts/:id/resolve
 */
router.put(
  '/:id/resolve',
  asyncHandler(async (req: Request, res: Response) => {
    const { resolvedBy } = req.body;

    const alertService = getAlertService();
    const alert = await alertService.resolveAlert(req.params.id, resolvedBy);

    res.json({
      success: true,
      alert,
    });
  }),
);

// ============================================================================
// ON-CALL SCHEDULE ENDPOINTS
// ============================================================================

/**
 * Create on-call schedule
 * POST /api/schedules
 */
router.post(
  '/schedules',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const validatedData = createScheduleSchema.parse(req.body);

      const onCallService = getOnCallService();
      const schedule = await onCallService.createSchedule(
        validatedData.name,
        validatedData.type,
        validatedData.timezone,
      );

      res.status(201).json({
        success: true,
        schedule,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

/**
 * List on-call schedules
 * GET /api/schedules
 */
router.get(
  '/schedules',
  asyncHandler(async (req: Request, res: Response) => {
    const onCallService = getOnCallService();
    const schedules = await onCallService.listSchedules();

    res.json({
      success: true,
      schedules,
      count: schedules.length,
    });
  }),
);

/**
 * Get specific schedule
 * GET /api/schedules/:id
 */
router.get(
  '/schedules/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const onCallService = getOnCallService();
    const schedule = await onCallService.getSchedule(req.params.id);

    if (!schedule) {
      return res.status(404).json({
        success: false,
        error: 'Schedule not found',
      });
    }

    res.json({
      success: true,
      schedule,
    });
  }),
);

/**
 * Add layer to schedule
 * POST /api/schedules/:id/layers
 */
router.post(
  '/schedules/:id/layers',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const validatedData = addLayerSchema.parse(req.body);

      const onCallService = getOnCallService();
      const layer = await onCallService.addLayer(
        req.params.id,
        validatedData.name,
        new Date(req.body.startDate || Date.now()),
        validatedData.rotationTurnLength,
        validatedData.members.map((m, i) => ({
          id: `${req.params.id}-member-${i}`,
          ...m,
          position: i,
          active: true,
        })),
      );

      res.status(201).json({
        success: true,
        layer,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

/**
 * Get current on-call person
 * GET /api/schedules/:id/oncall
 */
router.get(
  '/schedules/:id/oncall',
  asyncHandler(async (req: Request, res: Response) => {
    const onCallService = getOnCallService();
    const member = await onCallService.getCurrentOnCall(req.params.id);

    res.json({
      success: true,
      onCallMember: member,
    });
  }),
);

/**
 * Get schedule for date range
 * GET /api/schedules/:id/range
 */
router.get(
  '/schedules/:id/range',
  asyncHandler(async (req: Request, res: Response) => {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        error: 'startDate and endDate query parameters are required',
      });
    }

    const onCallService = getOnCallService();
    const assignments = await onCallService.getScheduleForRange(
      req.params.id,
      new Date(startDate as string),
      new Date(endDate as string),
    );

    res.json({
      success: true,
      assignments,
    });
  }),
);

// ============================================================================
// ESCALATION POLICY ENDPOINTS
// ============================================================================

/**
 * Create escalation policy
 * POST /api/escalation-policies
 */
router.post(
  '/escalation-policies',
  asyncHandler(async (req: Request, res: Response) => {
    const { name, levels } = req.body;

    if (!name || !levels || !Array.isArray(levels)) {
      return res.status(400).json({
        success: false,
        error: 'name and levels array are required',
      });
    }

    const onCallService = getOnCallService();
    const policy = await onCallService.createEscalationPolicy(name, levels);

    res.status(201).json({
      success: true,
      policy,
    });
  }),
);

/**
 * Get escalation policy
 * GET /api/escalation-policies/:id
 */
router.get(
  '/escalation-policies/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const onCallService = getOnCallService();
    const policy = await onCallService.getEscalationPolicy(req.params.id);

    if (!policy) {
      return res.status(404).json({
        success: false,
        error: 'Escalation policy not found',
      });
    }

    res.json({
      success: true,
      policy,
    });
  }),
);

/**
 * Test escalation policy
 * POST /api/escalation-policies/:id/test
 */
router.post(
  '/escalation-policies/:id/test',
  asyncHandler(async (req: Request, res: Response) => {
    const onCallService = getOnCallService();
    const result = await onCallService.testEscalationPolicy(req.params.id);

    res.json({
      success: true,
      ...result,
    });
  }),
);

// ============================================================================
// PAGERDUTY INTEGRATION ENDPOINTS
// ============================================================================

/**
 * Get PagerDuty health status
 * GET /api/integrations/pagerduty/health
 */
router.get(
  '/integrations/pagerduty/health',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const pagerDuty = getPagerDutyService();
      const isHealthy = await pagerDuty.healthCheck();

      res.json({
        success: true,
        status: isHealthy ? 'healthy' : 'unhealthy',
        pagerdutyHealthy: isHealthy,
      });
    } catch (error) {
      res.json({
        success: false,
        status: 'error',
        pagerdutyHealthy: false,
        error: 'Failed to check PagerDuty health',
      });
    }
  }),
);

/**
 * List PagerDuty incidents
 * GET /api/integrations/pagerduty/incidents
 */
router.get(
  '/integrations/pagerduty/incidents',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const { statuses, limit = '25', offset = '0' } = req.query;

      const pagerDuty = getPagerDutyService();
      const result = await pagerDuty.listIncidents({
        statuses: statuses ? (statuses as string).split(',') : undefined,
        limit: parseInt(limit as string),
        offset: parseInt(offset as string),
      });

      res.json({
        success: true,
        incidents: result.incidents,
        pagination: {
          limit: result.limit,
          offset: result.offset,
          total: result.total,
        },
      });
    } catch (error) {
      logger.error('Failed to list PagerDuty incidents', { error });
      res.status(500).json({
        success: false,
        error: 'Failed to list incidents',
      });
    }
  }),
);

/**
 * Get PagerDuty incident
 * GET /api/integrations/pagerduty/incidents/:incidentId
 */
router.get(
  '/integrations/pagerduty/incidents/:incidentId',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const pagerDuty = getPagerDutyService();
      const incident = await pagerDuty.getIncident(req.params.incidentId);

      res.json({
        success: true,
        incident,
      });
    } catch (error) {
      logger.error('Failed to get incident', { error });
      res.status(500).json({
        success: false,
        error: 'Failed to get incident',
      });
    }
  }),
);

// ============================================================================
// ANOMALY DETECTION ENDPOINTS (admin)
// ============================================================================

/**
 * List detected anomalies
 * GET /api/anomalies
 */
router.get(
  '/anomalies',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { metric, since, limit = '50' } = req.query;

    const anomalyService = getAnomalyDetectionService();
    const anomalies = await anomalyService.listAnomalies({
      metric: metric as string | undefined,
      since: since ? new Date(since as string) : undefined,
      limit: parseInt(limit as string, 10),
    });

    res.json({
      success: true,
      anomalies,
      count: anomalies.length,
    });
  }),
);

/**
 * Score a metric sample for anomaly
 * POST /api/anomalies/score
 */
router.post(
  '/anomalies/score',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const validatedData = anomalyScoreSchema.parse(req.body);

      const anomalyService = getAnomalyDetectionService();
      const result = await anomalyService.scoreSample({
        metric: validatedData.metric,
        value: validatedData.value,
        timestamp: validatedData.timestamp ? new Date(validatedData.timestamp) : new Date(),
        labels: validatedData.labels,
      });

      res.json({
        success: true,
        result,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

/**
 * Get current baselines per metric
 * GET /api/anomalies/baselines
 */
router.get(
  '/anomalies/baselines',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { metric } = req.query;

    const anomalyService = getAnomalyDetectionService();
    const baselines = await anomalyService.getBaselines(metric as string | undefined);

    res.json({
      success: true,
      baselines,
      count: baselines.length,
    });
  }),
);

/**
 * Backtest detection accuracy against labeled history
 * POST /api/anomalies/backtest
 */
router.post(
  '/anomalies/backtest',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const validatedData = backtestSchema.parse(req.body ?? {});

      const anomalyService = getAnomalyDetectionService();
      const report = await anomalyService.backtest({
        metric: validatedData.metric,
        from: validatedData.from ? new Date(validatedData.from) : undefined,
        to: validatedData.to ? new Date(validatedData.to) : undefined,
        samples: validatedData.samples?.map((s) => ({
          metric: s.metric,
          value: s.value,
          timestamp: new Date(s.timestamp),
          anomalous: s.anomalous,
        })),
      });

      res.json({
        success: true,
        report,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

// ============================================================================
// ALERT SUPPRESSION ENDPOINTS (admin)
// ============================================================================

/**
 * Create suppression rule
 * POST /api/suppressions
 */
router.post(
  '/suppressions',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const validatedData = suppressionRuleSchema.parse(req.body);

      const suppressionService = getAlertSuppressionService();
      const rule = await suppressionService.createRule({
        name: validatedData.name,
        description: validatedData.description,
        metricSignatures: validatedData.metricSignatures,
        pattern: validatedData.pattern,
        startsAt: validatedData.startsAt ? new Date(validatedData.startsAt) : undefined,
        endsAt: validatedData.endsAt ? new Date(validatedData.endsAt) : undefined,
        maintenance: validatedData.maintenance ?? false,
        enabled: validatedData.enabled ?? true,
      });

      res.status(201).json({
        success: true,
        rule,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
      } else {
        throw error;
      }
    }
  }),
);

/**
 * List suppression rules
 * GET /api/suppressions
 */
router.get(
  '/suppressions',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const suppressionService = getAlertSuppressionService();
    const rules = await suppressionService.listRules();

    res.json({
      success: true,
      rules,
      count: rules.length,
    });
  }),
);

/**
 * Delete suppression rule
 * DELETE /api/suppressions/:id
 */
router.delete(
  '/suppressions/:id',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const suppressionService = getAlertSuppressionService();
    const deleted = await suppressionService.deleteRule(req.params.id);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        error: 'Suppression rule not found',
      });
    }

    res.json({
      success: true,
      deleted: true,
    });
  }),
);

export default router;
