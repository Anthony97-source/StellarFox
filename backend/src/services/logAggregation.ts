import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface RawLogEntry {
  timestamp: string | number | Date;
  level?: string;
  message: string;
  service?: string;
  requestId?: string;
  correlationId?: string;
  userId?: string;
  ip?: string;
  statusCode?: number;
  durationMs?: number;
  method?: string;
  path?: string;
  metadata?: Record<string, unknown>;
}

export interface NormalizedLogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  message: string;
  normalizedMessage: string;
  template: string;
  templateId: string;
  service: string;
  requestId?: string;
  correlationId?: string;
  userId?: string;
  ip?: string;
  statusCode?: number;
  durationMs?: number;
  method?: string;
  path?: string;
  metadata: Record<string, unknown>;
}

export type InsightCategory =
  | 'error_pattern'
  | 'performance_bottleneck'
  | 'security_anomaly';

export type InsightSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface LogCluster {
  templateId: string;
  template: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
  levels: Record<LogLevel, number>;
  services: Record<string, number>;
  sampleMessages: string[];
  entryIds: string[];
}

export interface RootCauseSuggestion {
  summary: string;
  confidence: number; // 0..1
  evidence: string[];
  relatedRequestIds: string[];
  relatedCorrelationIds: string[];
  affectedServices: string[];
}

export interface Recommendation {
  id: string;
  title: string;
  description: string;
  priority: number; // higher = more urgent
  category: InsightCategory;
  effort: 'low' | 'medium' | 'high';
  impact: 'low' | 'medium' | 'high';
  actions: string[];
}

export interface LogInsight {
  id: string;
  category: InsightCategory;
  severity: InsightSeverity;
  title: string;
  description: string;
  templateId: string;
  template: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
  score: number;
  services: string[];
  affectedRequestIds: string[];
  affectedCorrelationIds: string[];
  rootCause?: RootCauseSuggestion;
  recommendations: Recommendation[];
  createdAt: number;
}

export interface LogAnalysisResult {
  runId: string;
  startedAt: number;
  finishedAt: number;
  totalEntries: number;
  normalizedEntries: number;
  clusterCount: number;
  insights: LogInsight[];
  recommendations: Recommendation[];
  clusters: LogCluster[];
}

export interface LogAnalysisOptions {
  /** Minimum cluster size to be considered for insight generation. */
  minClusterSize?: number;
  /** Maximum number of insights to return. */
  maxInsights?: number;
  /** Maximum number of recommendations to return. */
  maxRecommendations?: number;
  /** Time window in ms used for rate-based anomaly detection. */
  rateWindowMs?: number;
  /** Threshold for slow requests (ms) to flag as performance bottleneck. */
  slowRequestThresholdMs?: number;
  /** Optional service filter. */
  service?: string;
  /** Optional level filter. */
  minLevel?: LogLevel;
}

// ---------------------------------------------------------------------------
// Constants & helpers
// ---------------------------------------------------------------------------

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  fatal: 4,
};

const DEFAULT_OPTIONS: Required<
  Pick<
    LogAnalysisOptions,
    | 'minClusterSize'
    | 'maxInsights'
    | 'maxRecommendations'
    | 'rateWindowMs'
    | 'slowRequestThresholdMs'
  >
> = {
  minClusterSize: 3,
  maxInsights: 50,
  maxRecommendations: 25,
  rateWindowMs: 60_000,
  slowRequestThresholdMs: 1_000,
};

