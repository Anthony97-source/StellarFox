import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { analyticsService } from '../services/analytics.service';
import { rumService } from '../services/rum.service';
import { syntheticMonitoringService } from '../services/synthetic-monitoring.service';
import { sloService } from '../services/slo.service';
import { costMonitoringService } from '../services/cost-monitoring.service';
import { requireAuth } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { logAnalysisService } from '../services/log-analysis.service';
import pino from 'pino';

const logger = pino();
const router = Router();

/**
 * Admin/management guard: requires an authenticated user with an admin role.
 */
const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  const user = (req as any).user;
  const role = user?.role ?? (req as any).userRole;
  if (!user && !role) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (role !== 'admin' && role !== 'owner') {
    return res.status(403).json({ error: 'Admin role required' });
  }
  return next();
};

/**
 * Simple in-memory rate limiter for the public RUM ingestion endpoint.
 */
const RUM_RATE_LIMIT_WINDOW_MS = 60_000;
const RUM_RATE_LIMIT_MAX_REQUESTS = 120;
const rumRateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

const rumRateLimiter = (req: Request, res: Response, next: NextFunction) => {
  const key =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    req.ip ||
    'unknown';
  const now = Date.now();
  const bucket = rumRateLimitBuckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    rumRateLimitBuckets.set(key, {
      count: 1,
      resetAt: now + RUM_RATE_LIMIT_WINDOW_MS,
    });
    return next();
  }

  if (bucket.count >= RUM_RATE_LIMIT_MAX_REQUESTS) {
    res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000));
    return res.status(429).json({ error: 'Too many requests' });
  }

  bucket.count += 1;
  return next();
};

// Request validation schemas
const createSessionSchema = z.object({
  browser: z.string().optional(),
  os: z.string().optional(),
  ipAddress: z.string().optional(),
  deviceInfo: z.record(z.unknown()).optional(),
});

const trackEventSchema = z.object({
  sessionId: z.string().uuid(),
  eventType: z.string(),
  eventName: z.string(),
  pageUrl: z.string().optional(),
  referrerUrl: z.string().optional(),
  eventData: z.record(z.unknown()).optional(),
  durationMs: z.number().optional(),
});

const trackHeatmapSchema = z.object({
  sessionId: z.string().uuid(),
  pageUrl: z.string(),
  interactionType: z.enum(['click', 'scroll', 'hover', 'move']),
  x: z.number(),
  y: z.number(),
  elementId: z.string().optional(),
  elementClass: z.string().optional(),
  elementText: z.string().optional(),
  viewportWidth: z.number().optional(),
  viewportHeight: z.number().optional(),
});

const trackCustomEventSchema = z.object({
  eventCategory: z.string(),
  eventLabel: z.string(),
  eventValue: z.number().optional(),
  eventMetadata: z.record(z.unknown()).optional(),
  pageUrl: z.string().optional(),
  sessionId: z.string().uuid().optional(),
});

const businessMetricsQuerySchema = z.object({
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  granularity: z.enum(['hour', 'day', 'week']).optional(),
  conversionEvent: z.string().optional(),
});

const logInsightsQuerySchema = z.object({
  since: z.string().datetime().optional(),
  severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  category: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

// RUM ingestion schema
const rumEventSchema = z.object({
  type: z.enum([
    'page_load',
    'api_request',
    'js_error',
    'resource',
    'web_vital',
  ]),
  timestamp: z.union([z.string(), z.number()]).optional(),
  pageUrl: z.string().optional(),
  sessionId: z.string().optional(),
  userId: z.string().optional(),
  country: z.string().optional(),
  region: z.string().optional(),
  deviceType: z.string().optional(),
  browser: z.string().optional(),
  os: z.string().optional(),
  connectionType: z.string().optional(),
  metric: z.string().optional(),
  value: z.number().optional(),
  durationMs: z.number().optional(),
  statusCode: z.number().optional(),
  endpoint: z.string().optional(),
  message: z.string().optional(),
  stack: z.string().optional(),
  resourceUrl: z.string().optional(),
  resourceType: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const rumBatchSchema = z.object({
  events: z.array(rumEventSchema).min(1).max(500),
  sentAt: z.union([z.string(), z.number()]).optional(),
});

// Synthetic monitoring schemas
const syntheticCheckSchema = z.object({
  name: z.string().min(1),
  type: z.enum([
    'api_health',
    'user_flow',
    'websocket',
    'database',
    'third_party',
  ]),
  target: z.string().min(1),
  method: z.string().optional(),
  expectedStatus: z.number().optional(),
  intervalSeconds: z.number().int().positive().optional(),
  timeoutMs: z.number().int().positive().optional(),
  locations: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
  config: z.record(z.unknown()).optional(),
});

const syntheticCheckUpdateSchema = syntheticCheckSchema.partial();

// SLO schemas
const createSloSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  service: z.string().min(1),
  metric: z.enum(['availability', 'latency', 'error_rate']),
  target: z.number().min(0).max(100),
  threshold: z.number().optional(),
  windowDays: z.number().int().positive().optional(),
  enabled: z.boolean().optional(),
});

/**
 * POST /api/analytics/session/start
 * Create a new analytics session
 */
router.post(
  '/session/start',
  requireAuth,
  validateRequest('body', createSessionSchema),
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).userId;
      const { browser, os, ipAddress, deviceInfo } = req.body;

      const result = await analyticsService.createSession({
        userId,
        browser,
        os,
        ipAddress,
        deviceInfo,
      });

      res.json(result);
    } catch (error) {
      logger.error(error, 'Error creating analytics session');
      res.status(500).json({ error: 'Failed to create session' });
    }
  },
);

