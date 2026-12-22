import express from "express";
import compression from "compression";
import pinoHttp from "pino-http";
import { validateEnv } from "./config/env";
// Validate environment variables first before importing anything else that uses them!
const env = validateEnv();

import { version } from '../package.json';

import { createCorsMiddleware } from "./config/cors";
import { setupSwagger } from "./config/swagger";
import { errorMiddleware } from "./middleware/error.middleware";
import { initSentry, applySentryRequestHandler } from "./middleware/sentry.middleware";
import { rateLimit } from "./middleware/rate-limit.middleware";
import { requestLogging } from "./middleware/request-logging.middleware";
import { httpMetrics, slowRequestLogger, requestTimeout } from "./middleware/performance.middleware";
import { requestIdMiddleware } from "./middleware/requestId.middleware";
import { AppError } from "./utils/AppError";
import { logger } from "./utils/logger";
import { pool } from "./config/db";
import { redis } from "./config/redis";
import authRouter from "./routes/auth.routes";
import marketRouter from "./routes/market.routes";
import marketGroup3Router from "./routes/marketGroup3.routes";
import governanceRouter from "./routes/governance.routes";
import adminRouter from "./routes/admin.routes";
import usersRouter from "./routes/users.routes";
import batchRouter from "./routes/batch.routes";
import systemHealthRouter from "./routes/systemHealth.routes";
import disputesRouter from "./routes/disputes.routes";
import userActivityRouter from "./routes/userActivity.routes";

import engagementRouter from "./routes/engagement.routes";
import feedbackRouter from "./routes/feedback.routes";
import bugReportsRouter from "./routes/bugReports.routes";
import watchlistRouter from "./routes/watchlist.routes";
import retentionConfigRouter from "./routes/retentionConfig.routes";
import feedbackRouter from "./routes/feedback.routes";
import bugReportsRouter from "./routes/bugReports.routes";
import watchlistRouter from "./routes/watchlist.routes";
import retentionConfigRouter from "./routes/retentionConfig.routes";
import profileRouter from "./routes/profile.routes";
import notificationPrefsRouter from "./routes/notificationPrefs.routes";
import referralsRouter from "./routes/referrals.routes";
import leaderboardRouter from "./routes/leaderboard.routes";
import { getPortfolio, getPlatformStats } from "./api/controllers/MarketController";
import claimsRouter from "./routes/bet.routes";
import { startAutoResolutionCron, startAutoLockCron } from "./cron/autoResolution.cron";
import { startProbabilitySnapshotCron } from "./cron/probabilitySnapshot.cron";
import { startCleanupCron } from "./cron/cleanup.cron";
import { initJobQueues, shutdownJobQueues } from "./queue";
import queueRouter from "./routes/queue.routes";
import { startWebhookRetryCron } from "./cron/webhookRetry.cron";
import webhooksRouter from "./routes/webhooksGroup9.routes";
import { initActivityFeed, getActivityFeed, tryGetActivityFeed } from "./websocket/realtime";
import { engagementService } from "./services/engagement.service";
import { register } from "./services/metrics.service";
import { exportMetrics, register, httpRequestDuration, httpRequestsTotal } from "./services/metrics.service";

import { setDbAdapter, defaultDbAdapter } from "./services/MarketService";
import { installQueryMonitor } from "./middleware/query-monitoring";
import { getCircuitBreakerStatus } from "./utils/circuitBreaker";
import { initConnectionPoolMonitor, getConnectionPoolMonitor } from "./services/connectionPoolMonitor.service";
import connectionPoolRouter from "./routes/connection-pool.routes";
import observabilityRouter from "./routes/observability.routes";
import { initTraceSampling } from "./services/traceSampling.service";
import { startLogAnalysisCron } from "./cron/logAnalysis.cron";
import { startAnomalyDetectionCron } from "./cron/anomalyDetection.cron";
import complianceRouter from "./routes/compliance.routes";
import paymentsRouter from "./routes/payments.routes";
import securityRouter from "./routes/security.routes";
import secretsRouter from "./routes/secrets.routes";
import { startComplianceCron } from "./cron/compliance.cron";
import { startSecretRotationCron } from "./cron/secretRotation.cron";
import deploymentRouter from "./routes/deployment.routes";
import { getDeploymentEnvironment, getDeploymentVersion } from "./config/deployment";
import { getCanaryMetricSnapshot } from "./services/canaryMetrics.service";
import analyticsRouter from "./routes/analytics.routes";
import alertingRouter from "./routes/alerting.routes";
import { startSyntheticMonitoringCron } from "./cron/syntheticMonitoring.cron";
import { startSloEvaluationCron } from "./cron/sloEvaluation.cron";
import { startMonthlySloReportCron } from "./cron/monthlySloReport.cron";
import { startCostIngestionCron } from "./cron/costIngestion.cron";

