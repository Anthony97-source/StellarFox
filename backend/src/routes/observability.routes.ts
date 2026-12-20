import { Router, Request, Response, NextFunction } from 'express';
import { createClient, RedisClientType } from 'redis';
import { PrismaClient } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

// ---------------------------------------------------------------------------
// Redis cache (optional – falls back to in-memory cache when unavailable)
// ---------------------------------------------------------------------------
let redisClient: RedisClientType | null = null;
let redisReady = false;

const memoryCache = new Map<string, { value: string; expiresAt: number }>();

async function initRedis(): Promise<void> {
  const url = process.env.REDIS_URL;
  if (!url) return;
  try {
    redisClient = createClient({ url });
    redisClient.on('error', () => {
      redisReady = false;
    });
    await redisClient.connect();
    redisReady = true;
  } catch {
    redisReady = false;
    redisClient = null;
  }
}

void initRedis();

const DASHBOARD_TTL_SECONDS = 4; // <5s real-time freshness

async function cacheGet(key: string): Promise<string | null> {
  if (redisReady && redisClient) {
    try {
      return await redisClient.get(key);
    } catch {
      // fall through to memory cache
    }
  }
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value;
}

async function cacheSet(key: string, value: string, ttlSeconds: number): Promise<void> {
  if (redisReady && redisClient) {
    try {
      await redisClient.set(key, value, { EX: ttlSeconds });
      return;
    } catch {
      // fall through to memory cache
    }
  }
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

async function withCache<T>(
  key: string,
  ttlSeconds: number,
  producer: () => Promise<T>
): Promise<T> {
  const cached = await cacheGet(key);
  if (cached) {
    try {
      return JSON.parse(cached) as T;
    } catch {
      // ignore corrupt cache entry
    }
  }
  const fresh = await producer();
  await cacheSet(key, JSON.stringify(fresh), ttlSeconds);
  return fresh;
}

// ---------------------------------------------------------------------------
// Admin protection middleware
// ---------------------------------------------------------------------------
interface AuthenticatedRequest extends Request {
  user?: { id?: string; role?: string; isAdmin?: boolean };
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const user = req.user;
  const isAdmin =
    !!user &&
    (user.isAdmin === true ||
      user.role === 'admin' ||
      user.role === 'ADMIN' ||
      user.role === 'superadmin');

  if (!isAdmin) {
    res.status(403).json({ error: 'Forbidden: admin access required' });
    return;
  }
  next();
}

router.use(requireAdmin);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function nowIso(): string {
  return new Date().toISOString();
}

function windowStart(minutes: number): Date {
  return new Date(Date.now() - minutes * 60 * 1000);
}

async function safeQuery<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Dashboard payload builders
// ---------------------------------------------------------------------------
async function buildOperationsDashboard() {
  const since = windowStart(15);

  const [totalRequests, errorCount, activeServices, recentErrors] = await Promise.all([
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM request_logs WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM request_logs
          WHERE created_at >= ${since} AND status_code >= 500
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ service: string; status: string }>>`
          SELECT service, status FROM service_health ORDER BY service ASC
        `,
      []
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ message: string; service: string; created_at: Date }>>`
          SELECT message, service, created_at FROM error_logs
          WHERE created_at >= ${since} ORDER BY created_at DESC LIMIT 20
        `,
      []
    ),
  ]);

  const errorRate = totalRequests > 0 ? errorCount / totalRequests : 0;

  return {
    dashboard: 'operations',
    generatedAt: nowIso(),
    windowMinutes: 15,
    systemHealth: {
      status: errorRate > 0.05 ? 'degraded' : 'healthy',
      errorRate,
      totalRequests,
      errorCount,
      services: activeServices,
    },
    recentErrors: recentErrors.map((e) => ({
      message: e.message,
      service: e.service,
      timestamp: e.created_at instanceof Date ? e.created_at.toISOString() : String(e.created_at),
    })),
  };
}