/**
 * POST /api/analytics/session/end
 * End an analytics session
 */
router.post('/session/end', requireAuth, async (req: Request, res: Response) => {
  try {
    const { sessionId } = req.body;

    if (!sessionId) {
      return res.status(400).json({ error: 'sessionId is required' });
    }

    const result = await analyticsService.endSession(sessionId);
    res.json(result);
  } catch (error) {
    logger.error(error, 'Error ending analytics session');
    res.status(500).json({ error: 'Failed to end session' });
  }
});

/**
 * POST /api/analytics/event
 * Track a user event
 */
router.post(
  '/event',
  requireAuth,
  validateRequest('body', trackEventSchema),
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).userId;
      const { sessionId, eventType, eventName, pageUrl, referrerUrl, eventData, durationMs } = req.body;

      const result = await analyticsService.trackEvent({
        userId,
        sessionId,
        eventType,
        eventName,
        pageUrl,
        referrerUrl,
        eventData,
        durationMs,
      });

      res.json({ success: true });
    } catch (error) {
      logger.error(error, 'Error tracking event');
      res.status(500).json({ error: 'Failed to track event' });
    }
  },
);

/**
 * POST /api/analytics/heatmap
 * Track heatmap interaction
 */
router.post(
  '/heatmap',
  requireAuth,
  validateRequest('body', trackHeatmapSchema),
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).userId;
      const {
        sessionId,
        pageUrl,
        interactionType,
        x,
        y,
        elementId,
        elementClass,
        elementText,
        viewportWidth,
        viewportHeight,
      } = req.body;

      await analyticsService.trackHeatmapInteraction({
        userId,
        sessionId,
        pageUrl,
        interactionType,
        x,
        y,
        elementId,
        elementClass,
        elementText,
        viewportWidth,
        viewportHeight,
      });

      res.json({ success: true });
    } catch (error) {
      logger.error(error, 'Error tracking heatmap');
      res.status(500).json({ error: 'Failed to track heatmap' });
    }
  },
);

/**
 * POST /api/analytics/custom-event
 * Track custom event
 */
router.post(
  '/custom-event',
  validateRequest('body', trackCustomEventSchema),
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any)?.userId;
      const {
        eventCategory,
        eventLabel,
        eventValue,
        eventMetadata,
        pageUrl,
        sessionId,
      } = req.body;

      await analyticsService.trackCustomEvent({
        userId,
        eventCategory,
        eventLabel,
        eventValue,
        eventMetadata,
        pageUrl,
        sessionId,
      });

      res.json({ success: true });
    } catch (error) {
      logger.error(error, 'Error tracking custom event');
      res.status(500).json({ error: 'Failed to track custom event' });
    }
  },
);

/**
 * GET /api/analytics/page/:pageUrl
 * Get page analytics
 */
router.get('/page/:pageUrl', async (req: Request, res: Response) => {
  try {
    const { pageUrl } = req.params;
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate) {
      return res.status(400).json({
        error: 'startDate and endDate query parameters are required',
      });
    }

    const analytics = await analyticsService.getPageAnalytics(
      pageUrl,
      new Date(startDate as string),
      new Date(endDate as string),
    );

    res.json(analytics);
  } catch (error) {
    logger.error(error, 'Error fetching page analytics');
    res.status(500).json({ error: 'Failed to fetch page analytics' });
  }
});