// Initialise Sentry before any other code (captures unhandled rejections/exceptions)
initSentry(env.SENTRY_DSN, env.NODE_ENV);

// Wire default production DbAdapter for MarketService
setDbAdapter(defaultDbAdapter);

// Install query monitoring on the pg pool — tracks slow queries and exports Prometheus metrics
installQueryMonitor(pool);

// Initialise connection pool monitor — live metrics, alerting, self-healing
const poolMonitor = initConnectionPoolMonitor(pool, {
  maxSize: parseFloat(process.env.DB_POOL_MAX ?? '10') || 10,
  sampleIntervalMs: parseFloat(process.env.POOL_MONITOR_INTERVAL_MS ?? '10000') || 10_000,
  disableAlerts: process.env.NODE_ENV === 'test',
  thresholds: {
    utilizationWarnPct: parseFloat(process.env.POOL_WARN_PCT ?? '80') || 80,
    utilizationCriticalPct: parseFloat(process.env.POOL_CRITICAL_PCT ?? '95') || 95,
    waitingWarnCount: parseInt(process.env.POOL_WAIT_WARN ?? '5', 10) || 5,
    waitingCriticalCount: parseInt(process.env.POOL_WAIT_CRITICAL ?? '15', 10) || 15,
  },
});
poolMonitor.start();

// Initialise adaptive trace sampling (head-based + tail-based) before traffic arrives
initTraceSampling();

const app = express();

// CORS configuration - must be before other middleware
app.use(createCorsMiddleware());
app.use(compression());

// Middleware
app.use(pinoHttp({ logger }));
app.use(rateLimit({ windowMs: 60_000, max: 10_000, keyBy: "global" }));
app.use(requestIdMiddleware);
app.use(pinoHttp({ logger, genReqId: (req) => (req as any).requestId }));
app.use(express.json());
app.use(requestLogging);

// Performance monitoring — mount early so timers capture full handler duration.
// httpMetrics:       Prometheus histogram + counter per route/method/status.
// slowRequestLogger: Warns + increments slow-request counter when over threshold.
// requestTimeout:    Returns 503 if a handler stalls beyond 30 s.
app.use(httpMetrics);
app.use(slowRequestLogger);
app.use(requestTimeout(30_000));

// Setup Swagger/OpenAPI documentation
if (env.NODE_ENV === 'development' || env.ENABLE_SWAGGER) {
  setupSwagger(app);
}