async function buildPerformanceDashboard() {
  const since = windowStart(15);

  const latency = await safeQuery(
    () =>
      prisma.$queryRaw<
        Array<{ p50: number | null; p95: number | null; p99: number | null; avg: number | null }>
      >`
        SELECT
          PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95,
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99,
          AVG(duration_ms) AS avg
        FROM request_logs WHERE created_at >= ${since}
      `.then((r) => r[0] ?? { p50: null, p95: null, p99: null, avg: null }),
    { p50: null, p95: null, p99: null, avg: null }
  );

  const throughput = await safeQuery(
    () =>
      prisma.$queryRaw<Array<{ bucket: Date; count: bigint }>>`
        SELECT date_trunc('minute', created_at) AS bucket, COUNT(*)::bigint AS count
        FROM request_logs WHERE created_at >= ${since}
        GROUP BY bucket ORDER BY bucket ASC
      `.then((rows) => rows.map((r) => ({ bucket: r.bucket, count: Number(r.count) }))),
    []
  );

  const slowestEndpoints = await safeQuery(
    () =>
      prisma.$queryRaw<Array<{ endpoint: string; avg_ms: number; count: bigint }>>`
        SELECT endpoint, AVG(duration_ms) AS avg_ms, COUNT(*)::bigint AS count
        FROM request_logs WHERE created_at >= ${since}
        GROUP BY endpoint ORDER BY avg_ms DESC LIMIT 10
      `.then((rows) =>
        rows.map((r) => ({ endpoint: r.endpoint, avgMs: r.avg_ms, count: Number(r.count) }))
      ),
    []
  );

  return {
    dashboard: 'performance',
    generatedAt: nowIso(),
    windowMinutes: 15,
    latency: {
      p50Ms: latency.p50,
      p95Ms: latency.p95,
      p99Ms: latency.p99,
      avgMs: latency.avg,
    },
    throughput: throughput.map((t) => ({
      bucket: t.bucket instanceof Date ? t.bucket.toISOString() : String(t.bucket),
      requestsPerMinute: t.count,
    })),
    slowestEndpoints,
  };
}

async function buildBusinessDashboard() {
  const since = windowStart(60 * 24);

  const [activeUsers, newUsers, transactions, revenue] = await Promise.all([
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(DISTINCT user_id)::bigint AS count FROM request_logs WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM users WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM transactions WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ total: number | null }>>`
          SELECT SUM(amount) AS total FROM transactions WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.total ?? 0)),
      0
    ),
  ]);

  return {
    dashboard: 'business',
    generatedAt: nowIso(),
    windowMinutes: 60 * 24,
    metrics: {
      activeUsers,
      newUsers,
      transactions,
      revenue,
    },
  };
}

async function buildSecurityDashboard() {
  const since = windowStart(60 * 24);

  const [failedLogins, blockedRequests, suspiciousIps, securityEvents] = await Promise.all([
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM auth_logs
          WHERE created_at >= ${since} AND success = false
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM request_logs
          WHERE created_at >= ${since} AND status_code IN (401, 403, 429)
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ ip: string; count: bigint }>>`
          SELECT ip, COUNT(*)::bigint AS count FROM auth_logs
          WHERE created_at >= ${since} AND success = false
          GROUP BY ip ORDER BY count DESC LIMIT 10
        `.then((rows) => rows.map((r) => ({ ip: r.ip, count: Number(r.count) }))),
      []
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ event: string; severity: string; created_at: Date }>>`
          SELECT event, severity, created_at FROM security_events
          WHERE created_at >= ${since} ORDER BY created_at DESC LIMIT 25
        `,
      []
    ),
  ]);

  return {
    dashboard: 'security',
    generatedAt: nowIso(),
    windowMinutes: 60 * 24,
    summary: {
      failedLogins,
      blockedRequests,
      suspiciousIps,
    },
    recentEvents: securityEvents.map((e) => ({
      event: e.event,
      severity: e.severity,
      timestamp: e.created_at instanceof Date ? e.created_at.toISOString() : String(e.created_at),
    })),
  };
}

async function buildSloDashboard() {
  const since = windowStart(60 * 24 * 30);

  const sloRows = await safeQuery(
    () =>
      prisma.$queryRaw<
        Array<{
          name: string;
          target: number;
          total: bigint;
          good: bigint;
        }>
      >`
        SELECT
          name,
          target,
          COUNT(*)::bigint AS total,
          SUM(CASE WHEN success THEN 1 ELSE 0 END)::bigint AS good
        FROM slo_events WHERE created_at >= ${since}
        GROUP BY name, target
      `,
    []
  );

  const slos = sloRows.map((row) => {
    const total = Number(row.total);
    const good = Number(row.good);
    const actual = total > 0 ? good / total : 1;
    const target = Number(row.target);
    const errorBudgetRemaining = target < 1 ? Math.max(0, (actual - target) / (1 - target)) : 1;
    return {
      name: row.name,
      target,
      actual,
      met: actual >= target,
      errorBudgetRemaining: Math.min(1, errorBudgetRemaining),
    };
  });

  return {
    dashboard: 'slo',
    generatedAt: nowIso(),
    windowMinutes: 60 * 24 * 30,
    slos,
  };
}

async function buildCostDashboard() {
  const since = windowStart(60 * 24 * 30);

  const [storageBytes, logVolume, traceVolume, estimatedCost] = await Promise.all([
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ bytes: bigint | null }>>`
          SELECT SUM(size_bytes)::bigint AS bytes FROM storage_usage WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.bytes ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM logs WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count FROM traces WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.count ?? 0)),
      0
    ),
    safeQuery(
      () =>
        prisma.$queryRaw<Array<{ total: number | null }>>`
          SELECT SUM(amount) AS total FROM cost_entries WHERE created_at >= ${since}
        `.then((r) => Number(r[0]?.total ?? 0)),
      0
    ),
  ]);

  return {
    dashboard: 'cost',
    generatedAt: nowIso(),
    windowMinutes: 60 * 24 * 30,
    cost: {
      storageBytes,
      logVolume,
      traceVolume,
      estimatedCost,
    },
  };
}

