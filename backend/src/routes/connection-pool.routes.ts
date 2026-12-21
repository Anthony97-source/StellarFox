/**
 * Connection Pool Monitoring REST API
 *
 * Provides operational endpoints for real-time pool visibility and control.
 * All routes are admin-only and should sit behind requireAdminJwt.
 *
 *   GET  /api/pool/health          — structured health summary
 *   GET  /api/pool/snapshot        — single latest snapshot
 *   GET  /api/pool/history         — time-series snapshot array (for charts)
 *   GET  /api/pool/lifecycle       — recent connection lifecycle events
 *   GET  /api/pool/thresholds      — current alert threshold config
 *   PUT  /api/pool/thresholds      — update thresholds at runtime
 *   POST /api/pool/heal            — manually trigger self-healing routine
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../utils/logger';
import { getConnectionPoolMonitor } from '../services/connectionPoolMonitor.service';
import { getPoolDiagnosticsService } from '../services/poolDiagnostics.service';

const router = Router();

/** Shared error helper */
function sendError(res: Response, status: number, message: string): void {
  res.status(status).json({ success: false, error: message });
}

function getMonitor() {
  return getConnectionPoolMonitor();
}

function getDiagnostics() {
  return getPoolDiagnosticsService();
}

// ── GET /api/pool/health ──────────────────────────────────���───────────────────

/**
 * @openapi
 * /api/pool/health:
 *   get:
 *     summary: Connection pool health summary
 *     tags: [Pool Monitoring]
 *     responses:
 *       200:
 *         description: Health summary with status, issues, and recommendations
 */
router.get('/health', (_req: Request, res: Response) => {
  try {
    const summary = getMonitor().healthSummary();
    const httpStatus = summary.status === 'critical' ? 503 : 200;
    res.status(httpStatus).json({ success: true, ...summary });
  } catch (err) {
    logger.error({ err }, 'Pool health endpoint error');
    sendError(res, 500, 'Failed to retrieve pool health');
  }
});

// ── GET /api/pool/snapshot ────────────────────────────────────────────────────

/**
 * @openapi
 * /api/pool/snapshot:
 *   get:
 *     summary: Current pool state snapshot
 *     tags: [Pool Monitoring]
 */
router.get('/snapshot', (_req: Request, res: Response) => {
  try {
    const snapshot = getMonitor().currentSnapshot();
    if (!snapshot) {
      return sendError(res, 503, 'No snapshot available yet — monitor may still be initialising');
    }
    res.json({ success: true, snapshot });
  } catch (err) {
    logger.error({ err }, 'Pool snapshot endpoint error');
    sendError(res, 500, 'Failed to retrieve pool snapshot');
  }
});

// ── GET /api/pool/history ─────────────────────────────────────────────────────

const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(60),
});

/**
 * @openapi
 * /api/pool/history:
 *   get:
 *     summary: Time-series pool snapshots for chart visualisation
 *     tags: [Pool Monitoring]
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 1000
 *           default: 60
 *         description: Maximum number of snapshots to return (most recent)
 */
router.get('/history', (req: Request, res: Response) => {
  try {
    const { limit } = historyQuerySchema.parse(req.query);
    const snapshots = getMonitor().snapshotHistory(limit);
    res.json({
      success: true,
      count: snapshots.length,
      snapshots,
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return sendError(res, 400, `Invalid query parameters: ${err.errors.map((e) => e.message).join(', ')}`);
    }
    logger.error({ err }, 'Pool history endpoint error');
    sendError(res, 500, 'Failed to retrieve pool history');
  }
});

// ── GET /api/pool/lifecycle ───────────────────────────────────────────────────

const lifecycleQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  event: z.enum(['acquired', 'released', 'destroyed', 'error']).optional(),
});

/**
 * @openapi
 * /api/pool/lifecycle:
 *   get:
 *     summary: Recent connection lifecycle events
 *     tags: [Pool Monitoring]
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 100
 *       - in: query
 *         name: event
 *         schema:
 *           type: string
 *           enum: [acquired, released, destroyed, error]
 *         description: Filter to a specific event type
 */
router.get('/lifecycle', (req: Request, res: Response) => {
  try {
    const { limit, event } = lifecycleQuerySchema.parse(req.query);
    let events = getMonitor().lifecycleHistory();
    if (event) {
      events = events.filter((e) => e.event === event);
    }
    const sliced = events.slice(0, limit);
    res.json({ success: true, count: sliced.length, events: sliced });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return sendError(res, 400, `Invalid query parameters: ${err.errors.map((e) => e.message).join(', ')}`);
    }
    logger.error({ err }, 'Pool lifecycle endpoint error');
    sendError(res, 500, 'Failed to retrieve lifecycle events');
  }
});