const SECURITY_PATTERNS: Array<{ name: string; regex: RegExp; weight: number }> = [
  { name: 'sql_injection', regex: /\b(union\s+select|or\s+1\s*=\s*1|drop\s+table|;\s*--)/i, weight: 0.9 },
  { name: 'xss_attempt', regex: /<script\b|javascript:|onerror\s*=/i, weight: 0.85 },
  { name: 'path_traversal', regex: /(\.\.\/|\.\.\\|%2e%2e%2f)/i, weight: 0.8 },
  { name: 'auth_failure', regex: /\b(unauthorized|authentication failed|invalid (token|credentials|password)|access denied)\b/i, weight: 0.7 },
  { name: 'brute_force', regex: /\b(too many (failed )?(login )?attempts|rate limit exceeded|account locked)\b/i, weight: 0.75 },
  { name: 'privilege_escalation', regex: /\b(privilege escalation|sudo|root access|admin bypass)\b/i, weight: 0.85 },
  { name: 'sensitive_data_exposure', regex: /\b(password|secret|api[_-]?key|private[_-]?key|token)\s*[:=]/i, weight: 0.8 },
  { name: 'suspicious_ip', regex: /\b(blocked ip|blacklisted|malicious request|bot detected)\b/i, weight: 0.65 },
];

const PERFORMANCE_PATTERNS: Array<{ name: string; regex: RegExp; weight: number }> = [
  { name: 'timeout', regex: /\b(timeout|timed out|deadline exceeded)\b/i, weight: 0.9 },
  { name: 'slow_query', regex: /\b(slow query|query took|long running query)\b/i, weight: 0.8 },
  { name: 'connection_pool', regex: /\b(connection pool (exhausted|timeout)|too many connections)\b/i, weight: 0.85 },
  { name: 'memory_pressure', regex: /\b(out of memory|oom|heap limit|memory limit)\b/i, weight: 0.9 },
  { name: 'cpu_saturation', regex: /\b(cpu (usage|load) (high|critical)|event loop lag)\b/i, weight: 0.75 },
  { name: 'gc_pause', regex: /\b(gc pause|garbage collection pause)\b/i, weight: 0.6 },
  { name: 'retry_storm', regex: /\b(retrying|retry attempt|backoff)\b/i, weight: 0.55 },
];

const ERROR_PATTERNS: Array<{ name: string; regex: RegExp; weight: number }> = [
  { name: 'null_reference', regex: /\b(cannot read propert(y|ies) of (null|undefined)|null pointer|nil pointer)\b/i, weight: 0.8 },
  { name: 'connection_refused', regex: /\b(connection refused|econnrefused|connection reset)\b/i, weight: 0.85 },
  { name: 'unhandled_exception', regex: /\b(unhandled (promise )?rejection|uncaught exception|unhandled exception)\b/i, weight: 0.9 },
  { name: 'validation_error', regex: /\b(validation (error|failed)|invalid (input|payload|request))\b/i, weight: 0.5 },
  { name: 'dependency_failure', regex: /\b(upstream (error|failure)|service unavailable|dependency (failed|unavailable))\b/i, weight: 0.8 },
  { name: 'disk_io', regex: /\b(disk full|no space left|i\/o error|read-only file system)\b/i, weight: 0.9 },
  { name: 'serialization', regex: /\b(json parse|deserializ|malformed (json|xml)|unexpected token)\b/i, weight: 0.6 },
];