// ---------------------------------------------------------------------------
// Dashboard endpoints
// ---------------------------------------------------------------------------
router.get('/dashboards/operations', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:dashboard:operations', DASHBOARD_TTL_SECONDS, buildOperationsDashboard);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load operations dashboard' });
  }
});

router.get('/dashboards/performance', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:dashboard:performance', DASHBOARD_TTL_SECONDS, buildPerformanceDashboard);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load performance dashboard' });
  }
});

router.get('/dashboards/business', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:dashboard:business', DASHBOARD_TTL_SECONDS, buildBusinessDashboard);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load business dashboard' });
  }
});

router.get('/dashboards/security', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:dashboard:security', DASHBOARD_TTL_SECONDS, buildSecurityDashboard);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load security dashboard' });
  }
});

router.get('/dashboards/slo', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:dashboard:slo', DASHBOARD_TTL_SECONDS, buildSloDashboard);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load SLO dashboard' });
  }
});

router.get('/dashboards/cost', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:dashboard:cost', DASHBOARD_TTL_SECONDS, buildCostDashboard);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load cost dashboard' });
  }
});

// Unified dashboard endpoint returning all six dashboards in one payload.
router.get('/dashboards', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:dashboard:all', DASHBOARD_TTL_SECONDS, async () => {
      const [operations, performance, business, security, slo, cost] = await Promise.all([
        buildOperationsDashboard(),
        buildPerformanceDashboard(),
        buildBusinessDashboard(),
        buildSecurityDashboard(),
        buildSloDashboard(),
        buildCostDashboard(),
      ]);
      return {
        generatedAt: nowIso(),
        dashboards: { operations, performance, business, security, slo, cost },
      };
    });
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load dashboards' });
  }
});

// ---------------------------------------------------------------------------
// Anomaly detection endpoints
// ---------------------------------------------------------------------------
router.get('/anomalies', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    const since = windowStart(Number(req.query.windowMinutes ?? 60) || 60);

    const anomalies = await safeQuery(
      () =>
        prisma.$queryRaw<
          Array<{
            id: string;
            metric: string;
            severity: string;
            score: number;
            detected_at: Date;
            details: unknown;
          }>
        >`
          SELECT id, metric, severity, score, detected_at, details
          FROM anomaly_detections
          WHERE detected_at >= ${since}
          ORDER BY detected_at DESC
          LIMIT ${limit}
        `,
      []
    );

    const payload = await withCache(
      `obs:anomalies:${since.getTime()}:${limit}`,
      DASHBOARD_TTL_SECONDS,
      async () => ({
        generatedAt: nowIso(),
        windowMinutes: Number(req.query.windowMinutes ?? 60) || 60,
        anomalies: anomalies.map((a) => ({
          id: a.id,
          metric: a.metric,
          severity: a.severity,
          score: a.score,
          detectedAt:
            a.detected_at instanceof Date ? a.detected_at.toISOString() : String(a.detected_at),
          details: a.details,
        })),
      })
    );

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load anomalies' });
  }
});

