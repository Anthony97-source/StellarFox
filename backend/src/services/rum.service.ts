import { Pool, PoolClient } from 'pg';
import { createHash } from 'crypto';

/**
 * RUM (Real User Monitoring) service.
 *
 * Ingests client-side performance telemetry (page load, API latency, JS errors,
 * resource loading, Core Web Vitals) into `rum_events`, and exposes aggregation
 * queries for analytics dashboards.
 */

export type RumEventType =
  | 'page_load'
  | 'api_request'
  | 'js_error'
  | 'resource'
  | 'web_vital'
  | 'custom';

export interface RumEventInput {
  /** Client-generated unique id (used for dedupe). */
  eventId?: string;
  /** Type of telemetry event. */
  type: RumEventType | string;
  /** Page URL / route where the event occurred. */
  page?: string;
  /** Session identifier (anonymous, client-generated). */
  sessionId?: string;
  /** User identifier if authenticated. */
  userId?: string;
  /** Client timestamp in epoch milliseconds. */
  timestamp?: number;
  /** Metric name, e.g. LCP, FID, CLS, TTFB, DOM_CONTENT_LOADED. */
  metric?: string;
  /** Metric value (ms for timings, unitless for CLS). */
  value?: number;
  /** Duration in ms (for api_request / resource events). */
  durationMs?: number;
  /** HTTP status code (for api_request). */
  statusCode?: number;
  /** Request URL or resource URL. */
  url?: string;
  /** Resource type (script, css, img, font, xhr, fetch...). */
  resourceType?: string;
  /** Error message (for js_error). */
  errorMessage?: string;
  /** Error stack (for js_error). */
  errorStack?: string;
  /** Error name/type (for js_error). */
  errorName?: string;
  /** Whether the error was unhandled. */
  unhandled?: boolean;
  /** Arbitrary extra attributes. */
  attributes?: Record<string, unknown>;
  /** Client-provided geo hints (fallback when IP lookup unavailable). */
  country?: string;
  region?: string;
  city?: string;
  /** Client-provided device hints. */
  deviceType?: string;
  browser?: string;
  os?: string;
  /** Whether the client sampled this event. */
  sampled?: boolean;
}

export interface IngestContext {
  /** Request IP address (used for geo derivation). */
  ip?: string;
  /** Request user-agent (used for device segmentation). */
  userAgent?: string;
  /** Optional client-provided geo hints. */
  country?: string;
  region?: string;
  city?: string;
  /** Optional client-provided device hints. */
  deviceType?: string;
  browser?: string;
  os?: string;
}

export interface IngestResult {
  received: number;
  accepted: number;
  rejected: number;
  sampled: number;
  errors: string[];
}

export interface SegmentFilter {
  country?: string;
  region?: string;
  deviceType?: string;
  browser?: string;
  os?: string;
  page?: string;
  from?: Date | string | number;
  to?: Date | string | number;
}

export interface VitalsSummary {
  lcp: PercentileStats;
  fid: PercentileStats;
  cls: PercentileStats;
  ttfb: PercentileStats;
  fcp: PercentileStats;
  inp: PercentileStats;
  sampleCount: number;
}

export interface PercentileStats {
  p50: number | null;
  p75: number | null;
  p90: number | null;
  p95: number | null;
  p99: number | null;
  avg: number | null;
  count: number;
}

export interface PageLoadSummary {
  ttfb: PercentileStats;
  domContentLoaded: PercentileStats;
  loadEvent: PercentileStats;
  firstPaint: PercentileStats;
  sampleCount: number;
}

export interface ErrorSummary {
  totalErrors: number;
  unhandledErrors: number;
  errorRate: number;
  pageViews: number;
  topErrors: Array<{ message: string; name: string | null; count: number }>;
  byPage: Array<{ page: string | null; count: number }>;
}

export interface ApiLatencySummary {
  overall: PercentileStats;
  byEndpoint: Array<{
    url: string;
    stats: PercentileStats;
    errorCount: number;
    errorRate: number;
  }>;
  sampleCount: number;
}

export interface ResourceSummary {
  totalResources: number;
  byType: Array<{
    resourceType: string;
    count: number;
    stats: PercentileStats;
    totalBytes: number | null;
  }>;
  slowest: Array<{ url: string; resourceType: string | null; durationMs: number }>;
}

