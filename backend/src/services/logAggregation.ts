import { EventEmitter } from 'events';
import { createHash, randomUUID } from 'crypto';

export type AuditLogSeverity = 'debug' | 'info' | 'warning' | 'error' | 'critical';

export type AuditLogCategory =
  | 'kubernetes_audit'
  | 'secret_access'
  | 'rbac_change'
  | 'deployment'
  | 'runtime_security'
  | 'cost'
  | 'disaster_recovery'
  | 'security_scan'
  | 'policy_violation';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  category: AuditLogCategory;
  severity: AuditLogSeverity;
  action: string;
  outcome: 'success' | 'failure' | 'denied' | 'unknown';
  actor: {
    type: 'user' | 'service_account' | 'system' | 'node' | 'unknown';
    id: string;
    namespace?: string;
    groups?: string[];
  };
  target?: {
    kind: string;
    name: string;
    namespace?: string;
    uid?: string;
  };
  source?: {
    ip?: string;
    userAgent?: string;
    component?: string;
  };
  cluster?: string;
  namespace?: string;
  message: string;
  attributes: Record<string, unknown>;
  correlationId?: string;
  traceId?: string;
  integrityHash: string;
}

export interface AuditLogQuery {
  category?: AuditLogCategory | AuditLogCategory[];
  severity?: AuditLogSeverity | AuditLogSeverity[];
  namespace?: string;
  actorId?: string;
  action?: string;
  outcome?: AuditLogEntry['outcome'];
  from?: string;
  to?: string;
  correlationId?: string;
  limit?: number;
}

export interface AlertRule {
  id: string;
  name: string;
  description?: string;
  categories?: AuditLogCategory[];
  severities?: AuditLogSeverity[];
  actions?: string[];
  namespaces?: string[];
  outcomes?: AuditLogEntry['outcome'][];
  /** Minimum number of matching events within the window before alerting. */
  threshold: number;
  /** Sliding window in milliseconds. */
  windowMs: number;
  /** Optional predicate for advanced matching. */
  predicate?: (entry: AuditLogEntry) => boolean;
  /** Cooldown between repeated alerts for the same rule in milliseconds. */
  cooldownMs?: number;
  enabled?: boolean;
}

export interface Alert {
  id: string;
  ruleId: string;
  ruleName: string;
  triggeredAt: string;
  count: number;
  windowMs: number;
  sampleEntries: AuditLogEntry[];
  message: string;
}

export interface RetentionPolicy {
  /** Default retention for all entries in milliseconds. */
  defaultMs: number;
  /** Per-category overrides in milliseconds. */
  byCategory?: Partial<Record<AuditLogCategory, number>>;
  /** Per-severity overrides in milliseconds. */
  bySeverity?: Partial<Record<AuditLogSeverity, number>>;
  /** Maximum number of entries kept in memory. */
  maxEntries?: number;
}

export interface SiemForwarder {
  name: string;
  forward(entries: AuditLogEntry[]): Promise<void> | void;
  /** Optional filter to select which entries this forwarder receives. */
  filter?: (entry: AuditLogEntry) => boolean;
}

export interface LogAggregationOptions {
  cluster?: string;
  retention?: RetentionPolicy;
  forwarders?: SiemForwarder[];
  alertRules?: AlertRule[];
  /** Batch size for forwarding. */
  batchSize?: number;
  /** Maximum time to wait before flushing a partial batch. */
  flushIntervalMs?: number;
  /** Maximum number of entries buffered before dropping oldest. */
  maxBufferSize?: number;
  /** Clock injection for testing. */
  now?: () => number;
}

export interface RuntimeSecurityEvent {
  type:
    | 'process_exec'
    | 'file_access'
    | 'network_connection'
    | 'privilege_escalation'
    | 'container_escape_attempt'
    | 'unexpected_syscall'
    | 'image_drift'
    | 'vulnerability_detected'
    | 'policy_violation';
  severity: AuditLogSeverity;
  namespace: string;
  podName?: string;
  containerName?: string;
  nodeName?: string;
  serviceAccount?: string;
  message: string;
  attributes?: Record<string, unknown>;
  correlationId?: string;
}