router.get('/anomalies/suppressions', async (_req: Request, res: Response) => {
  try {
    const suppressions = await safeQuery(
      () =>
        prisma.$queryRaw<
          Array<{
            id: string;
            pattern: string;
            reason: string | null;
            created_at: Date;
            expires_at: Date | null;
          }>
        >`
          SELECT id, pattern, reason, created_at, expires_at
          FROM anomaly_suppressions
          ORDER BY created_at DESC
          LIMIT 100
        `,
      []
    );

    const payload = await withCache('obs:anomalies:suppressions', DASHBOARD_TTL_SECONDS, async () => ({
      generatedAt: nowIso(),
      suppressions: suppressions.map((s) => ({
        id: s.id,
        pattern: s.pattern,
        reason: s.reason,
        createdAt: s.created_at instanceof Date ? s.created_at.toISOString() : String(s.created_at),
        expiresAt:
          s.expires_at instanceof Date
            ? s.expires_at.toISOString()
            : s.expires_at
              ? String(s.expires_at)
              : null,
      })),
    }));

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load anomaly suppressions' });
  }
});

router.post('/anomalies/suppressions', async (req: Request, res: Response) => {
  try {
    const { pattern, reason, expiresAt } = req.body ?? {};
    if (!pattern || typeof pattern !== 'string') {
      res.status(400).json({ error: 'pattern is required' });
      return;
    }

    const created = await prisma.$queryRaw<
      Array<{ id: string; pattern: string; reason: string | null; created_at: Date; expires_at: Date | null }>
    >`
      INSERT INTO anomaly_suppressions (id, pattern, reason, expires_at)
      VALUES (gen_random_uuid(), ${pattern}, ${reason ?? null}, ${expiresAt ? new Date(expiresAt) : null})
      RETURNING id, pattern, reason, created_at, expires_at
    `;

    const row = created[0];
    res.status(201).json({
      id: row?.id,
      pattern: row?.pattern,
      reason: row?.reason ?? null,
      createdAt:
        row?.created_at instanceof Date ? row.created_at.toISOString() : String(row?.created_at),
      expiresAt:
        row?.expires_at instanceof Date
          ? row.expires_at.toISOString()
          : row?.expires_at
            ? String(row.expires_at)
            : null,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create anomaly suppression' });
  }
});

router.delete('/anomalies/suppressions/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await prisma.$executeRaw`DELETE FROM anomaly_suppressions WHERE id = ${id}`;
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete anomaly suppression' });
  }
});

// ---------------------------------------------------------------------------
// Log insights endpoints
// ---------------------------------------------------------------------------
router.get('/logs/insights', async (req: Request, res: Response) => {
  try {
    const windowMinutes = Number(req.query.windowMinutes ?? 60) || 60;
    const since = windowStart(windowMinutes);

    const payload = await withCache(
      `obs:logs:insights:${windowMinutes}`,
      DASHBOARD_TTL_SECONDS,
      async () => {
        const [errorPatterns, bottlenecks, securityAnomalies] = await Promise.all([
          safeQuery(
            () =>
              prisma.$queryRaw<Array<{ pattern: string; count: bigint; last_seen: Date }>>`
                SELECT pattern, COUNT(*)::bigint AS count, MAX(created_at) AS last_seen
                FROM log_insights
                WHERE created_at >= ${since} AND category = 'error_pattern'
                GROUP BY pattern ORDER BY count DESC LIMIT 20
              `.then((rows) =>
                rows.map((r) => ({
                  pattern: r.pattern,
                  count: Number(r.count),
                  lastSeen:
                    r.last_seen instanceof Date ? r.last_seen.toISOString() : String(r.last_seen),
                }))
              ),
            []
          ),
          safeQuery(
            () =>
              prisma.$queryRaw<Array<{ pattern: string; count: bigint; last_seen: Date }>>`
                SELECT pattern, COUNT(*)::bigint AS count, MAX(created_at) AS last_seen
                FROM log_insights
                WHERE created_at >= ${since} AND category = 'performance_bottleneck'
                GROUP BY pattern ORDER BY count DESC LIMIT 20
              `.then((rows) =>
                rows.map((r) => ({
                  pattern: r.pattern,
                  count: Number(r.count),
                  lastSeen:
                    r.last_seen instanceof Date ? r.last_seen.toISOString() : String(r.last_seen),
                }))
              ),
            []
          ),
          safeQuery(
            () =>
              prisma.$queryRaw<Array<{ pattern: string; count: bigint; last_seen: Date }>>`
                SELECT pattern, COUNT(*)::bigint AS count, MAX(created_at) AS last_seen
                FROM log_insights
                WHERE created_at >= ${since} AND category = 'security_anomaly'
                GROUP BY pattern ORDER BY count DESC LIMIT 20
              `.then((rows) =>
                rows.map((r) => ({
                  pattern: r.pattern,
                  count: Number(r.count),
                  lastSeen:
                    r.last_seen instanceof Date ? r.last_seen.toISOString() : String(r.last_seen),
                }))
              ),
            []
          ),
        ]);

        const recommendations = await safeQuery(
          () =>
            prisma.$queryRaw<Array<{ id: string; title: string; description: string; priority: string }>>`
              SELECT id, title, description, priority
              FROM log_recommendations
              WHERE created_at >= ${since}
              ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END
              LIMIT 20
            `,
          []
        );

        return {
          generatedAt: nowIso(),
          windowMinutes,
          errorPatterns,
          performanceBottlenecks: bottlenecks,
          securityAnomalies,
          recommendations: recommendations.map((r) => ({
            id: r.id,
            title: r.title,
            description: r.description,
            priority: r.priority,
          })),
        };
      }
    );

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load log insights' });
  }
});