const UUID_REGEX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const HEX_REGEX = /\b[0-9a-f]{16,}\b/gi;
const NUMBER_REGEX = /\b\d+(?:\.\d+)?\b/g;
const IP_REGEX = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
const EMAIL_REGEX = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const URL_REGEX = /https?:\/\/[^\s"']+/gi;
const QUOTED_REGEX = /(['"`])(?:(?!\1).)*\1/g;
const PATH_REGEX = /(?:^|\s)(\/[\w\-./{}:]+)/g;

function toTimestamp(value: string | number | Date): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

function normalizeLevel(level?: string): LogLevel {
  const l = (level || 'info').toLowerCase();
  if (l === 'debug' || l === 'trace' || l === 'verbose') return 'debug';
  if (l === 'warn' || l === 'warning') return 'warn';
  if (l === 'error' || l === 'err') return 'error';
  if (l === 'fatal' || l === 'critical' || l === 'crit') return 'fatal';
  return 'info';
}

function hashString(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalize a raw log message by replacing volatile tokens (ids, numbers,
 * timestamps, urls, emails, quoted values) with stable placeholders.
 */
export function normalizeMessage(message: string): string {
  let out = message.trim();
  out = out.replace(UUID_REGEX, '<uuid>');
  out = out.replace(EMAIL_REGEX, '<email>');
  out = out.replace(URL_REGEX, '<url>');
  out = out.replace(IP_REGEX, '<ip>');
  out = out.replace(HEX_REGEX, '<hex>');
  out = out.replace(QUOTED_REGEX, '<str>');
  out = out.replace(PATH_REGEX, (_m, p: string) => ` ${p.replace(/\/\d+/g, '/<id>')}`);
  out = out.replace(NUMBER_REGEX, '<num>');
  out = out.replace(/\s+/g, ' ');
  return out;
}

/**
 * Extract a template from a normalized message by collapsing repeated
 * placeholder runs and trimming trailing punctuation.
 */
export function extractTemplate(normalizedMessage: string): string {
  let template = normalizedMessage
    .replace(/(<num>\s*){2,}/g, '<num> ')
    .replace(/(<str>\s*){2,}/g, '<str> ')
    .replace(/(<uuid>\s*){2,}/g, '<uuid> ')
    .replace(/\s+/g, ' ')
    .trim();
  if (template.length > 240) {
    template = template.slice(0, 237) + '...';
  }
  return template;
}

export function normalizeLogEntry(raw: RawLogEntry, index = 0): NormalizedLogEntry {
  const message = String(raw.message ?? '').trim();
  const normalizedMessage = normalizeMessage(message);
  const template = extractTemplate(normalizedMessage);
  const templateId = hashString(template);
  return {
    id: `${templateId}-${index}-${randomUUID().slice(0, 8)}`,
    timestamp: toTimestamp(raw.timestamp),
    level: normalizeLevel(raw.level),
    message,
    normalizedMessage,
    template,
    templateId,
    service: raw.service || 'unknown',
    requestId: raw.requestId,
    correlationId: raw.correlationId,
    userId: raw.userId,
    ip: raw.ip,
    statusCode: raw.statusCode,
    durationMs: raw.durationMs,
    method: raw.method,
    path: raw.path,
    metadata: raw.metadata ? { ...raw.metadata } : {},
  };
}

// ---------------------------------------------------------------------------
// Clustering
// ---------------------------------------------------------------------------

export function clusterEntries(entries: NormalizedLogEntry[]): LogCluster[] {
  const map = new Map<string, LogCluster>();
  for (const entry of entries) {
    let cluster = map.get(entry.templateId);
    if (!cluster) {
      cluster = {
        templateId: entry.templateId,
        template: entry.template,
        count: 0,
        firstSeen: entry.timestamp,
        lastSeen: entry.timestamp,
        levels: { debug: 0, info: 0, warn: 0, error: 0, fatal: 0 },
        services: {},
        sampleMessages: [],
        entryIds: [],
      };
      map.set(entry.templateId, cluster);
    }
    cluster.count += 1;
    cluster.firstSeen = Math.min(cluster.firstSeen, entry.timestamp);
    cluster.lastSeen = Math.max(cluster.lastSeen, entry.timestamp);
    cluster.levels[entry.level] += 1;
    cluster.services[entry.service] = (cluster.services[entry.service] || 0) + 1;
    cluster.entryIds.push(entry.id);
    if (cluster.sampleMessages.length < 5 && !cluster.sampleMessages.includes(entry.message)) {
      cluster.sampleMessages.push(entry.message);
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

interface PatternMatch {
  name: string;
  weight: number;
}

function matchPatterns(
  text: string,
  patterns: Array<{ name: string; regex: RegExp; weight: number }>,
): PatternMatch[] {
  const matches: PatternMatch[] = [];
  for (const p of patterns) {
    if (p.regex.test(text)) {
      matches.push({ name: p.name, weight: p.weight });
    }
  }
  return matches;
}

function severityFromScore(score: number): InsightSeverity {
  if (score >= 0.85) return 'critical';
  if (score >= 0.65) return 'high';
  if (score >= 0.4) return 'medium';
  return 'low';
}

function classifyCluster(
  cluster: LogCluster,
  entries: NormalizedLogEntry[],
  options: Required<LogAnalysisOptions>,
): LogInsight | null {
  const clusterEntries = entries.filter((e) => e.templateId === cluster.templateId);
  const text = [cluster.template, ...cluster.sampleMessages].join('\n');

  const errorMatches = matchPatterns(text, ERROR_PATTERNS);
  const perfMatches = matchPatterns(text, PERFORMANCE_PATTERNS);
  const secMatches = matchPatterns(text, SECURITY_PATTERNS);

  const errorLevelCount = cluster.levels.error + cluster.levels.fatal;
  const errorRatio = cluster.count > 0 ? errorLevelCount / cluster.count : 0;

  const durations = clusterEntries
    .map((e) => e.durationMs)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d));
  const avgDuration =
    durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
  const maxDuration = durations.length > 0 ? Math.max(...durations) : 0;

  const statusCodes = clusterEntries
    .map((e) => e.statusCode)
    .filter((s): s is number => typeof s === 'number');
  const has5xx = statusCodes.some((s) => s >= 500);
  const has4xx = statusCodes.some((s) => s >= 400 && s < 500);

  // Rate calculation for burst detection.
  const span = Math.max(cluster.lastSeen - cluster.firstSeen, 1);
  const windows = Math.max(1, Math.ceil(span / options.rateWindowMs));
  const ratePerWindow = cluster.count / windows;

  // --- Security anomaly classification ---
  if (secMatches.length > 0) {
    const maxWeight = Math.max(...secMatches.map((m) => m.weight));
    const score = Math.min(1, maxWeight + Math.min(0.15, cluster.count / 100));
    const names = secMatches.map((m) => m.name);
    return buildInsight({
      category: 'security_anomaly',
      severity: severityFromScore(score),
      title: `Security anomaly: ${names[0].replace(/_/g, ' ')}`,
      description:
        `Detected ${cluster.count} occurrence(s) matching security pattern(s): ${names.join(', ')}. ` +
        `Affected services: ${Object.keys(cluster.services).join(', ')}.`,
      cluster,
      entries: clusterEntries,
      score,
      recommendations: buildSecurityRecommendations(names, cluster),
    });
  }

  // --- Performance bottleneck classification ---
  const perfScoreBase = perfMatches.length > 0 ? Math.max(...perfMatches.map((m) => m.weight)) : 0;
  const slowRatio =
    durations.length > 0
      ? durations.filter((d) => d >= options.slowRequestThresholdMs).length / durations.length
      : 0;
  const perfScore = Math.min(
    1,
    perfScoreBase +
      (slowRatio > 0.5 ? 0.3 : slowRatio > 0.2 ? 0.15 : 0) +
      (avgDuration >= options.slowRequestThresholdMs ? 0.2 : 0) +
      (has5xx ? 0.1 : 0),
  );

  if (perfMatches.length > 0 || perfScore >= 0.5) {
    const names = perfMatches.map((m) => m.name);
    const title = names.length > 0
      ? `Performance bottleneck: ${names[0].replace(/_/g, ' ')}`
      : 'Performance bottleneck: slow requests';
    const descriptionParts = [
      `Observed ${cluster.count} occurrence(s)`,
      avgDuration > 0 ? `avg duration ${Math.round(avgDuration)}ms` : null,
      maxDuration > 0 ? `max duration ${Math.round(maxDuration)}ms` : null,
      slowRatio > 0 ? `${Math.round(slowRatio * 100)}% above ${options.slowRequestThresholdMs}ms threshold` : null,
      names.length > 0 ? `patterns: ${names.join(', ')}` : null,
    ].filter(Boolean);
    return buildInsight({
      category: 'performance_bottleneck',
      severity: severityFromScore(perfScore),
      title,
      description: descriptionParts.join('; ') + '.',
      cluster,
      entries: clusterEntries,
      score: perfScore,
      recommendations: buildPerformanceRecommendations(names, cluster, avgDuration),
    });
  }

  // --- Error pattern classification ---
  const errorScoreBase = errorMatches.length > 0 ? Math.max(...errorMatches.map((m) => m.weight)) : 0;
  const burstBoost = ratePerWindow >= 10 ? 0.2 : ratePerWindow >= 5 ? 0.1 : 0;
  const errorScore = Math.min(
    1,
    errorScoreBase + errorRatio * 0.4 + (has5xx ? 0.15 : 0) + burstBoost,
  );

  if (errorMatches.length > 0 || errorRatio >= 0.5 || has5xx) {
    const names = errorMatches.map((m) => m.name);
    const title = names.length > 0
      ? `Error pattern: ${names[0].replace(/_/g, ' ')}`
      : 'Error pattern: elevated error rate';
    const descriptionParts = [
      `Observed ${cluster.count} occurrence(s)`,
      `${Math.round(errorRatio * 100)}% at error/fatal level`,
      has5xx ? 'includes 5xx responses' : null,
      has4xx ? 'includes 4xx responses' : null,
      names.length > 0 ? `patterns: ${names.join(', ')}` : null,
    ].filter(Boolean);
    return buildInsight({
      category: 'error_pattern',
      severity: severityFromScore(errorScore),
      title,
      description: descriptionParts.join('; ') + '.',
      cluster,
      entries: clusterEntries,
      score: errorScore,
      recommendations: buildErrorRecommendations(names, cluster),
    });
  }

  return null;
}

// ---------------------------------------------------------------------------
// Root cause correlation
// ---------------------------------------------------------------------------

function correlateRootCause(
  cluster: LogCluster,
  entries: NormalizedLogEntry[],
  allEntries: NormalizedLogEntry[],
): RootCauseSuggestion | undefined {
  const clusterEntries = entries.filter((e) => e.templateId === cluster.templateId);
  const requestIds = new Set<string>();
  const correlationIds = new Set<string>();
  const services = new Set<string>();

  for (const e of clusterEntries) {
    if (e.requestId) requestIds.add(e.requestId);
    if (e.correlationId) correlationIds.add(e.correlationId);
    services.add(e.service);
  }

  if (requestIds.size === 0 && correlationIds.size === 0) {
    return undefined;
  }

  // Find related entries sharing requestId or correlationId.
  const related = allEntries.filter(
    (e) =>
      e.templateId !== cluster.templateId &&
      ((e.requestId && requestIds.has(e.requestId)) ||
        (e.correlationId && correlationIds.has(e.correlationId))),
  );

  if (related.length === 0) {
    return undefined;
  }

  // Group related entries by template to find the most likely upstream cause.
  const relatedByTemplate = new Map<string, { template: string; count: number; levels: LogLevel[] }>();
  for (const e of related) {
    let group = relatedByTemplate.get(e.templateId);
    if (!group) {
      group = { template: e.template, count: 0, levels: [] };
      relatedByTemplate.set(e.templateId, group);
    }
    group.count += 1;
    group.levels.push(e.level);
  }

  const ranked = Array.from(relatedByTemplate.values()).sort((a, b) => {
    const aErr = a.levels.filter((l) => l === 'error' || l === 'fatal').length;
    const bErr = b.levels.filter((l) => l === 'error' || l === 'fatal').length;
    if (bErr !== aErr) return bErr - aErr;
    return b.count - a.count;
  });

  const top = ranked[0];
  const confidence = Math.min(
    1,
    Math.max(0.2, Math.min(0.9, top.count / Math.max(1, related.length) + 0.2)),
  );

  const evidence: string[] = [];
  evidence.push(
    `${cluster.count} occurrence(s) of "${cluster.template}" across ${services.size} service(s)`,
  );
  evidence.push(
    `Correlated with ${related.length} related log entries via requestId/correlationId`,
  );
  evidence.push(
    `Most frequent related template: "${top.template}" (${top.count} occurrence(s))`,
  );

  const relatedServices = new Set(related.map((e) => e.service));
  for (const s of relatedServices) services.add(s);

  return {
    summary: `Likely upstream cause: "${top.template}" preceded or accompanied the failures.`,
    confidence: Number(confidence.toFixed(2)),
    evidence,
    relatedRequestIds: Array.from(requestIds).slice(0, 20),
    relatedCorrelationIds: Array.from(correlationIds).slice(0, 20),
    affectedServices: Array.from(services),
  };
}

// ---------------------------------------------------------------------------
// Recommendations
// ---------------------------------------------------------------------------

function makeRecommendation(
  category: InsightCategory,
  title: string,
  description: string,
  priority: number,
  effort: Recommendation['effort'],
  impact: Recommendation['impact'],
  actions: string[],
): Recommendation {
  return {
    id: randomUUID(),
    title,
    description,
    priority,
    category,
    effort,
    impact,
    actions,
  };
}

function buildSecurityRecommendations(names: string[], cluster: LogCluster): Recommendation[] {
  const recs: Recommendation[] = [];
  const priority = 80 + Math.min(20, cluster.count);
  if (names.includes('sql_injection') || names.includes('xss_attempt') || names.includes('path_traversal')) {
    recs.push(
      makeRecommendation(
        'security_anomaly',
        'Harden input validation and parameterization',
        'Detected injection-style payloads in logs. Ensure all user input is validated and queries are parameterized.',
        priority,
        'medium',
        'high',
        [
          'Audit endpoints handling the affected paths for unsanitized input.',
          'Use parameterized queries / prepared statements everywhere.',
          'Add a WAF rule or middleware to block known injection signatures.',
        ],
      ),
    );
  }
  if (names.includes('auth_failure') || names.includes('brute_force')) {
    recs.push(
      makeRecommendation(
        'security_anomaly',
        'Strengthen authentication rate limiting',
        'Repeated authentication failures suggest brute-force or credential stuffing attempts.',
        priority,
        'low',
        'high',
        [
          'Enforce per-IP and per-account rate limits on auth endpoints.',
          'Add exponential backoff and temporary lockouts after repeated failures.',
          'Alert on spikes in authentication failures.',
        ],
      ),
    );
  }
  if (names.includes('sensitive_data_exposure')) {
    recs.push(
      makeRecommendation(
        'security_anomaly',
        'Redact sensitive data from logs',
        'Logs appear to contain secrets or credentials. Redact sensitive fields before logging.',
        priority + 5,
        'low',
        'high',
        [
          'Add a log redaction filter for password, token, secret and api_key fields.',
          'Rotate any credentials that may have been written to logs.',
          'Review logging statements in the affected services.',
        ],
      ),
    );
  }
  if (recs.length === 0) {
    recs.push(
      makeRecommendation(
        'security_anomaly',
        'Investigate security anomaly',
        'Review the flagged log entries and confirm whether the activity is malicious.',
        priority,
        'medium',
        'medium',
        [
          'Inspect the affected requestIds and source IPs.',
          'Confirm whether the activity is expected or an attack.',
          'Add detection rules to alert on recurrence.',
        ],
      ),
    );
  }
  return recs;
}

function buildPerformanceRecommendations(
  names: string[],
  cluster: LogCluster,
  avgDuration: number,
): Recommendation[] {
  const recs: Recommendation[] = [];
  const priority = 60 + Math.min(25, Math.round(avgDuration / 100));
  if (names.includes('slow_query')) {
    recs.push(
      makeRecommendation(
        'performance_bottleneck',
        'Optimize slow database queries',
        'Slow query logs indicate database operations exceeding acceptable latency.',
        priority,
        'medium',
        'high',
        [
          'Identify the slow queries and inspect their execution plans.',
          'Add or adjust indexes for the hot query paths.',
          'Consider caching frequently accessed results.',
        ],
      ),
    );
  }
  if (names.includes('connection_pool') || names.includes('timeout')) {
    recs.push(
      makeRecommendation(
        'performance_bottleneck',
        'Tune connection pool and timeout settings',
        'Connection pool exhaustion or timeouts are causing request failures.',
        priority + 5,
        'low',
        'high',
        [
          'Increase connection pool size or reduce connection hold time.',
          'Review timeout values for downstream dependencies.',
          'Add circuit breakers to prevent cascading failures.',
        ],
      ),
    );
  }
  if (names.includes('memory_pressure') || names.includes('cpu_saturation') || names.includes('gc_pause')) {
    recs.push(
      makeRecommendation(
        'performance_bottleneck',
        'Address resource saturation',
        'Memory or CPU pressure is degrading service performance.',
        priority + 10,
        'high',
        'high',
        [
          'Profile the service to find memory leaks or CPU hotspots.',
          'Scale horizontally or increase resource limits.',
          'Tune garbage collection settings if applicable.',
        ],
      ),
    );
  }
  if (recs.length === 0) {
    recs.push(
      makeRecommendation(
        'performance_bottleneck',
        'Investigate slow request path',
        'Requests in this cluster are slower than the configured threshold.',
        priority,
        'medium',
        'medium',
        [
          'Trace the slow requests to identify the bottleneck.',
          'Profile the affected code path.',
          'Add caching or optimize downstream calls.',
        ],
      ),
    );
  }
  return recs;
}

function buildErrorRecommendations(names: string[], cluster: LogCluster): Recommendation[] {
  const recs: Recommendation[] = [];
  const priority = 50 + Math.min(30, cluster.count);
  if (names.includes('null_reference')) {
    recs.push(
      makeRecommendation(
        'error_pattern',
        'Add null/undefined guards',
        'Null reference errors indicate missing defensive checks.',
        priority,
        'low',
        'medium',
        [
          'Locate the code path throwing the null reference error.',
          'Add null checks or optional chaining.',
          'Add unit tests covering the null case.',
        ],
      ),
    );
  }
  if (names.includes('connection_refused') || names.includes('dependency_failure')) {
    recs.push(
      makeRecommendation(
        'error_pattern',
        'Improve dependency resilience',
        'Connection failures to downstream dependencies are causing errors.',
        priority + 5,
        'medium',
        'high',
        [
          'Add retries with exponential backoff for transient failures.',
          'Implement circuit breakers for downstream services.',
          'Verify dependency health checks and alerting.',
        ],
      ),
    );
  }
  if (names.includes('unhandled_exception')) {
    recs.push(
      makeRecommendation(
        'error_pattern',
        'Handle unhandled exceptions',
        'Unhandled exceptions/rejections are escaping error boundaries.',
        priority + 10,
        'low',
        'high',
        [
          'Add global handlers for uncaught exceptions and unhandled rejections.',
          'Ensure all async operations have error handling.',
          'Log full stack traces with correlation context.',
        ],
      ),
    );
  }
  if (names.includes('disk_io')) {
    recs.push(
      makeRecommendation(
        'error_pattern',
        'Resolve disk I/O issues',
        'Disk space or I/O errors are affecting the service.',
        priority + 15,
        'medium',
        'high',
        [
          'Check disk usage and clean up or expand storage.',
          'Verify file system permissions and mount health.',
          'Add disk usage alerting.',
        ],
      ),
    );
  }
  if (recs.length === 0) {
    recs.push(
      makeRecommendation(
        'error_pattern',
        'Investigate recurring error pattern',
        'A recurring error pattern was detected in the logs.',
        priority,
        'medium',
        'medium',
        [
          'Review the sample log messages and stack traces.',
          'Identify the root cause using correlated requestIds.',
          'Add monitoring/alerting for this error pattern.',
        ],
      ),
    );
  }
  return recs;
}

// ---------------------------------------------------------------------------
// Insight builder
// ---------------------------------------------------------------------------

function buildInsight(params: {
  category: InsightCategory;
  severity: InsightSeverity;
  title: string;
  description: string;
  cluster: LogCluster;
  entries: NormalizedLogEntry[];
  score: number;
  recommendations: Recommendation[];
}): LogInsight {
  const { cluster, entries } = params;
  const requestIds = new Set<string>();
  const correlationIds = new Set<string>();
  for (const e of entries) {
    if (e.requestId) requestIds.add(e.requestId);
    if (e.correlationId) correlationIds.add(e.correlationId);
  }
  return {
    id: randomUUID(),
    category: params.category,
    severity: params.severity,
    title: params.title,
    description: params.description,
    templateId: cluster.templateId,
    template: cluster.template,
    count: cluster.count,
    firstSeen: cluster.firstSeen,
    lastSeen: cluster.lastSeen,
    score: Number(params.score.toFixed(3)),
    services: Object.keys(cluster.services),
    affectedRequestIds: Array.from(requestIds).slice(0, 50),
    affectedCorrelationIds: Array.from(correlationIds).slice(0, 50),
    recommendations: params.recommendations,
    createdAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Persistence store
// ---------------------------------------------------------------------------

export interface InsightQuery {
  category?: InsightCategory;
  severity?: InsightSeverity;
  service?: string;
  minScore?: number;
  since?: number;
  limit?: number;
}

export class LogInsightStore {
  private insights: LogInsight[] = [];
  private runs: LogAnalysisResult[] = [];
  private maxInsights: number;
  private maxRuns: number;

  constructor(maxInsights = 1000, maxRuns = 50) {
    this.maxInsights = maxInsights;
    this.maxRuns = maxRuns;
  }

  saveRun(result: LogAnalysisResult): void {
    this.runs.unshift(result);
    if (this.runs.length > this.maxRuns) {
      this.runs.length = this.maxRuns;
    }
    for (const insight of result.insights) {
      this.insights.unshift(insight);
    }
    if (this.insights.length > this.maxInsights) {
      this.insights.length = this.maxInsights;
    }
  }

  query(filter: InsightQuery = {}): LogInsight[] {
    let results = this.insights;
    if (filter.category) {
      results = results.filter((i) => i.category === filter.category);
    }
    if (filter.severity) {
      results = results.filter((i) => i.severity === filter.severity);
    }
    if (filter.service) {
      results = results.filter((i) => i.services.includes(filter.service as string));
    }
    if (typeof filter.minScore === 'number') {
      results = results.filter((i) => i.score >= (filter.minScore as number));
    }
    if (typeof filter.since === 'number') {
      results = results.filter((i) => i.createdAt >= (filter.since as number));
    }
    results = [...results].sort((a, b) => b.score - a.score || b.count - a.count);
    if (typeof filter.limit === 'number') {
      results = results.slice(0, filter.limit);
    }
    return results;
  }

  getById(id: string): LogInsight | undefined {
    return this.insights.find((i) => i.id === id);
  }

  getRuns(limit = 10): LogAnalysisResult[] {
    return this.runs.slice(0, limit);
  }

  getLatestRun(): LogAnalysisResult | undefined {
    return this.runs[0];
  }

  clear(): void {
    this.insights = [];
    this.runs = [];
  }

  size(): number {
    return this.insights.length;
  }
}

// ---------------------------------------------------------------------------
// Analysis pipeline
// ---------------------------------------------------------------------------

export class LogAnalyzer extends EventEmitter {
  private store: LogInsightStore;

  constructor(store?: LogInsightStore) {
    super();
    this.store = store || new LogInsightStore();
  }

  getStore(): LogInsightStore {
    return this.store;
  }

  /**
   *