export interface SegmentedBreakdown {
  dimension: 'country' | 'region' | 'device_type' | 'browser' | 'os';
  rows: Array<{
    segment: string;
    pageViews: number;
    lcpP75: number | null;
    fidP75: number | null;
    clsP75: number | null;
    errorRate: number;
    apiLatencyP75: number | null;
  }>;
}

export interface RumServiceOptions {
  pool: Pool;
  /** Configured sampling rate (0..1). Defaults to RUM_SAMPLE_RATE env or 1. */
  sampleRate?: number;
  /** Max events accepted per batch. Defaults to 500. */
  maxBatchSize?: number;
  /** Max event age in ms before rejection. Defaults to 24h. */
  maxEventAgeMs?: number;
  /** Optional logger. */
  logger?: Pick<Console, 'warn' | 'error' | 'info'>;
}

const DEFAULT_MAX_BATCH_SIZE = 500;
const DEFAULT_MAX_EVENT_AGE_MS = 24 * 60 * 60 * 1000;

const VALID_EVENT_TYPES = new Set<string>([
  'page_load',
  'api_request',
  'js_error',
  'resource',
  'web_vital',
  'custom',
]);

/**
 * Lightweight overhead estimator. Tracks the most recent batch processing
 * time (ms) so callers / metrics exporters can report collection overhead.
 */
export class OverheadEstimator {
  private lastBatchSize = 0;
  private lastProcessingMs = 0;
  private totalEvents = 0;
  private totalProcessingMs = 0;
  private batchCount = 0;

  record(batchSize: number, processingMs: number): void {
    this.lastBatchSize = batchSize;
    this.lastProcessingMs = processingMs;
    this.totalEvents += batchSize;
    this.totalProcessingMs += processingMs;
    this.batchCount += 1;
  }

  get lastBatch(): { batchSize: number; processingMs: number } {
    return { batchSize: this.lastBatchSize, processingMs: this.lastProcessingMs };
  }

  get averageProcessingMs(): number {
    return this.batchCount === 0 ? 0 : this.totalProcessingMs / this.batchCount;
  }

  get averageMsPerEvent(): number {
    return this.totalEvents === 0 ? 0 : this.totalProcessingMs / this.totalEvents;
  }

  get totals(): { events: number; processingMs: number; batches: number } {
    return {
      events: this.totalEvents,
      processingMs: this.totalProcessingMs,
      batches: this.batchCount,
    };
  }
}

export class RumService {
  private readonly pool: Pool;
  private readonly sampleRate: number;
  private readonly maxBatchSize: number;
  private readonly maxEventAgeMs: number;
  private readonly logger: Pick<Console, 'warn' | 'error' | 'info'>;
  readonly overhead = new OverheadEstimator();

  constructor(options: RumServiceOptions) {
    this.pool = options.pool;
    this.sampleRate = RumService.resolveSampleRate(options.sampleRate);
    this.maxBatchSize = options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
    this.maxEventAgeMs = options.maxEventAgeMs ?? DEFAULT_MAX_EVENT_AGE_MS;
    this.logger = options.logger ?? console;
  }

  private static resolveSampleRate(explicit?: number): number {
    if (typeof explicit === 'number' && Number.isFinite(explicit)) {
      return Math.min(1, Math.max(0, explicit));
    }
    const env = process.env.RUM_SAMPLE_RATE;
    if (env !== undefined && env !== '') {
      const parsed = Number(env);
      if (Number.isFinite(parsed)) {
        return Math.min(1, Math.max(0, parsed));
      }
    }
    return 1;
  }