export interface CostEvent {
  type: 'rightsizing' | 'reserved_instance' | 'spot_usage' | 'storage_tier' | 'network_reduction' | 'budget_alert';
  severity?: AuditLogSeverity;
  namespace?: string;
  workload?: string;
  message: string;
  savingsEstimate?: number;
  currency?: string;
  attributes?: Record<string, unknown>;
}

export interface DisasterRecoveryEvent {
  type: 'backup_started' | 'backup_completed' | 'backup_failed' | 'restore_started' | 'restore_completed' | 'restore_failed' | 'failover' | 'dr_drill';
  severity?: AuditLogSeverity;
  region?: string;
  message: string;
  attributes?: Record<string, unknown>;
}

export interface SecurityScanEvent {
  stage: 'pre_commit' | 'build' | 'test' | 'deploy' | 'post_deploy';
  scanner: string;
  severity: AuditLogSeverity;
  findings: number;
  blocking: boolean;
  message: string;
  attributes?: Record<string, unknown>;
}

const DEFAULT_RETENTION: RetentionPolicy = {
  defaultMs: 90 * 24 * 60 * 60 * 1000,
  byCategory: {
    kubernetes_audit: 90 * 24 * 60 * 60 * 1000,
    secret_access: 365 * 24 * 60 * 60 * 1000,
    rbac_change: 365 * 24 * 60 * 60 * 1000,
    deployment: 180 * 24 * 60 * 60 * 1000,
    runtime_security: 180 * 24 * 60 * 60 * 1000,
    security_scan: 180 * 24 * 60 * 60 * 1000,
    policy_violation: 365 * 24 * 60 * 60 * 1000,
    cost: 365 * 24 * 60 * 60 * 1000,
    disaster_recovery: 365 * 24 * 60 * 60 * 1000,
  },
  bySeverity: {
    critical: 730 * 24 * 60 * 60 * 1000,
    error: 365 * 24 * 60 * 60 * 1000,
  },
  maxEntries: 100_000,
};

const DEFAULT_ALERT_RULES: AlertRule[] = [
  {
    id: 'secret-access-denied',
    name: 'Secret access denied',
    description: 'Multiple denied attempts to access secrets may indicate credential probing.',
    categories: ['secret_access'],
    outcomes: ['denied', 'failure'],
    threshold: 3,
    windowMs: 5 * 60 * 1000,
    cooldownMs: 5 * 60 * 1000,
  },
  {
    id: 'rbac-privilege-escalation',
    name: 'RBAC privilege escalation',
    description: 'RBAC changes granting cluster-admin or wildcard permissions.',
    categories: ['rbac_change'],
    actions: ['grant_cluster_admin', 'grant_wildcard_permissions', 'bind_role'],
    threshold: 1,
    windowMs: 60 * 1000,
    cooldownMs: 60 * 1000,
  },
  {
    id: 'runtime-critical',
    name: 'Critical runtime security event',
    description: 'Critical runtime security events such as container escape attempts.',
    categories: ['runtime_security'],
    severities: ['critical'],
    threshold: 1,
    windowMs: 60 * 1000,
    cooldownMs: 30 * 1000,
  },
  {
    id: 'policy-violation-burst',
    name: 'Policy violation burst',
    description: 'Repeated policy violations in a short period.',
    categories: ['policy_violation'],
    threshold: 5,
    windowMs: 5 * 60 * 1000,
    cooldownMs: 5 * 60 * 1000,
  },
  {
    id: 'deployment-failure',
    name: 'Deployment failure',
    description: 'Failed deployments should be investigated.',
    categories: ['deployment'],
    outcomes: ['failure'],
    threshold: 2,
    windowMs: 10 * 60 * 1000,
    cooldownMs: 10 * 60 * 1000,
  },
  {
    id: 'blocking-security-scan',
    name: 'Blocking security scan finding',
    description: 'High or critical security scan findings that block deployment.',
    categories: ['security_scan'],
    severities: ['error', 'critical'],
    threshold: 1,
    windowMs: 60 * 1000,
    cooldownMs: 60 * 1000,
  },
];