// ---------------------------------------------------------------------------
// Trace sampling policy endpoints
// ---------------------------------------------------------------------------
router.get('/traces/sampling-policy', async (_req: Request, res: Response) => {
  try {
    const payload = await withCache('obs:traces:sampling-policy', DASHBOARD_TTL_SECONDS, async () => {
      const rows = await safeQuery(
        () =>
          prisma.$queryRaw<
            Array<{
              id: string;
              name: string;
              strategy: string;
              sample_rate: number;
              error_rate_threshold: number | null;
              latency_threshold_ms: number | null;
              enabled: boolean;
              updated_at: Date;
            }>
          >`
            SELECT id, name, strategy, sample_rate, error_rate_threshold, latency_threshold_ms, enabled, updated_at
            FROM trace_sampling_policies
            ORDER BY updated_at DESC
          `,
        []
      );

      return {
        generatedAt: nowIso(),
        policies: rows.map((r) => ({
          id: r.id,
          name: r.name,
          strategy: r.strategy,
          sampleRate: r.sample_rate,
          errorRateThreshold: r.error_rate_threshold,
          latencyThresholdMs: r.latency_threshold_ms,
          enabled: r.enabled,
          updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
        })),
      };
    });

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load trace sampling policy' });
  }
});

router.put('/traces/sampling-policy', async (req: Request, res: Response) => {
  try {
    const { name, strategy, sampleRate, errorRateThreshold, latencyThresholdMs, enabled } =
      req.body ?? {};

    if (!name || typeof name !== 'string') {
      res.status(400).json({ error: 'name is required' });
      return;
    }
    if (typeof sampleRate !== 'number' || sampleRate < 0 || sampleRate > 1) {
      res.status(400).json({ error: 'sampleRate must be a number between 0 and 1' });
      return;
    }
    const allowedStrategies = ['head', 'tail', 'adaptive'];
    if (!allowedStrategies.includes(strategy)) {
      res.status(400).json({ error: `strategy must be one of: ${allowedStrategies.join(', ')}` });
      return;
    }

    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        strategy: string;
        sample_rate: number;
        error_rate_threshold: number | null;
        latency_threshold_ms: number | null;
        enabled: boolean;
        updated_at: Date;
      }>
    >`
      INSERT INTO trace_sampling_policies
        (id, name, strategy, sample_rate, error_rate_threshold, latency_threshold_ms, enabled, updated_at)
      VALUES
        (gen_random_uuid(), ${name}, ${strategy}, ${sampleRate}, ${errorRateThreshold ?? null},
         ${latencyThresholdMs ?? null}, ${enabled ?? true}, NOW())
      ON CONFLICT (name) DO UPDATE SET
        strategy = EXCLUDED.strategy,
        sample_rate = EXCLUDED.sample_rate,
        error_rate_threshold = EXCLUDED.error_rate_threshold,
        latency_threshold_ms = EXCLUDED.latency_threshold_ms,
        enabled = EXCLUDED.enabled,
        updated_at = NOW()
      RETURNING id, name, strategy, sample_rate, error_rate_threshold, latency_threshold_ms, enabled, updated_at
    `;

    const row = rows[0];
    res.json({
      id: row?.id,
      name: row?.name,
      strategy: row?.strategy,
      sampleRate: row?.sample_rate,
      errorRateThreshold: row?.error_rate_threshold ?? null,
      latencyThresholdMs: row?.latency_threshold_ms ?? null,
      enabled: row?.enabled,
      updatedAt:
        row?.updated_at instanceof Date ? row.updated_at.toISOString() : String(row?.updated_at),
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update trace sampling policy' });
  }
});

export default router;