  /**
   * Ingest a batch of RUM events.
   *
   * - Validates each event (type, timestamp, numeric fields).
   * - Honors the client `sampled` flag and enforces the configured sample rate.
   * - Derives geo (country/region) from request IP or client hints.
   * - Parses device segmentation (device_type, browser, os) from user-agent.
   * - Bulk-inserts accepted events into `rum_events`.
   * - Records batch size and processing time to `overhead`.
   */
  async ingestBatch(
    events: RumEventInput[],
    context: IngestContext = {},
  ): Promise<IngestResult> {
    const startedAt = process.hrtime.bigint();
    const result: IngestResult = {
      received: Array.isArray(events) ? events.length : 0,
      accepted: 0,
      rejected: 0,
      sampled: 0,
      errors: [],
    };

    if (!Array.isArray(events) || events.length === 0) {
      this.overhead.record(0, RumService.elapsedMs(startedAt));
      return result;
    }

    if (events.length > this.maxBatchSize) {
      result.errors.push(
        `Batch size ${events.length} exceeds maximum ${this.maxBatchSize}`,
      );
      result.rejected = events.length;
      this.overhead.record(events.length, RumService.elapsedMs(startedAt));
      return result;
    }

    const now = Date.now();
    const geo = RumService.deriveGeo(context);
    const device = RumService.parseUserAgent(context.userAgent);

    const rows: Array<Record<string, unknown>> = [];

    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      const validationError = RumService.validateEvent(event, now, this.maxEventAgeMs);
      if (validationError) {
        result.rejected += 1;
        if (result.errors.length < 20) {
          result.errors.push(`event[${i}]: ${validationError}`);
        }
        continue;
      }

      // Sampling: honor client flag first, then enforce server-side rate.
      if (event.sampled === false) {
        result.sampled += 1;
        continue;
      }
      if (this.sampleRate < 1 && !RumService.passesSample(event, this.sampleRate)) {
        result.sampled += 1;
        continue;
      }

      const ts = typeof event.timestamp === 'number' ? event.timestamp : now;

      rows.push({
        event_id: event.eventId ?? null,
        event_type: event.type,
        page: event.page ?? null,
        session_id: event.sessionId ?? null,
        user_id: event.userId ?? null,
        occurred_at: new Date(ts),
        metric: event.metric ?? null,
        value: typeof event.value === 'number' ? event.value : null,
        duration_ms: typeof event.durationMs === 'number' ? event.durationMs : null,
        status_code: typeof event.statusCode === 'number' ? event.statusCode : null,
        url: event.url ?? null,
        resource_type: event.resourceType ?? null,
        error_message: event.errorMessage ?? null,
        error_stack: event.errorStack ?? null,
        error_name: event.errorName ?? null,
        unhandled: event.unhandled === true,
        attributes: event.attributes ? JSON.stringify(event.attributes) : null,
        country: (event.country ?? geo.country ?? null)?.toUpperCase() ?? null,
        region: event.region ?? geo.region ?? null,
        city: event.city ?? geo.city ?? null,
        device_type: event.deviceType ?? device.deviceType ?? null,
        browser: event.browser ?? device.browser ?? null,
        os: event.os ?? device.os ?? null,
        sampled: true,
      });
    }

    if (rows.length > 0) {
      try {
        await this.bulkInsert(rows);
        result.accepted = rows.length;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(`[rum] bulk insert failed: ${message}`);
        result.errors.push(`bulk insert failed: ${message}`);
        result.rejected += rows.length;
      }
    }