function toArray<T>(value?: T | T[]): T[] | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value : [value];
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export class LogAggregationService extends EventEmitter {
  private readonly cluster: string;
  private readonly retention: RetentionPolicy;
  private readonly forwarders: SiemForwarder[];
  private readonly alertRules: AlertRule[];
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly maxBufferSize: number;
  private readonly now: () => number;

  private entries: AuditLogEntry[] = [];
  private buffer: AuditLogEntry[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private retentionTimer: NodeJS.Timeout | null = null;
  private readonly ruleMatches = new Map<string, number[]>();
  private readonly lastAlertAt = new Map<string, number>();
  private readonly alerts: Alert[] = [];
  private flushing = false;
  private started = false;

  constructor(options: LogAggregationOptions = {}) {
    super();
    this.cluster = options.cluster ?? 'default';
    this.retention = {
      ...DEFAULT_RETENTION,
      ...options.retention,
      byCategory: { ...DEFAULT_RETENTION.byCategory, ...options.retention?.byCategory },
      bySeverity: { ...DEFAULT_RETENTION.bySeverity, ...options.retention?.bySeverity },
    };
    this.forwarders = options.forwarders ?? [];
    this.alertRules = options.alertRules ?? DEFAULT_ALERT_RULES;
    this.batchSize = options.batchSize ?? 100;
    this.flushIntervalMs = options.flushIntervalMs ?? 5_000;
    this.maxBufferSize = options.maxBufferSize ?? 10_000;
    this.now = options.now ?? (() => Date.now());
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.flushIntervalMs);
    if (typeof this.flushTimer.unref === 'function') this.flushTimer.unref();
    this.retentionTimer = setInterval(() => this.prune(), 60 * 60 * 1000);
    if (typeof this.retentionTimer.unref === 'function') this.retentionTimer.unref();
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer);
      this.retentionTimer = null;
    }
    await this.flush();
  }

  addForwarder(forwarder: SiemForwarder): void {
    this.forwarders.push(forwarder);
  }

  addAlertRule(rule: AlertRule): void {
    this.alertRules.push(rule);
  }

  /**
   * Record a generic audit log entry. All specialized helpers funnel through here
   * so integrity hashing, retention, alerting and forwarding are consistent.
   */
  record(input: Omit<AuditLogEntry, 'id' | 'timestamp' | 'integrityHash' | 'cluster'> & {
    id?: string;
    timestamp?: string;
    cluster?: string;
  }): AuditLogEntry {
    const timestamp = input.timestamp ?? new Date(this.now()).toISOString();
    const base: Omit<AuditLogEntry, 'integrityHash'> = {
      ...input,
      id: input.id ?? randomUUID(),
      timestamp,
      cluster: input.cluster ?? this.cluster,
      attributes: input.attributes ?? {},
    };
    const integrityHash = this.computeHash(base);
    const entry: AuditLogEntry = { ...base, integrityHash };

    this.entries.push(entry);
    this.buffer.push(entry);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.splice(0, this.buffer.length - this.maxBufferSize);
    }

    this.emit('entry', entry);
    this.evaluateAlerts(entry);

    if (this.buffer.length >= this.batchSize) {
      void this.flush();
    }
    return entry;
  }

  // ---------------------------------------------------------------------------
  // Kubernetes audit events
  // ---------------------------------------------------------------------------

  recordKubernetesAuditEvent(event: {
    verb: string;
    resource: string;
    resourceName?: string;
    namespace?: string;
    user: string;
    userGroups?: string[];
    sourceIp?: string;
    userAgent?: string;
    outcome: AuditLogEntry['outcome'];
    severity?: AuditLogSeverity;
    message?: string;
    attributes?: Record<string, unknown>;
    correlationId?: string;
  }): AuditLogEntry {
    const isWrite = ['create', 'update', 'patch', 'delete', 'deletecollection'].includes(event.verb.toLowerCase());
    const severity: AuditLogSeverity =
      event.severity ?? (event.outcome === 'denied' || event.outcome === 'failure' ? 'warning' : isWrite ? 'info' : 'debug');

    return this.record({
      category: 'kubernetes_audit',
      severity,
      action: `${event.verb.toLowerCase()}_${event.resource.toLowerCase()}`,
      outcome: event.outcome,
      actor: {
        type: event.user.startsWith('system:serviceaccount:') ? 'service_account' : 'user',
        id: event.user,
        namespace: event.namespace,
        groups: event.userGroups,
      },
      target: {
        kind: event.resource,
        name: event.resourceName ?? '*',
        namespace: event.namespace,
      },
      source: {
        ip: event.sourceIp,
        userAgent: event.userAgent,
        component: 'kube-apiserver',
      },
      namespace: event.namespace,
      message: event.message ?? `Kubernetes ${event.verb} ${event.resource}${event.resourceName ? `/${event.resourceName}` : ''} by ${event.user}`,
      attributes: {
        verb: event.verb,
        resource: event.resource,
        ...event.attributes,
      },
      correlationId: event.correlationId,
    });
  }

  // ---------------------------------------------------------------------------
  // Secret access
  // ---------------------------------------------------------------------------

  recordSecretAccess(event: {
    secretName: string;
    namespace: string;
    actorId: string;
    actorType?: AuditLogEntry['actor']['type'];
    action: 'read' | 'write' | 'delete' | 'list' | 'rotate' | 'decrypt';
    outcome: AuditLogEntry['outcome'];
    sourceIp?: string;
    message?: string;
    attributes?: Record<string, unknown>;
    correlationId?: string;
  }): AuditLogEntry {
    const severity: AuditLogSeverity =
      event.outcome === 'denied' || event.outcome === 'failure'
        ? 'error'
        : event.action === 'delete' || event.action === 'decrypt'
          ? 'warning'
          : 'info';

    return this.record({
      category: 'secret_access',
      severity,
      action: `secret_${event.action}`,
      outcome: event.outcome,
      actor: {
        type: event.actorType ?? (event.actorId.startsWith('system:serviceaccount:') ? 'service_account' : 'user'),
        id: event.actorId,
        namespace: event.namespace,
      },
      target: {
        kind: 'Secret',
        name: event.secretName,
        namespace: event.namespace,
      },
      source: { ip: event.sourceIp, component: 'secret-access-auditor' },
      namespace: event.namespace,
      message: event.message ?? `Secret ${event.secretName} ${event.action} by ${event.actorId}: ${event.outcome}`,
      attributes: {
        secretName: event.secretName,
        action: event.action,
        ...event.attributes,
      },
      correlationId: event.correlationId,
    });
  }

  // ---------------------------------------------------------------------------
  // RBAC changes
  // ---------------------------------------------------------------------------

  recordRbacChange(event: {
    action: 'create_role' | 'update_role' | 'delete_role' | 'bind_role' | 'unbind_role' | 'grant_cluster_admin' | 'grant_wildcard_permissions';
    subject: string;
    subjectKind?: 'User' | 'Group' | 'ServiceAccount';
    roleName: string;
    roleKind?: 'Role' | 'ClusterRole';
    namespace?: string;
    actorId: string;
    outcome: AuditLogEntry['outcome'];
    message?: string;
    attributes?: Record<string, unknown>;
    correlationId?: string;
  }): AuditLogEntry {
    const highRisk = event.action === 'grant_cluster_admin' || event.action === 'grant_wildcard_permissions';
    const severity: AuditLogSeverity = highRisk
      ? 'critical'
      : event.outcome === 'denied' || event.outcome === 'failure'
        ? 'warning'
        : 'info';

    return this.record({
      category: 'rbac_change',
      severity,
      action: event.action,
      outcome: event.outcome,
      actor: {
        type: event.actorId.startsWith('system:serviceaccount:') ? 'service_account' : 'user',
        id: event.actorId,
        namespace: event.namespace,
      },
      target: {
        kind: event.roleKind ?? 'Role',
        name: event.roleName,
        namespace: event.namespace,
      },
      source: { component: 'rbac-auditor' },
      namespace: event.namespace,
      message: event.message ?? `RBAC ${event.action}: ${event.subjectKind ?? 'User'} ${event.subject} -> ${event.roleKind ?? 'Role'}/${event.roleName}`,
      attributes: {
        subject: event.subject,
        subjectKind: event.subjectKind ?? 'User',
        roleName: event.roleName,
        roleKind: event.roleKind ?? 'Role',
        highRisk,
        ...event.attributes,
      },
      correlationId: event.correlationId,
    });
  }

  // ---------------------------------------------------------------------------
  // Deployment events
  // ---------------------------------------------------------------------------

  recordDeploymentEvent(event: {
    action: 'deploy' | 'rollback' | 'scale' | 'restart' | 'promote' | 'canary_start' | 'canary_complete';
    workload: string;
    workloadKind?: string;
    namespace: string;
    actorId: string;
    outcome: AuditLogEntry['outcome'];
    image?: string;
    revision?: string;
    message?: string;
    attributes?: Record<string, unknown>;
    correlationId?: string;
  }): AuditLogEntry {
    const severity: AuditLogSeverity = event.outcome === 'failure' ? 'error' : event.action === 'rollback' ? 'warning' : 'info';

    return this.record({
      category: 'deployment',
      severity,
      action: event.action,
      outcome: event.outcome,
      actor: {
        type: event.actorId.startsWith('system:serviceaccount:') ? 'service_account' : 'user',
        id: event.actorId,
        namespace: event.namespace,
      },
      target: {
        kind: event.workloadKind ?? 'Deployment',
        name: event.workload,
        namespace: event.namespace,
      },
      source: { component: 'deployment-controller' },
      namespace: event.namespace,
      message: event.message ?? `Deployment ${event.action} of ${event.workload} in ${event.namespace}: ${event.outcome}`,
      attributes: {
        workload: event.workload,
        image: event.image,
        revision: event.revision,
        ...event.attributes,
      },
      correlationId: event.correlationId,
    });
  }

  // ---------------------------------------------------------------------------
  // Runtime security monitoring (post-deploy detection)
  // ---------------------------------------------------------------------------

  recordRuntimeSecurityEvent(event: RuntimeSecurityEvent): AuditLogEntry {
    const action = event.type;
    return this.record({
      category: 'runtime_security',
      severity: event.severity,
      action,
      outcome: 'success',
      actor: {
        type: 'service_account',
        id: event.serviceAccount ?? 'unknown',
        namespace: event.namespace,
      },
      target: {
        kind: 'Pod',
        name: event.podName ?? 'unknown',
        namespace: event.namespace,
      },
      source: { component: 'runtime-security-monitor' },
      namespace: event.namespace,
      message: event.message,
      attributes: {
        type: event.type,
        podName: event.podName,
        containerName: event.containerName,
        nodeName: event.nodeName,
        serviceAccount: event.serviceAccount,
        ...event.attributes,
      },
      correlationId: event.correlationId,
    });
  }

  recordPolicyViolation(event: {
    policy: string;
    namespace: string;
    resourceKind: string;
    resourceName: string;
    actorId?: string;
    severity?: AuditLogSeverity;
    message: string;
    attributes?: Record<string, unknown>;
    correlationId?: string;
  }): AuditLogEntry {
    return this.record({
      category: 'policy_violation',
      severity: event.severity ?? 'warning',
      action: 'policy_violation',
      outcome: 'denied',
      actor: {
        type: event.actorId?.startsWith('system:serviceaccount:') ? 'service_account' : event.actorId ? 'user' : 'system',
        id: event.actorId ?? 'policy-engine',
        namespace: event.namespace,
      },
      target: {
        kind: event.resourceKind,
        name: event.resourceName,
        namespace: event.namespace,
      },
      source: { component: 'policy-engine' },
      namespace: event.namespace,
      message: event.message,
      attributes: {
        policy: event.policy,
        resourceKind: event.resourceKind,
        resourceName: event.resourceName,
        ...event.attributes,
      },
      correlationId: event.correlationId,
    });
  }

  // ---------------------------------------------------------------------------
  // CI/CD security scan events
  // ---------------------------------------------------------------------------

  recordSecurityScanEvent(event: SecurityScanEvent): AuditLogEntry {
    return this.record({
      category: 'security_scan',
      severity: event.severity,
      action: `scan_${event.stage}`,
      outcome: event.blocking ? 'failure' : 'success',
      actor: {
        type: 'system',
        id: event.scanner,
      },
      target: {
        kind: 'Pipeline',
        name: event.stage,
      },
      source: { component: 'ci-cd-security-scanner' },
      message: event.message,
      attributes: {
        stage: event.stage,
        scanner: event.scanner,
        findings: event.findings,
        blocking: event.blocking,
        ...event.attributes,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Cost optimization events
  // ---------------------------------------------------------------------------

  recordCostEvent(event: CostEvent): AuditLogEntry {
    return this.record({
      category: 'cost',
      severity: event.severity ?? 'info',
      action: event.type,
      outcome: 'success',
      actor: { type: 'system', id: 'cost-optimizer' },
      target: {
        kind: 'Workload',
        name: event.workload ?? 'cluster',
        namespace: event.namespace,
      },
      source: { component: 'cost-optimizer' },
      namespace: event.namespace,
      message: event.message,
      attributes: {
        type: event.type,
        workload: event.workload,
        savingsEstimate: event.savingsEstimate,
        currency: event.currency ?? 'USD',
        ...event.attributes,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Disaster recovery events
  // ---------------------------------------------------------------------------

  recordDisasterRecoveryEvent(event: DisasterRecoveryEvent): AuditLogEntry {
    const failed = event.type.endsWith('_failed');
    return this.record({
      category: 'disaster_recovery',
      severity: event.severity ?? (failed ? 'error' : 'info'),
      action: event.type,
      outcome: failed ? 'failure' : 'success',
      actor: { type: 'system', id: 'dr-controller' },
      target: { kind: 'Cluster', name: this.cluster },
      source: { component: 'dr-controller' },
      message: event.message,
      attributes: {
        type: event.type,
        region: event.region,
        ...event.attributes,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Querying, retention, alerting, forwarding
  // ---------------------------------------------------------------------------

  query(q: AuditLogQuery = {}): AuditLogEntry[] {
    const categories = toArray(q.category);
    const severities = toArray(q.severity);
    const fromMs = q.from ? Date.parse(q.from) : undefined;
    const toMs = q.to ? Date.parse(q.to) : undefined;

    const results = this.entries.filter((entry) => {
      if (categories && !categories.includes(entry.category)) return false;
      if (severities && !severities.includes(entry.severity)) return false;
      if (q.namespace && entry.namespace !== q.namespace) return false;
      if (q.actorId && entry.actor.id !== q.actorId) return false;
      if (q.action && entry.action !== q.action) return false;
      if (q.outcome && entry.outcome !== q.outcome) return false;
      if (q.correlationId && entry.correlationId !== q.correlationId) return false;
      const ts = Date.parse(entry.timestamp);
      if (fromMs !== undefined && ts < fromMs) return false;
      if (toMs !== undefined && ts > toMs) return false;
      return true;
    });

    if (q.limit !== undefined && q.limit >= 0) {
      return results.slice(-q.limit);
    }
    return results;
  }

  getAlerts(): Alert[] {
    return [...this.alerts];
  }

  clearAlerts(): void {
    this.alerts.length = 0;
  }

  verifyIntegrity(entry: AuditLogEntry): boolean {
    const { integrityHash, ...rest } = entry;
    return this.computeHash(rest) === integrityHash;
  }

  private computeHash(entry: Omit<AuditLogEntry, 'integrityHash'>): string {
    return createHash('sha256').update(stableStringify(entry)).digest('hex');
  }

  private evaluateAlerts(entry: AuditLogEntry): void {
    const nowMs = this.now();
    for (const rule of this.alertRules) {
      if (rule.enabled === false) continue;
      if (!this.matchesRule(rule, entry)) continue;

      const windowStart = nowMs - rule.windowMs;
      const timestamps = (this.ruleMatches.get(rule.id) ?? []).filter((t) => t >= windowStart);
      timestamps.push(nowMs);
      this.ruleMatches.set(rule.id, timestamps);

      if (timestamps.length < rule.threshold) continue;

      const last = this.lastAlertAt.get(rule.id);
      const cooldown = rule.cooldownMs ?? rule.windowMs;
      if (last !== undefined && nowMs - last < cooldown) continue;

      this.lastAlertAt.set(rule.id, nowMs);
      const sampleEntries = this.entries
        .filter((e) => this.matchesRule(rule, e) && Date.parse(e.timestamp) >= windowStart)
        .slice(-5);

      const alert: Alert = {
        id: randomUUID(),
        ruleId: rule.id,
        ruleName: rule.name,
        triggeredAt: new Date(nowMs).toISOString(),
        count: timestamps.length,
        windowMs: rule.windowMs,
        sampleEntries,
        message: `${rule.name}: ${timestamps.length} matching events in ${Math.round(rule.windowMs / 1000)}s`,
      };
      this.alerts.push(alert);
      this.emit('alert', alert);
    }
  }

  private matchesRule(rule: AlertRule, entry: AuditLogEntry): boolean {
    if (rule.categories && !rule.categories.includes(entry.category)) return false;
    if (rule.severities && !rule.severities.includes(entry.severity)) return false;
    if (rule.actions && !rule.actions.includes(entry.action)) return false;
    if (rule.namespaces && (!entry.namespace || !rule.namespaces.includes(entry.namespace))) return false;
    if (rule.outcomes && !rule.outcomes.includes(entry.outcome)) return false;
    if (rule.predicate && !rule.predicate(entry)) return false;
    return true;
  }

  private retentionFor(entry: AuditLogEntry): number {
    const bySeverity = this.retention.bySeverity?.[entry.severity];
    const byCategory = this.retention.byCategory?.[entry.category];
    // Keep the longest applicable retention.
    return Math.max(this.retention.defaultMs, byCategory ?? 0, bySeverity ?? 0);
  }

  prune(): number {
    const nowMs = this.now();
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => {
      const ts = Date.parse(entry.timestamp);
      return nowMs - ts <= this.retentionFor(entry);
    });
    const maxEntries = this.retention.maxEntries;
    if (maxEntries !== undefined && this.entries.length > maxEntries) {
      this.entries.splice(0, this.entries.length - maxEntries);
    }
    const removed = before - this.entries.length;
    if (removed > 0) this.emit('pruned', removed);
    return removed;
  }

  async flush(): Promise<void> {
    if (this.flushing) return;
    if (this.buffer.length === 0) return;
    this.flushing = true;
    const batch = this.buffer.splice(0, this.buffer.length);
    try {
      await Promise.all(
        this.forwarders.map(async (forwarder) => {
          const selected = forwarder.filter ? batch.filter(forwarder.filter) : batch;
          if (selected.length === 0) return;
          try {
            await forwarder.forward(selected);
          } catch (err) {
            this.emit('forwarder_error', { forwarder: forwarder.name, error: err, count: selected.length });
          }
        }),
      );
      this.emit('flushed', batch.length);
    } finally {
      this.flushing = false;
    }
  }
}

/**
 * Convenience forwarder that POSTs batches as JSON to a SIEM HTTP endpoint.
 * Uses the global fetch implementation available in modern Node runtimes.
 */
export function createHttpSiemForwarder(options: {
  name?: string;
  endpoint: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  filter?: (entry: AuditLogEntry) => boolean;
}): SiemForwarder {
  const timeoutMs = options.timeoutMs ?? 10_000;
  return {
    name: options.name ?? 'http-siem',
    filter: options.filter,
    async forward(entries: AuditLogEntry[]): Promise<void> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(options.endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...options.headers,
          },
          body: JSON.stringify({ entries }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`SIEM forwarder ${options.name ?? 'http-siem'} responded with ${response.status}`);
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createLogAggregationService(options?: LogAggregationOptions): LogAggregationService {
  return new LogAggregationService(options);
}

export default LogAggregationService;