/**
 * GET /api/analytics/session/:sessionId/events
 * Get events for a session
 */
router.get(
  '/session/:sessionId/events',
  async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;

      const events = await analyticsService.getSessionEvents(sessionId);
      res.json(events);
    } catch (error) {
      logger.error(error, 'Error fetching session events');
      res.status(500).json({ error: 'Failed to fetch session events' });
    }
  },
);

/**
 * GET /api/analytics/heatmap/:pageUrl
 * Get heatmap data for a page
 */
router.get('/heatmap/:pageUrl', async (req: Request, res: Response) => {
  try {
    const { pageUrl } = req.params;
    const { interactionType, startDate, endDate } = req.query;

    const heatmapData = await analyticsService.getHeatmapData(
      pageUrl,
      interactionType as string,
      startDate ? new Date(startDate as string) : undefined,
      endDate ? new Date(endDate as string) : undefined,
    );

    res.json(heatmapData);
  } catch (error) {
    logger.error(error, 'Error fetching heatmap data');
    res.status(500).json({ error: 'Failed to fetch heatmap data' });
  }
});

/**
 * POST /api/analytics/heatmap/aggregate
 * Generate heatmap aggregate for a page
 */
router.post('/heatmap/aggregate', async (req: Request, res: Response) => {
  try {
    const { pageUrl, date, interactionType, gridSize } = req.body;

    if (!pageUrl || !date || !interactionType) {
      return res.status(400).json({
        error: 'pageUrl, date, and interactionType are required',
      });
    }

    const result = await analyticsService.generateHeatmapAggregate(
      pageUrl,
      new Date(date),
      interactionType,
      gridSize || 50,
    );

    if (!result) {
      return res.json({ error: 'No heatmap data found' });
    }

    res.json(result);
  } catch (error) {
    logger.error(error, 'Error generating heatmap aggregate');
    res.status(500).json({ error: 'Failed to generate heatmap aggregate' });
  }
});

/**
 * GET /api/analytics/heatmap/aggregate/:pageUrl
 * Get heatmap aggregate for a page
 */
router.get(
  '/heatmap/aggregate/:pageUrl',
  async (req: Request, res: Response) => {
    try {
      const { pageUrl } = req.params;
      const { date, interactionType } = req.query;

      if (!date || !interactionType) {
        return res.status(400).json({
          error: 'date and interactionType query parameters are required',
        });
      }

      const aggregate = await analyticsService.getHeatmapAggregate(
        pageUrl,
        new Date(date as string),
        interactionType as string,
      );

      if (!aggregate) {
        return res.json({ error: 'No heatmap aggregate found' });
      }

      res.json(aggregate);
    } catch (error) {
      logger.error(error, 'Error fetching heatmap aggregate');
      res.status(500).json({ error: 'Failed to fetch heatmap aggregate' });
    }
  },
);

/**
 * GET /api/analytics/trending
 * Get trending pages
 */
router.get('/trending', async (req: Request, res: Response) => {
  try {
    const { limit, daysBack } = req.query;

    const pages = await analyticsService.getTrendingPages(
      parseInt(limit as string) || 10,
      parseInt(daysBack as string) || 7,
    );

    res.json(pages);
  } catch (error) {
    logger.error(error, 'Error fetching trending pages');
    res.status(500).json({ error: 'Failed to fetch trending pages' });
  }
});

/**
 * GET /api/analytics/custom-events
 * Get custom events by category
 */
router.get('/custom-events', async (req: Request, res: Response) => {
  try {
    const { eventCategory, startDate, endDate, limit } = req.query;

    if (!eventCategory || !startDate || !endDate) {
      return res.status(400).json({
        error: 'eventCategory, startDate, and endDate query parameters are required',
      });
    }

    const events = await analyticsService.getCustomEventsByCategory(
      eventCategory as string,
      new Date(startDate as string),
      new Date(endDate as string),
      parseInt(limit as string) || 100,
    );

    res.json(events);
  } catch (error) {
    logger.error(error, 'Error fetching custom events');
    res.status(500).json({ error: 'Failed to fetch custom events' });
  }
});

/**
 * GET /api/analytics/dashboard/business-metrics
 * Aggregated business metrics for the business dashboard:
 * active users, sessions, event volume and conversion trends.
 */