// Prometheus metrics endpoint (internal only — no auth required)
app.get("/metrics/export", async (req, res) => {
  const format = String(req.query.format ?? "json").toLowerCase();
  if (format !== "json" && format !== "csv") {
    return res.status(400).json({ error: "format must be json or csv" });
  }

  const body = await exportMetrics(format);
  res.set("Content-Type", format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="metrics.${format}"`);
  res.send(body);
});

app.get("/metrics", async (_req, res) => {
  res.set("Content-Type", register.contentType);
  res.end(await register.metrics());
});

// Canary metric snapshot — consumed by the canary controller to evaluate
// error thresholds / error budget before promoting traffic to the next stage.
app.get("/metrics/canary", (_req, res) => {
  res.json({
    environment: getDeploymentEnvironment(),
    version: getDeploymentVersion(),
    snapshot: getCanaryMetricSnapshot(),
  });
});

// Routes
app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    await redis.ping();

    const feed = tryGetActivityFeed();
    const wsMetrics = feed
      ? {
          connectedClients: feed.getConnectedClientCount(),
          subscriptionRooms: feed.getSubscriptionRoomCount(),
        }
      : null;

    res.json({
      status: "ok",
      db: "connected",
      redis: "connected",
      version,
      environment: getDeploymentEnvironment(),
      deploymentVersion: getDeploymentVersion(),
      dbPool: {
        totalCount: pool.totalCount,
        idleCount: pool.idleCount,
        waitingCount: pool.waitingCount,
        monitorHealth: (() => {
          try { return getConnectionPoolMonitor().healthSummary().status; }
          catch { return 'unavailable'; }
        })(),
      },
      circuitBreakers: getCircuitBreakerStatus(),
      ...(wsMetrics !== null && { websocket: wsMetrics }),
    });
  } catch {
    res.status(503).json({ status: "error" });
  }
});

// Rate-limited route groups
app.use("/auth", rateLimit({ windowMs: 60_000, max: 10, keyBy: "ip" }));
app.use("/api", rateLimit({ windowMs: 60_000, max: 60, keyBy: "ip" })); // Public endpoints
app.use("/api/oracle", rateLimit({ windowMs: 60_000, max: 10, keyBy: "ip" })); // Oracle endpoint stricter
app.use("/api/admin", rateLimit({ windowMs: 60_000, max: 20, keyBy: "ip" })); // Admin endpoints
app.use("/api/v1/admin", rateLimit({ windowMs: 60_000, max: 20, keyBy: "ip" }));
app.use("/api/batch", rateLimit({ windowMs: 60_000, max: 30, keyBy: "userId" })); // Batch endpoints
app.use("/trading", rateLimit({ windowMs: 60_000, max: 60, keyBy: "userId" }));
app.use(
  "/wallet/withdraw",
  rateLimit({ windowMs: 60_000, max: 5, keyBy: "userId" }),
);

app.use("/auth", authRouter);
app.use("/api/markets", marketRouter);
app.use("/api/v2/markets", marketGroup3Router);
app.use("/api/v2/webhooks", webhooksRouter);
app.use("/api/governance", governanceRouter);
app.use("/api/engagement", engagementRouter);
app.use("/api/feedback", feedbackRouter);
app.use("/api/bug-reports", bugReportsRouter);
app.use("/api/watchlist", watchlistRouter);
app.use("/api/admin/retention", retentionConfigRouter);
app.use("/api/feedback", feedbackRouter);
app.use("/api/bug-reports", bugReportsRouter);
app.use("/api/watchlist", watchlistRouter);
app.use("/api/admin/retention", retentionConfigRouter);
app.use("/api/referrals", referralsRouter);
app.use("/api/leaderboard", leaderboardRouter);
app.use("/api/claims", claimsRouter);
app.use("/api/bets", claimsRouter);
app.get("/api/stats", getPlatformStats);
app.get("/api/portfolio/:address", getPortfolio);
app.use("/api/users", usersRouter);
app.use("/api/users", profileRouter);
app.use("/api/users", notificationPrefsRouter);
app.use("/api/disputes", disputesRouter);
app.use("/api/v1/user-activity", userActivityRouter);
app.use("/api/admin", adminRouter);
app.use("/api/admin/queues", queueRouter);
app.use("/api/compliance", complianceRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/security", securityRouter);
app.use("/api/admin/secrets", secretsRouter);
// Observability: RUM ingestion, synthetic monitoring, SLO and cost endpoints.
// RUM ingestion is intentionally unauthenticated (browser beacons) but is
// covered by the /api rate limiter mounted above.
app.use("/api/analytics", analyticsRouter);
app.use("/api/alerts", alertingRouter);

// Versioned API routes. The unversioned routes above remain available for
// existing clients and retain their current response contracts.
const apiV1Router = express.Router();
apiV1Router.use((_req, res, next) => {
  res.setHeader("X-API-Version", "1");
  next();
});
apiV1Router.use("/markets", marketRouter);
apiV1Router.use("/governance", governanceRouter);
apiV1Router.use("/engagement", engagementRouter);
apiV1Router.use("/claims", claimsRouter);
apiV1Router.use("/bets", claimsRouter);
apiV1Router.get("/stats", getPlatformStats);
apiV1Router.get("/portfolio/:address", getPortfolio);
apiV1Router.use("/users", usersRouter);
apiV1Router.use("/admin", adminRouter);
apiV1Router.use("/compliance", complianceRouter);
apiV1Router.use("/payments", paymentsRouter);
apiV1Router.use("/security", securityRouter);
apiV1Router.use("/analytics", analyticsRouter);
apiV1Router.use("/alerts", alertingRouter);
app.use("/api/v1", apiV1Router);

app.use("/api/batch", batchRouter);
app.use("/api/v1/health", systemHealthRouter);
app.use("/api/pool", connectionPoolRouter);
app.use("/api/observability", observabilityRouter);
app.use("/api/deployment", deploymentRouter);
app.post("/trading/bet", (_req, res) => res.json({ ok: true }));
app.post("/wallet/withdraw", (_req, res) => res.json({ ok: true }));

// Example route that throws AppError
app.get("/test-error", (_req, _res, next) => {
  const error = AppError.notFound("Resource not found", undefined, { resource: "user" });
  next(error);
});

// Example route with unhandled error
app.get("/test-unhandled", (_req, _res) => {
  throw new Error("Unexpected error occurred");
});

// Example route with validation error
app.post("/api/users", (req, res, next) => {
  if (!req.body.email) {
    const error = AppError.badRequest("Validation error", undefined, {
      field: "email",
      reason: "Email is required",
    });
    return next(error);
  }
  res.json({ success: true });
});

// 404 handler - must be before error middleware
app.use((_req, _res, next) => {
  next(AppError.notFound("Route not found"));
});

// Sentry error handler - must be before errorMiddleware
applySentryRequestHandler(app);

// Error handler - must be LAST
app.use(errorMiddleware);

const PORT = env.PORT;
const server = app.listen(PORT, () => {
  logger.info(`Server running on port ${PORT}`);
  if (env.NODE_ENV === 'development' || env.ENABLE_SWAGGER) {
    logger.info(`Swagger UI available at http://localhost:${PORT}/api/docs`);
  }
  startAutoResolutionCron();
  startAutoLockCron();
  startProbabilitySnapshotCron();
  startCleanupCron();
  // Start the BullMQ workers + metrics + (opt-in) scheduler. Non-blocking and
  // never throws — a Redis blip must not prevent the API from serving traffic.
  void initJobQueues();
  startWebhookRetryCron();
  startLogAnalysisCron();
  startAnomalyDetectionCron();
  startComplianceCron();
  startSecretRotationCron();

  // Observability subsystems (synthetic monitoring, SLO evaluation, monthly
  // SLO reporting, cost ingestion). Each is gated behind its own env flag.
  const startedObservability: string[] = [];
  if (process.env.ENABLE_SYNTHETIC_MONITORING !== 'false') {
    startSyntheticMonitoringCron();
    startedObservability.push('synthetic-monitoring');
  }
  if (process.env.ENABLE_SLO_EVALUATION !== 'false') {
    startSloEvaluationCron();
    startedObservability.push('slo-evaluation');
  }
  if (process.env.ENABLE_MONTHLY_SLO_REPORT !== 'false') {
    startMonthlySloReportCron();
    startedObservability.push('monthly-slo-report');
  }
  if (process.env.ENABLE_COST_INGESTION !== 'false') {
    startCostIngestionCron();
    startedObservability.push('cost-ingestion');
  }
  logger.info(
    { subsystems: startedObservability },
    "Observability subsystems started",
  );
});