// ── GET /api/pool/thresholds ──────────────────────────────────────────────────

/**
 * @openapi
 * /api/pool/thresholds:
 *   get:
 *     summary: Current alert threshold configuration
 *     tags: [Pool Monitoring]
 */
router.get('/thresholds', (_req: Request, res: Response) => {
  try {
    const thresholds = getMonitor().getThresholds();
    res.json({ success: true, thresholds });
  } catch (err) {
    logger.error({ err }, 'Pool thresholds GET error');
    sendError(res, 500, 'Failed to retrieve thresholds');
  }
});

// ── PUT /api/pool/thresholds ──────────────────────────────────────────────────

const updateThresholdsSchema = z.object({
  utilizationWarnPct: z.number().min(1).max(100).optional(),
  utilizationCriticalPct: z.number().min(1).max(100).optional(),
  waitingWarnCount: z.number().int().min(1).optional(),
  waitingCriticalCount: z.number().int().min(1).optional(),
  errorRateWarnCount: z.number().int().min(1).optional(),
  errorRateCriticalCount: z.number().int().min(1).optional(),
  acquireWaitWarnMs: z.number().min(1).optional(),
  selfHealCullPct: z.number().min(1).max(100).optional(),
  selfHealCircuitBreakTicks: z.number().int().min(1).optional(),
  alertDebounceMs: z.number().min(0).optional(),
});

/**
 * @openapi
 * /api/pool/thresholds:
 *   put:
 *     summary: Update alert thresholds at runtime
 *     tags: [Pool Monitoring]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdateThresholdsRequest'
 */
router.put('/thresholds', (req: Request, res: Response) => {
  try {
    const overrides = updateThresholdsSchema.parse(req.body);
    if (Object.keys(overrides).length === 0) {
      return sendError(res, 400, 'No threshold fields provided');
    }
    getMonitor().updateThresholds(overrides);
    logger.info({ overrides }, 'Pool thresholds updated via API');
    res.json({ success: true, thresholds: getMonitor().getThresholds() });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return sendError(res, 400, `Validation error: ${err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join(', ')}`);
    }
    logger.error({ err }, 'Pool thresholds PUT error');
    sendError(res, 500, 'Failed to update thresholds');
  }
});

// ── GET /api/pool/diagnostics ─────────────────────────────────────────────────

const diagnosticsQuerySchema = z.object({
  leakThresholdMs: z.coerce.number().int().min(1000).max(24 * 60 * 60 * 1000).optional(),
  idleSampleSize: z.coerce.number().int().min(1).max(1000).default(100),
  queueSampleSize: z.coerce.number().int().min(1).max(1000).default(100),
});

/**
 * @openapi
 * /api/pool/diagnostics:
 *   get:
 *     summary: Aggregated pool diagnostics (leaks, idle stats, queue stats, exhaustion prediction)
 *     tags: [Pool Monitoring]
 *     parameters:
 *       - in: query
 *         name: leakThresholdMs
 *         schema:
 *           type: integer
 *           minimum: 1000
 *         description: Override the connection hold-time threshold used for leak detection
 *       - in: query
 *         name: idleSampleSize
 *         schema:
 *           type: integer
 *           default: 100
 *       - in: query
 *         name: queueSampleSize
 *         schema:
 *           type: integer
 *           default: 100
 *     responses:
 *       200:
 *         description: Diagnostics report
 *       503:
 *         description: Pool is in a critical state
 */
router.get('/diagnostics', (req: Request, res: Response) => {
  try {
    const { leakThresholdMs, idleSampleSize, queueSampleSize } = diagnosticsQuerySchema.parse(req.query);
    const diagnostics = getDiagnostics();
    const report = diagnostics.getDiagnostics({
      leakThresholdMs,
      idleSampleSize,
      queueSampleSize,
    });
    const summary = getMonitor().healthSummary();
    const httpStatus = summary.status === 'critical' || report.exhaustion?.severity === 'critical' ? 503 : 200;
    res.status(httpStatus).json({ success: true, ...report });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return sendError(res, 400, `Invalid query parameters: ${err.errors.map((e) => e.message).join(', ')}`);
    }
    logger.error({ err }, 'Pool diagnostics endpoint error');
    sendError(res, 500, 'Failed to retrieve pool diagnostics');
  }
});