router.get(
  '/dashboard/business-metrics',
  requireAuth,
  validateRequest('query', businessMetricsQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const { startDate, endDate, granularity, conversionEvent } = req.query as z.infer<
        typeof businessMetricsQuerySchema
      >;

      const end = endDate ? new Date(endDate) : new Date();
      const start = startDate
        ? new Date(startDate)
        : new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);

      const metrics = await analyticsService.getBusinessMetrics({
        startDate: start,
        endDate: end,
        granularity: granularity || 'day',
        conversionEvent,
      });

      res.json({
        ...metrics,
        generatedAt: new Date().toISOString(),
        window: { startDate: start.toISOString(), endDate: end.toISOString() },
      });
    } catch (error) {
      logger.error(error, 'Error fetching business metrics');
      res.status(500).json({ error: 'Failed to fetch business metrics' });
    }
  },
);

/**
 * GET /api/analytics/log-insights
 * Latest insights generated by the log analysis pipeline, including
 * detected error patterns, root-cause suggestions and recommendations.
 */
router.get(
  '/log-insights',
  requireAuth,
  validateRequest('query', logInsightsQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const { since, severity, category, limit } = req.query as z.infer<
        typeof logInsightsQuerySchema
      >;

      const insights = await logAnalysisService.getLatestInsights({
        since: since ? new Date(since) : undefined,
        severity,
        category,
        limit: limit || 50,
      });

      res.json({
        insights: insights.insights,
        rootCauses: insights.rootCauses,
        recommendations: insights.recommendations,
        generatedAt: insights.generatedAt,
      });
    } catch (error) {
      logger.error(error, 'Error fetching log insights');
      res.status(500).json({ error: 'Failed to fetch log insights' });
    }
  },
);

/**
 * POST /api/analytics/rum/events
 * Ingest a batch of Real User Monitoring events (public, rate-limited)
 */
router.post(
  '/rum/events',
  rumRateLimiter,
  validateRequest('body', rumBatchSchema),
  async (req: Request, res: Response) => {
    try {
      const { events, sentAt } = req.body;

      await rumService.ingestBatch({
        events,
        sentAt: sentAt ? new Date(sentAt) : new Date(),
      });

      res.status(202).json({ accepted: events.length });
    } catch (error) {
      logger.error(error, 'Error ingesting RUM events');
      res.status(500).json({ error: 'Failed to ingest RUM events' });
    }
  },
);

/**
 * GET /api/analytics/rum/vitals
 * Get Core Web Vitals (LCP, FID, CLS) with segmentation
 */
router.get(
  '/rum/vitals',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { country, region, device, startDate, endDate } = req.query;

      const vitals = await rumService.getWebVitals({
        country: country as string | undefined,
        region: region as string | undefined,
        device: device as string | undefined,
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
      });

      res.json(vitals);
    } catch (error) {
      logger.error(error, 'Error fetching RUM vitals');
      res.status(500).json({ error: 'Failed to fetch RUM vitals' });
    }
  },
);

/**
 * GET /api/analytics/rum/errors
 * Get JavaScript error analytics
 */
router.get(
  '/rum/errors',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { country, region, device, startDate, endDate, limit } = req.query;

      const errors = await rumService.getErrors({
        country: country as string | undefined,
        region: region as string | undefined,
        device: device as string | undefined,
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
        limit: limit ? parseInt(limit as string, 10) : undefined,
      });

      res.json(errors);
    } catch (error) {
      logger.error(error, 'Error fetching RUM errors');
      res.status(500).json({ error: 'Failed to fetch RUM errors' });
    }
  },
);

/**
 * GET /api/analytics/rum/api-latency
 * Get client-observed API request latency
 */
router.get(
  '/rum/api-latency',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { country, region, device, startDate, endDate } = req.query;

      const latency = await rumService.getApiLatency({
        country: country as string | undefined,
        region: region as string | undefined,
        device: device as string | undefined,
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
      });

      res.json(latency);
    } catch (error) {
      logger.error(error, 'Error fetching RUM API latency');
      res.status(500).json({ error: 'Failed to fetch RUM API latency' });
    }
  },
);

/**
 * GET /api/analytics/rum/segments
 * Get RUM segmentation by geography and device
 */
router.get(
  '/rum/segments',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { country, region, device, startDate, endDate } = req.query;

      const segments = await rumService.getSegments({
        country: country as string | undefined,
        region: region as string | undefined,
        device: device as string | undefined,
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
      });

      res.json(segments);
    } catch (error) {
      logger.error(error, 'Error fetching RUM segments');
      res.status(500).json({ error: 'Failed to fetch RUM segments' });
    }
  },
);