// Startup health check — catch misconfigured env vars or failed connections early
(async function startupHealthCheck() {
  const results: string[] = [];
  try {
    await pool.query("SELECT 1");
    results.push("db: ok");
  } catch (err) {
    logger.error({ err }, "Startup health check FAILED — database unreachable");
    results.push("db: FAILED");
  }
  try {
    await redis.ping();
    results.push("redis: ok");
  } catch (err) {
    logger.error({ err }, "Startup health check FAILED — redis unreachable");
    results.push("redis: FAILED");
  }
  logger.info(
    {
      environment: getDeploymentEnvironment(),
      deploymentVersion: getDeploymentVersion(),
      version,
    },
    `Startup health check — ${results.join(", ")}`,
  );
})();

initActivityFeed(server);

// Bridge engagement leaderboard rank changes onto the WebSocket layer so
// subscribed clients get real-time rank updates (issues #516, #517).

// subscribed clients get real-time rank updates.
engagementService.setRankUpdateListener((updates) => {
  try {
    getActivityFeed().emitLeaderboardRankUpdate(updates);
  } catch (err) {
    logger.warn({ err }, "Failed to emit leaderboard rank update");
  }
});

// ---------------------------------------------------------------------------
// Graceful shutdown — SIGTERM (k8s rolling deploys) / SIGINT (Ctrl-C).
// Order: stop accepting new connections, drain the HTTP server, drain the job
// queue (workers wait for in-flight jobs), then release DB + Redis. Each step
// has a timeout so a stuck dependency cannot hang the process indefinitely.
// ---------------------------------------------------------------------------

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Graceful shutdown initiated");

  const hardExitMs = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 30_000);
  const hardExitTimer = setTimeout(() => {
    logger.error({ hardExitMs }, "Graceful shutdown timed out; forcing exit");
    process.exit(1);
  }, hardExitMs);
  hardExitTimer.unref();

  server.close((err) => {
    if (err) logger.warn({ err: (err as Error).message }, "Error closing HTTP server");
  });

  try {
    await shutdownJobQueues();
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "Error shutting down job queues");
  }
  try {
    await pool.end();
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "Error closing DB pool");
  }
  try {
    await redis.quit();
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "Error closing Redis");
  }

  logger.info({ signal }, "Graceful shutdown complete");
  clearTimeout(hardExitTimer);
  process.exit(0);
}

process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void gracefulShutdown("SIGINT"));

export default app;