    const processingMs = RumService.elapsedMs(startedAt);
    this.overhead.record(events.length, processingMs);
    return result;
  }

  private async bulkInsert(rows: Array<Record<string, unknown>>): Promise<void> {
    const columns = [
      'event_id',
      'event_type',
      'page',
      'session_id',
      'user_id',
      'occurred_at',
      'metric',
      'value',
      'duration_ms',
      'status_code',
      'url',
      'resource_type',
      'error_message',
      'error_stack',
      'error_name',
      'unhandled',
      'attributes',
      'country',
      'region',
      'city',
      'device_type',
      'browser',
      'os',
      'sampled',
    ];

    const values: unknown[] = [];
    const placeholders: string[] = [];

    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      const base = r * columns.length;
      const tuple: string[] = [];
      for (let c = 0; c < columns.length; c += 1) {
        values.push(row[columns[c]]);
        tuple.push(`$${base + c + 1}`);
      }
      placeholders.push(`(${tuple.join(', ')})`);
    }

    const sql = `
      INSERT INTO rum_events (${columns.join(', ')})
      VALUES ${placeholders.join(', ')}
    `;

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql, values);
      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // ---------------------------------------------------------------------------
  // Analytics
  // ---------------------------------------------------------------------------

  /**
   * Core Web Vitals percentiles (LCP p75, FID p75, CLS p75) plus supporting
   * metrics, segmentable by country, region, device_type, browser and date range.
   */
  async getVitalsSummary(filter: SegmentFilter = {}): Promise<VitalsSummary> {
    const { where, params } = this.buildWhere(filter, { eventTypes: ['web_vital'] });

    const sql = `
      SELECT
        metric,
        COUNT(*)::int AS count,
        AVG(value) AS avg,
        PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY value) AS p50,
        PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY value) AS p75,
        PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY value) AS p90,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY value) AS p95,
        PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY value) AS p99
      FROM rum_events
      ${where}
      GROUP BY metric
    `;

    const { rows } = await this.pool.query(sql, params);
    const byMetric = new Map<string, PercentileStats>();
    let sampleCount = 0;

    for (const row of rows) {
      const metric = String(row.metric ?? '').toUpperCase();
      const stats: PercentileStats = {
        p50: RumService.toNumber(row.p50),
        p75: RumService.toNumber(row.p75),
        p90: RumService.toNumber(row.p90),
        p95: RumService.toNumber(row.p95),
        p99: RumService.toNumber(row.p99),
        avg: RumService.toNumber(row.avg),
        count: Number(row.count) || 0,
      };
      byMetric.set(metric, stats);
      sampleCount += stats.count;
    }

    const empty: PercentileStats = {
      p50: null,
      p75: null,
      p90: null,
      p95: null,
      p99: null,
      avg: null,
      count: 0,
    };

    return {
      lcp: byMetric.get('LCP') ?? empty,
      fid: byMetric.get('FID') ?? empty,
      cls: byMetric.get('CLS') ?? empty,
      ttfb: byMetric.get('TTFB') ?? empty,
      fcp: byMetric.get('FCP') ?? empty,
      inp: byMetric.get('INP') ?? empty,
      sampleCount,
    };
  }

  /**
   * Page load timing percentiles (TTFB, DOMContentLoaded, load event, first paint).
   */
  async getPageLoadSummary(filter: SegmentFilter = {}): Promise<PageLoadSummary> {
    const { where, params } = this.buildWhere(filter, { eventTypes: ['page_load'] });

    const sql = `
      SELECT
        metric,
        COUNT(*)::int AS count,
        AVG(value) AS avg,
        PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY value) AS p50,
        PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY value) AS p75,
        PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY value) AS p90,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY value) AS p95,
        PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY value) AS p99
      FROM rum_events
      ${where}
      GROUP BY metric
    `;

    const { rows } = await this.pool.query(sql, params);
    const byMetric = new Map<string, PercentileStats>();
    let sampleCount = 0;

    for (const row of rows) {
      const metric = String(row.metric ?? '').toUpperCase();
      const stats: PercentileStats = {
        p50: RumService.toNumber(row.p50),
        p75: RumService.toNumber(row.p75),
        p90: RumService.toNumber(row.p90),
        p95: RumService.toNumber(row.p95),
        p99: RumService.toNumber(row.p99),
        avg: RumService.toNumber(row.avg),
        count: Number(row.count) || 0,
      };
      byMetric.set(metric, stats);
      sampleCount += stats.count;
    }

    const empty: PercentileStats = {
      p50: null,
      p75: null,
      p90: null,
      p95: null,
      p99: null,
      avg: null,
      count: 0,
    };

    return {
      ttfb: byMetric.get('TTFB') ?? empty,
      domContentLoaded: byMetric.get('DOM_CONTENT_LOADED') ?? empty,
      loadEvent: byMetric.get('LOAD') ?? empty,
      firstPaint: byMetric.get('FIRST_PAINT') ?? empty,
      sampleCount,
    };
  }

  /**
   * JavaScript error counts and rates, with top errors and per-page breakdown.
   */
  async getErrorSummary(filter: SegmentFilter = {}): Promise<ErrorSummary> {
    const errorWhere = this.buildWhere(filter, { eventTypes: ['js_error'] });
    const pageViewWhere = this.buildWhere(filter, { eventTypes: ['page_load'] });

    const [errorRows, pageViewRows, topErrorRows, byPageRows] = await Promise.all([
      this.pool.query(
        `
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE unhandled = true)::int AS unhandled
        FROM rum_events
        ${errorWhere.where}
        `,
        errorWhere.params,
      ),
      this.pool.query(
        `
        SELECT COUNT(DISTINCT COALESCE(session_id, event_id::text))::int AS page_views
        FROM rum_events
        ${pageViewWhere.where}
        `,
        pageViewWhere.params,
      ),
      this.pool.query(
        `
        SELECT
          COALESCE(error_message, 'unknown') AS message,
          error_name AS name,
          COUNT(*)::int AS count
        FROM rum_events
        ${errorWhere.where}
        GROUP BY COALESCE(error_message, 'unknown'), error_name
        ORDER BY count DESC
        LIMIT 10
        `,
        errorWhere.params,
      ),
      this.pool.query(
        `
        SELECT page, COUNT(*)::int AS count
        FROM rum_events
        ${errorWhere.where}
        GROUP BY page
        ORDER BY count DESC
        LIMIT 20
        `,
        errorWhere.params,
      ),
    ]);

    const totalErrors = Number(errorRows.rows[0]?.total ?? 0);
    const unhandledErrors = Number(errorRows.rows[0]?.unhandled ?? 0);
    const pageViews = Number(pageViewRows.rows[0]?.page_views ?? 0);

    return {
      totalErrors,
      unhandledErrors,
      pageViews,
      errorRate: pageViews > 0 ? totalErrors / pageViews : 0,
      topErrors: topErrorRows.rows.map((r) => ({
        message: String(r.message),
        name: r.name ? String(r.name) : null,
        count: Number(r.count) || 0,
      })),
      byPage: byPageRows.rows.map((r) => ({
        page: r.page ? String(r.page) : null,
        count: Number(r.count) || 0,
      })),
    };
  }

  /**
   * Client-observed API request latency percentiles, overall and per endpoint.
   */
  async getApiLatencySummary(filter: SegmentFilter = {}): Promise<ApiLatencySummary> {
    const { where, params } = this.buildWhere(filter, { eventTypes: ['api_request'] });

    const [overallRes, byEndpointRes] = await Promise.all([
      this.pool.query(
        `
        SELECT
          COUNT(*)::int AS count,
          AVG(duration_ms) AS avg,
          PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50,
          PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75,
          PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95,
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99
        FROM rum_events
        ${where}
        AND duration_ms IS NOT NULL
        `,
        params,
      ),
      this.pool.query(
        `
        SELECT
          COALESCE(url, 'unknown') AS url,
          COUNT(*)::int AS count,
          AVG(duration_ms) AS avg,
          PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50,
          PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75,
          PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95,
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99,
          COUNT(*) FILTER (WHERE status_code >= 400)::int AS error_count
        FROM rum_events
        ${where}
        AND duration_ms IS NOT NULL
        GROUP BY COALESCE(url, 'unknown')
        ORDER BY count DESC
        LIMIT 50
        `,
        params,
      ),
    ]);

    const overallRow = overallRes.rows[0] ?? {};
    const overall: PercentileStats = {
      p50: RumService.toNumber(overallRow.p50),
      p75: RumService.toNumber(overallRow.p75),
      p90: RumService.toNumber(overallRow.p90),
      p95: RumService.toNumber(overallRow.p95),
      p99: RumService.toNumber(overallRow.p99),
      avg: RumService.toNumber(overallRow.avg),
      count: Number(overallRow.count) || 0,
    };

    const byEndpoint = byEndpointRes.rows.map((r) => {
      const count = Number(r.count) || 0;
      const errorCount = Number(r.error_count) || 0;
      return {
        url: String(r.url),
        stats: {
          p50: RumService.toNumber(r.p50),
          p75: RumService.toNumber(r.p75),
          p90: RumService.toNumber(r.p90),
          p95: RumService.toNumber(r.p95),
          p99: RumService.toNumber(r.p99),
          avg: RumService.toNumber(r.avg),
          count,
        },
        errorCount,
        errorRate: count > 0 ? errorCount / count : 0,
      };
    });

    return {
      overall,
      byEndpoint,
      sampleCount: overall.count,
    };
  }

  /**
   * Resource loading statistics grouped by resource type, plus slowest resources.
   */
  async getResourceSummary(filter: SegmentFilter = {}): Promise<ResourceSummary> {
    const { where, params } = this.buildWhere(filter, { eventTypes: ['resource'] });

    const [byTypeRes, slowestRes] = await Promise.all([
      this.pool.query(
        `
        SELECT
          COALESCE(resource_type, 'unknown') AS resource_type,
          COUNT(*)::int AS count,
          AVG(duration_ms) AS avg,
          PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50,
          PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75,
          PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95,
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99
        FROM rum_events
        ${where}
        AND duration_ms IS NOT NULL
        GROUP BY COALESCE(resource_type, 'unknown')
        ORDER BY count DESC
        `,
        params,
      ),
      this.pool.query(
        `
        SELECT url, resource_type, duration_ms
        FROM rum_events
        ${where}
        AND duration_ms IS NOT NULL
        ORDER BY duration_ms DESC
        LIMIT 20
        `,
        params,
      ),
    ]);

    const byType = byTypeRes.rows.map((r) => ({
      resourceType: String(r.resource_type),
      count: Number(r.count) || 0,
      stats: {
        p50: RumService.toNumber(r.p50),
        p75: RumService.toNumber(r.p75),
        p90: RumService.toNumber(r.p90),
        p95: RumService.toNumber(r.p95),
        p99: RumService.toNumber(r.p99),
        avg: RumService.toNumber(r.avg),
        count: Number(r.count) || 0,
      },
      totalBytes: null,
    }));

    const slowest = slowestRes.rows.map((r) => ({
      url: String(r.url ?? 'unknown'),
      resourceType: r.resource_type ? String(r.resource_type) : null,
      durationMs: Number(r.duration_ms) || 0,
    }));

    const totalResources = byType.reduce((sum, r) => sum + r.count, 0);

    return { totalResources, byType, slowest };
  }

  /**
   * Segmented breakdown of key metrics by a single dimension
   * (country, region, device_type, browser, os), optionally filtered.
   */
  async getSegmentedBreakdown(
    dimension: SegmentedBreakdown['dimension'],
    filter: SegmentFilter = {},
  ): Promise<SegmentedBreakdown> {
    const column = RumService.resolveDimensionColumn(dimension);
    const { where, params } = this.buildWhere(filter, {});

    const sql = `
      SELECT
        COALESCE(${column}, 'unknown') AS segment,
        COUNT(*) FILTER (WHERE event_type = 'page_load')::int AS page_views,
        PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY value)
          FILTER (WHERE event_type = 'web_vital' AND UPPER(metric) = 'LCP') AS lcp_p75,
        PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY value)
          FILTER (WHERE event_type = 'web_vital' AND UPPER(metric) = 'FID') AS fid_p75,
        PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY value)
          FILTER (WHERE event_type = 'web_vital' AND UPPER(metric) = 'CLS') AS cls_p75,
        PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY duration_ms)
          FILTER (WHERE event_type = 'api_request') AS api_latency_p75,
        COUNT(*) FILTER (WHERE event_type = 'js_error')::int AS error_count
      FROM rum_events
      ${where}
      GROUP BY COALESCE(${column}, 'unknown')
      ORDER BY page_views DESC
      LIMIT 100
    `;

    const { rows } = await this.pool.query(sql, params);

    return {
      dimension,
      rows: rows.map((r) => {
        const pageViews = Number(r.page_views) || 0;
        const errorCount = Number(r.error_count) || 0;
        return {
          segment: String(r.segment),
          pageViews,
          lcpP75: RumService.toNumber(r.lcp_p75),
          fidP75: RumService.toNumber(r.fid_p75),
          clsP75: RumService.toNumber(r.cls_p75),
          errorRate: pageViews > 0 ? errorCount / pageViews : 0,
          apiLatencyP75: RumService.toNumber(r.api_latency_p75),
        };
      }),
    };
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private buildWhere(
    filter: SegmentFilter,
    opts: { eventTypes?: string[] },
  ): { where: string; params: unknown[] } {
    const clauses: string[] = [];
    const params: unknown[] = [];

    const add = (clause: string, value: unknown): void => {
      params.push(value);
      clauses.push(clause.replace('?', `$${params.length}`));
    };

    if (opts.eventTypes && opts.eventTypes.length > 0) {
      const placeholders = opts.eventTypes.map((t) => {
        params.push(t);
        return `$${params.length}`;
      });
      clauses.push(`event_type IN (${placeholders.join(', ')})`);
    }

    if (filter.country) add('country = ?', filter.country.toUpperCase());
    if (filter.region) add('region = ?', filter.region);
    if (filter.deviceType) add('device_type = ?', filter.deviceType);
    if (filter.browser) add('browser = ?', filter.browser);
    if (filter.os) add('os = ?', filter.os);
    if (filter.page) add('page = ?', filter.page);

    const from = RumService.toDate(filter.from);
    if (from) add('occurred_at >= ?', from);

    const to = RumService.toDate(filter.to);
    if (to) add('occurred_at <= ?', to);

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    return { where, params };
  }

  private static resolveDimensionColumn(
    dimension: SegmentedBreakdown['dimension'],
  ): string {
    switch (dimension) {
      case 'country':
        return 'country';
      case 'region':
        return 'region';
      case 'device_type':
        return 'device_type';
      case 'browser':
        return 'browser';
      case 'os':
        return 'os';
      default:
        return 'country';
    }
  }

  private static validateEvent(
    event: RumEventInput,
    now: number,
    maxAgeMs: number,
  ): string | null {
    if (!event || typeof event !== 'object') return 'event must be an object';
    if (typeof event.type !== 'string' || event.type.length === 0) {
      return 'missing event type';
    }
    if (!VALID_EVENT_TYPES.has(event.type)) {
      return `unknown event type "${event.type}"`;
    }
    if (event.timestamp !== undefined) {
      if (typeof event.timestamp !== 'number' || !Number.isFinite(event.timestamp)) {
        return 'invalid timestamp';
      }
      if (event.timestamp > now + 5 * 60 * 1000) {
        return 'timestamp too far in the future';
      }
      if (now - event.timestamp > maxAgeMs) {
        return 'timestamp too old';
      }
    }
    if (event.value !== undefined && (typeof event.value !== 'number' || !Number.isFinite(event.value))) {
      return 'invalid value';
    }
    if (
      event.durationMs !== undefined &&
      (typeof event.durationMs !== 'number' || !Number.isFinite(event.durationMs) || event.durationMs < 0)
    ) {
      return 'invalid durationMs';
    }
    if (event.type === 'web_vital' && (typeof event.metric !== 'string' || event.metric.length === 0)) {
      return 'web_vital requires metric';
    }
    if (event.type === 'js_error' && !event.errorMessage) {
      return 'js_error requires errorMessage';
    }
    return null;
  }

  private static passesSample(event: RumEventInput, rate: number): boolean {
    // Deterministic hash-based sampling so retries of the same event are consistent.
    const key = event.eventId ?? `${event.sessionId ?? ''}:${event.timestamp ?? ''}:${event.type}`;
    const hash = createHash('sha1').update(key).digest();
    const bucket = hash.readUInt32BE(0) / 0xffffffff;
    return bucket < rate;
  }

  private static deriveGeo(context: IngestContext): {
    country: string | null;
    region: string | null;
    city: string | null;
  } {
    const country = context.country ? context.country.toUpperCase() : null;
    const region = context.region ?? null;
    const city = context.city ?? null;

    if (country || region || city) {
      return { country, region, city };
    }

    // No client hints: attempt a lightweight IP-based derivation.
    // Full GeoIP lookup is delegated to an upstream middleware that populates
    // context.country/region; here we only normalize private/local IPs away.
    const ip = context.ip;
    if (!ip || RumService.isPrivateIp(ip)) {
      return { country: null, region: null, city: null };
    }
    return { country: null, region: null, city: null };
  }

  private static isPrivateIp(ip: string): boolean {
    if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.')) return true;
    if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
    if (ip.startsWith('172.')) {
      const second = Number(ip.split('.')[1]);
      if (second >= 16 && second <= 31) return true;
    }
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
    return false;
  }

  private static parseUserAgent(ua?: string): {
    deviceType: string | null;
    browser: string | null;
    os: string | null;
  } {
    if (!ua) return { deviceType: null, browser: null, os: null };

    const lower = ua.toLowerCase();

    let deviceType = 'desktop';
    if (/ipad|tablet|playbook|silk/.test(lower)) {
      deviceType = 'table