/**
 * GET /api/analytics/synthetic/checks
 * List synthetic monitoring checks
 */
router.get(
  '/synthetic/checks',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { type, enabled } = req.query;

      const checks = await syntheticMonitoringService.listChecks({
        type: type as string | undefined,
        enabled:
          enabled === undefined ? undefined : enabled === 'true',
      });

      res.json(checks);
    } catch (error) {
      logger.error(error, 'Error listing synthetic checks');
      res.status(500).json({ error: 'Failed to list synthetic checks' });
    }
  },
);

/**
 * POST /api/analytics/synthetic/checks
 * Create a synthetic monitoring check
 */
router.post(
  '/synthetic/checks',
  requireAuth,
  requireAdmin,
  validateRequest('body', syntheticCheckSchema),
  async (req: Request, res: Response) => {
    try {
      const check = await syntheticMonitoringService.createCheck(req.body);
      res.status(201).json(check);
    } catch (error) {
      logger.error(error, 'Error creating synthetic check');
      res.status(500).json({ error: 'Failed to create synthetic check' });
    }
  },
);

/**
 * PUT /api/analytics/synthetic/checks/:id
 * Update a synthetic monitoring check
 */
router.put(
  '/synthetic/checks/:id',
  requireAuth,
  requireAdmin,
  validateRequest('body', syntheticCheckUpdateSchema),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const check = await syntheticMonitoringService.updateCheck(id, req.body);

      if (!check) {
        return res.status(404).json({ error: 'Synthetic check not found' });
      }

      res.json(check);
    } catch (error) {
      logger.error(error, 'Error updating synthetic check');
      res.status(500).json({ error: 'Failed to update synthetic check' });
    }
  },
);

/**
 * DELETE /api/analytics/synthetic/checks/:id
 * Delete a synthetic monitoring check
 */
router.delete(
  '/synthetic/checks/:id',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const deleted = await syntheticMonitoringService.deleteCheck(id);

      if (!deleted) {
        return res.status(404).json({ error: 'Synthetic check not found' });
      }

      res.json({ success: true });
    } catch (error) {
      logger.error(error, 'Error deleting synthetic check');
      res.status(500).json({ error: 'Failed to delete synthetic check' });
    }
  },
);

/**
 * GET /api/analytics/synthetic/checks/:id/results
 * Get results for a synthetic check
 */
router.get(
  '/synthetic/checks/:id/results',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { location, startDate, endDate, limit } = req.query;

      const results = await syntheticMonitoringService.getCheckResults(id, {
        location: location as string | undefined,
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
        limit: limit ? parseInt(limit as string, 10) : undefined,
      });

      res.json(results);
    } catch (error) {
      logger.error(error, 'Error fetching synthetic check results');
      res.status(500).json({ error: 'Failed to fetch synthetic check results' });
    }
  },
);

/**
 * GET /api/analytics/synthetic/uptime
 * Get uptime tracking summary
 */
router.get(
  '/synthetic/uptime',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { checkId, location, startDate, endDate } = req.query;

      const uptime = await syntheticMonitoringService.getUptime({
        checkId: checkId as string | undefined,
        location: location as string | undefined,
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
      });

      res.json(uptime);
    } catch (error) {
      logger.error(error, 'Error fetching uptime');
      res.status(500).json({ error: 'Failed to fetch uptime' });
    }
  },
);

/**
 * GET /api/analytics/slo
 * List SLO definitions
 */
router.get(
  '/slo',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { service, metric } = req.query;

      const slos = await sloService.listSlos({
        service: service as string | undefined,
        metric: metric as string | undefined,
      });

      res.json(slos);
    } catch (error) {
      logger.error(error, 'Error listing SLOs');
      res.status(500).json({ error: 'Failed to list SLOs' });
    }
  },
);

/**
 * POST /api/analytics/slo
 * Create an SLO definition
 */
router.post(
  '/slo',
  requireAuth,
  requireAdmin,
  validateRequest('body', createSloSchema),
  async (req: Request, res: Response) => {
    try {
      const slo = await sloService.createSlo(req.body);
      res.status(201).json(slo);
    } catch (error) {
      logger.error(error, 'Error creating SLO');
      res.status(500).json({ error: 'Failed to create SLO' });
    }
  },
);

/**
 * GET /api/analytics/slo/reports
 * Get monthly SLO compliance reports
 */