// ── GET /api/pool/leaks ───────────────────────────────────────────────────────

const leaksQuerySchema = z.object({
  thresholdMs: z.coerce.number().int().min(1000).max(24 * 60 * 60 * 1000).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  includeStackTraces: z.coerce.boolean().default(true),
});

/**
 * @openapi
 * /api/pool/leaks:
 *   get:
 *     summary: Connections held beyond the leak threshold, with acquisition stack traces
 *     tags: [Pool Monitoring]
 *     parameters:
 *       - in: query
 *         name: thresholdMs
 *         schema:
 *           type: integer
 *           minimum: 1000
 *         description: Hold-time threshold in milliseconds (defaults to configured leak threshold)
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 100
 *       - in: query
 *         name: includeStackTraces
 *         schema:
 *           type: boolean
 *           default: true
 *     responses:
 *       200:
 *         description: Leak candidates
 *       503:
 *         description: Pool is in a critical state
 */
router.get('/leaks', (req: Request, res: Response) => {
  try {
    const { thresholdMs, limit, includeStackTraces } = leaksQuerySchema.parse(req.query);
    const leaks = getDiagnostics().detectLeaks({ thresholdMs, limit, includeStackTraces });
    const summary = getMonitor().healthSummary();
    const httpStatus = summary.status === 'critical' || leaks.severity === 'critical' ? 503 : 200;
    res.status(httpStatus).json({ success: true, ...leaks });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return sendError(res, 400, `Invalid query parameters: ${err.errors.map((e) => e.message).join(', ')}`);
    }
    logger.error({ err }, 'Pool leaks endpoint error');
    sendError(res, 500, 'Failed to retrieve connection leak candidates');
  }
});

// ── GET /api/pool/exhaustion ──────────────────────────────────────────────────

const exhaustionQuerySchema = z.object({
  windowMs: z.coerce.number().int().min(1000).max(60 * 60 * 1000).optional(),
  horizonMs: z.coerce.number().int().min(60 * 1000).max(24 * 60 * 60 * 1000).default(15 * 60 * 1000),
});

/**
 * @openapi
 * /api/pool/exhaustion:
 *   get:
 *     summary: Predicted time-to-exhaustion with confidence
 *     tags: [Pool Monitoring]
 *     parameters:
 *       - in: query
 *         name: windowMs
 *         schema:
 *           type: integer
 *           minimum: 1000
 *         description: Lookback window used for trend estimation
 *       - in: query
 *         name: horizonMs
 *         schema:
 *           type: integer
 *           default: 900000
 *         description: Prediction horizon in milliseconds (default 15 minutes)
 *     responses:
 *       200:
 *         description: Exhaustion prediction
 *       503:
 *         description: Pool is in a critical state or exhaustion is imminent
 */
router.get('/exhaustion', (req: Request, res: Response) => {
  try {
    const { windowMs, horizonMs } = exhaustionQuerySchema.parse(req.query);
    const prediction = getDiagnostics().predictExhaustion({ windowMs, horizonMs });
    const summary = getMonitor().healthSummary();
    const httpStatus =
      summary.status === 'critical' || prediction.severity === 'critical' || prediction.exhausted ? 503 : 200;
    res.status(httpStatus).json({ success: true, ...prediction });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return sendError(res, 400, `Invalid query parameters: ${err.errors.map((e) => e.message).join(', ')}`);
    }
    logger.error({ err }, 'Pool exhaustion endpoint error');
    sendError(res, 500, 'Failed to predict pool exhaustion');
  }
});

// ── POST /api/pool/heal ───────────────────────────────────────────────────────

/**
 * @openapi
 * /api/pool/heal:
 *   post:
 *     summary: Manually trigger the self-healing routine
 *     tags: [Pool Monitoring]
 *     responses:
 *       200:
 *         description: Actions taken during the healing pass
 */
router.post('/heal', async (_req: Request, res: Response) => {
  try {
    const actions = await getMonitor().selfHeal();
    logger.info({ actionCount: actions.length }, 'Manual pool self-heal triggered via API');
    res.json({
      success: true,
      actionCount: actions.length,
      actions,
    });
  } catch (err) {
    logger.error({ err }, 'Pool self-heal endpoint error');
    sendError(res, 500, 'Self-healing routine failed');
  }
});

export default router;