router.get(
  '/slo/reports',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { month, year, service } = req.query;

      const reports = await sloService.getReports({
        month: month ? parseInt(month as string, 10) : undefined,
        year: year ? parseInt(year as string, 10) : undefined,
        service: service as string | undefined,
      });

      res.json(reports);
    } catch (error) {
      logger.error(error, 'Error fetching SLO reports');
      res.status(500).json({ error: 'Failed to fetch SLO reports' });
    }
  },
);

/**
 * GET /api/analytics/slo/:id/measurements
 * Get SLO measurements
 */
router.get(
  '/slo/:id/measurements',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { startDate, endDate } = req.query;

      const measurements = await sloService.getMeasurements(id, {
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
      });

      res.json(measurements);
    } catch (error) {
      logger.error(error, 'Error fetching SLO measurements');
      res.status(500).json({ error: 'Failed to fetch SLO measurements' });
    }
  },
);

/**
 * GET /api/analytics/slo/:id/error-budget
 * Get SLO error budget and burn rate
 */
router.get(
  '/slo/:id/error-budget',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { windowDays } = req.query;

      const budget = await sloService.getErrorBudget(id, {
        windowDays: windowDays ? parseInt(windowDays as string, 10) : undefined,
      });

      res.json(budget);
    } catch (error) {
      logger.error(error, 'Error fetching SLO error budget');
      res.status(500).json({ error: 'Failed to fetch SLO error budget' });
    }
  },
);

/**
 * GET /api/analytics/cost/summary
 * Get cloud cost summary
 */
router.get(
  '/cost/summary',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { startDate, endDate } = req.query;

      const summary = await costMonitoringService.getSummary({
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
      });

      res.json(summary);
    } catch (error) {
      logger.error(error, 'Error fetching cost summary');
      res.status(500).json({ error: 'Failed to fetch cost summary' });
    }
  },
);

/**
 * GET /api/analytics/cost/by-service
 * Get cost breakdown by service
 */
router.get(
  '/cost/by-service',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { startDate, endDate } = req.query;

      const breakdown = await costMonitoringService.getByService({
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
      });

      res.json(breakdown);
    } catch (error) {
      logger.error(error, 'Error fetching cost by service');
      res.status(500).json({ error: 'Failed to fetch cost by service' });
    }
  },
);

/**
 * GET /api/analytics/cost/by-customer
 * Get cost breakdown per customer
 */
router.get(
  '/cost/by-customer',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { startDate, endDate, limit } = req.query;

      const breakdown = await costMonitoringService.getByCustomer({
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
        limit: limit ? parseInt(limit as string, 10) : undefined,
      });

      res.json(breakdown);
    } catch (error) {
      logger.error(error, 'Error fetching cost by customer');
      res.status(500).json({ error: 'Failed to fetch cost by customer' });
    }
  },
);

/**
 * GET /api/analytics/cost/forecast
 * Get cost forecast
 */
router.get(
  '/cost/forecast',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { horizonDays } = req.query;

      const forecast = await costMonitoringService.getForecast({
        horizonDays: horizonDays ? parseInt(horizonDays as string, 10) : undefined,
      });

      res.json(forecast);
    } catch (error) {
      logger.error(error, 'Error fetching cost forecast');
      res.status(500).json({ error: 'Failed to fetch cost forecast' });
    }
  },
);

/**
 * GET /api/analytics/cost/anomalies
 * Get detected cost anomalies
 */
router.get(
  '/cost/anomalies',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { startDate, endDate, severity } = req.query;

      const anomalies = await costMonitoringService.getAnomalies({
        startDate: startDate ? new Date(startDate as string) : undefined,
        endDate: endDate ? new Date(endDate as string) : undefined,
        severity: severity as string | undefined,
      });

      res.json(anomalies);
    } catch (error) {
      logger.error(error, 'Error fetching cost anomalies');
      res.status(500).json({ error: 'Failed to fetch cost anomalies' });
    }
  },
);

/**
 * GET /api/analytics/cost/recommendations
 * Get cost optimization recommendations
 */
router.get(
  '/cost/recommendations',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const { category, minSavings } = req.query;

      const recommendations = await costMonitoringService.getRecommendations({
        category: category as string | undefined,
        minSavings: minSavings ? parseFloat(minSavings as string) : undefined,
      });

      res.json(recommendations);
    } catch (error) {
      logger.error(error, 'Error fetching cost recommendations');
      res.status(500).json({ error: 'Failed to fetch cost recommendations' });
    }
  },
);

export default router;
