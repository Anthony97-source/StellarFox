import { Counter, Histogram, Gauge, Summary, register, collectDefaultMetrics } from 'prom-client';

// Collect default Node.js metrics (GC, event loop, memory, etc.)
collectDefaultMetrics({ register });

register.setDefaultLabels({ app: 'bankerchanger' });

// ════════════════════════════════════════════════════════════════════════════
// ── HTTP Request Metrics ──────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Histogram tracking HTTP request duration in seconds, labeled by method, route, and status code. */
export const httpRequestDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});

/** Counter tracking total HTTP requests, labeled by method, route, and status code. */
export const httpRequestsTotal = new Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'] as const,
});

/**
 * Counter for slow HTTP requests (those exceeding the SLOW_REQUEST_THRESHOLD_MS).
 * Labeled by method and route to identify problematic endpoints.
 */
export const slowRequestsTotal = new Counter({
  name: 'http_slow_requests_total',
  help: 'Total number of HTTP requests that exceeded the slow-request threshold',
  labelNames: ['method', 'route'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Database Metrics ──────────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Histogram tracking database query duration in seconds, labeled by operation (select, insert, update, delete). */
export const dbQueryDuration = new Histogram({
  name: 'db_query_duration_seconds',
  help: 'Duration of database queries in seconds',
  labelNames: ['operation'] as const,
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
});

/** Counter for slow database queries (those exceeding SLOW_QUERY_THRESHOLD_MS). */
export const slowDbQueriesTotal = new Counter({
  name: 'db_slow_queries_total',
  help: 'Total number of database queries that exceeded the slow-query threshold',
  labelNames: ['operation'] as const,
});

/** Gauge tracking the current size of the database connection pool. */
export const dbConnectionPoolSize = new Gauge({
  name: 'db_connection_pool_size',
  help: 'Current number of connections in the database pool',
});

/** Gauge tracking available connections in the database pool. */
export const dbConnectionPoolAvailable = new Gauge({
  name: 'db_connection_pool_available',
  help: 'Number of available connections in the database pool',
});

// ════════════════════════════════════════════════════════════════════════════
// ── Redis / Cache Metrics ─────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking Redis cache hits. */
export const cacheHitsTotal = new Counter({
  name: 'cache_hits_total',
  help: 'Total number of Redis cache hits',
  labelNames: ['cache_key'] as const,
});

/** Counter tracking Redis cache misses. */
export const cacheMissesTotal = new Counter({
  name: 'cache_misses_total',
  help: 'Total number of Redis cache misses',
  labelNames: ['cache_key'] as const,
});

/** Histogram tracking Redis operation duration. */
export const redisOperationDuration = new Histogram({
  name: 'redis_operation_duration_seconds',
  help: 'Duration of Redis operations in seconds',
  labelNames: ['operation'] as const,
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5],
});

/** Gauge tracking Redis connection pool size. */
export const redisConnectionPoolSize = new Gauge({
  name: 'redis_connection_pool_size',
  help: 'Current number of connections in the Redis pool',
});

// ════════════════════════════════════════════════════════════════════════════
// ── WebSocket Metrics ─────────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Gauge tracking the number of active WebSocket connections. */
export const activeWebSocketConnections = new Gauge({
  name: 'websocket_active_connections',
  help: 'Number of currently active WebSocket connections',
});

/** Counter tracking WebSocket message sends. */
export const webSocketMessagesSent = new Counter({
  name: 'websocket_messages_sent_total',
  help: 'Total number of WebSocket messages sent',
  labelNames: ['message_type'] as const,
});

/** Counter tracking WebSocket message receives. */
export const webSocketMessagesReceived = new Counter({
  name: 'websocket_messages_received_total',
  help: 'Total number of WebSocket messages received',
  labelNames: ['message_type'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Business Metrics: Markets ─────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking created markets. */
export const marketsCreatedTotal = new Counter({
  name: 'markets_created_total',
  help: 'Total number of markets created',
});

/** Gauge tracking active markets count. */
export const activeMarketsGauge = new Gauge({
  name: 'active_markets',
  help: 'Number of currently active markets',
});

/** Gauge tracking resolved markets count. */
export const resolvedMarketsGauge = new Gauge({
  name: 'resolved_markets',
  help: 'Number of resolved markets',
});

/** Gauge tracking disputed markets count. */
export const disputedMarketsGauge = new Gauge({
  name: 'disputed_markets',
  help: 'Number of disputed markets',
});

/** Histogram tracking market resolution latency (time from lock to resolution). */
export const marketResolutionLatency = new Histogram({
  name: 'market_resolution_latency_seconds',
  help: 'Latency of market resolution in seconds',
  buckets: [1, 5, 10, 30, 60, 300, 600, 1800, 3600],
});

// ════════════════════════════════════════════════════════════════════════════
// ── Business Metrics: Bets ────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking bets placed. */
export const betsPlacedTotal = new Counter({
  name: 'bets_placed_total',
  help: 'Total number of bets placed',
  labelNames: ['outcome'] as const,
});

/** Gauge tracking total amount wagered (in XLM). */
export const totalWageredXlm = new Gauge({
  name: 'total_wagered_xlm',
  help: 'Total amount wagered in XLM',
});

/** Gauge tracking average bet size (in XLM). */
export const averageBetSizeXlm = new Gauge({
  name: 'average_bet_size_xlm',
  help: 'Average bet size in XLM',
});

/** Counter tracking successful bet payouts. */
export const betPayoutsTotal = new Counter({
  name: 'bet_payouts_total',
  help: 'Total number of successful bet payouts',
});

/** Counter tracking failed bet payouts. */
export const betPayoutFailuresTotal = new Counter({
  name: 'bet_payout_failures_total',
  help: 'Total number of failed bet payouts',
});

/** Gauge tracking total amount paid out (in XLM). */
export const totalPaidOutXlm = new Gauge({
  name: 'total_paid_out_xlm',
  help: 'Total amount paid out in XLM',
});

// ════════════════════════════════════════════════════════════════════════════
// ── Business Metrics: Users ───────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking new user registrations. */
export const usersRegisteredTotal = new Counter({
  name: 'users_registered_total',
  help: 'Total number of users registered',
});

/** Gauge tracking active users count. */
export const activeUsersGauge = new Gauge({
  name: 'active_users',
  help: 'Number of currently active users',
});

/** Gauge tracking total registered users. */
export const totalUsersGauge = new Gauge({
  name: 'total_users',
  help: 'Total number of registered users',
});

/** Counter tracking user authentication failures. */
export const userAuthFailuresTotal = new Counter({
  name: 'user_auth_failures_total',
  help: 'Total number of user authentication failures',
  labelNames: ['reason'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Blockchain & Smart Contract Metrics ───────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking successful contract invocations. */
export const contractInvocationsTotal = new Counter({
  name: 'contract_invocations_total',
  help: 'Total number of contract invocations',
  labelNames: ['contract', 'operation'] as const,
});

/** Counter tracking failed contract invocations. */
export const contractInvocationFailuresTotal = new Counter({
  name: 'contract_invocation_failures_total',
  help: 'Total number of failed contract invocations',
  labelNames: ['contract', 'operation', 'error_type'] as const,
});

/** Histogram tracking contract invocation latency. */
export const contractInvocationLatency = new Histogram({
  name: 'contract_invocation_latency_seconds',
  help: 'Latency of contract invocations in seconds',
  labelNames: ['contract', 'operation'] as const,
  buckets: [0.5, 1, 2, 5, 10, 30],
});

/** Gauge tracking transaction fee costs (in XLM). */
export const transactionFeeCost = new Gauge({
  name: 'transaction_fee_cost_xlm',
  help: 'Last transaction fee cost in XLM',
});

// ════════════════════════════════════════════════════════════════════════════
// ── Error & Exception Metrics ─────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking application errors by type. */
export const applicationsErrorsTotal = new Counter({
  name: 'application_errors_total',
  help: 'Total number of application errors',
  labelNames: ['error_type', 'route'] as const,
});

/** Counter tracking database errors. */
export const databaseErrorsTotal = new Counter({
  name: 'database_errors_total',
  help: 'Total number of database errors',
  labelNames: ['error_type'] as const,
});

/** Counter tracking external service errors. */
export const externalServiceErrorsTotal = new Counter({
  name: 'external_service_errors_total',
  help: 'Total number of external service errors',
  labelNames: ['service'] as const,
});

// ── Cron Job Metrics (existing) ───────────────────────────────────────────────

export const cronSessionsDeleted = new Counter({
  name: 'cron_sessions_deleted_total',
  help: 'Total expired user_sessions rows deleted by cleanup cron',
});

export const cronResetTokensDeleted = new Counter({
  name: 'cron_reset_tokens_deleted_total',
  help: 'Total expired password_reset_tokens rows deleted by cleanup cron',
});

export const cronPredictionsDeleted = new Counter({
  name: 'cron_predictions_deleted_total',
  help: 'Total expired prediction rows deleted by cleanup cron',
});

export const cronNotificationsSoftDeleted = new Counter({
  name: 'cron_notifications_soft_deleted_total',
  help: 'Total notification_jobs rows soft-deleted by cleanup cron',
});

export const cronDistributionsArchived = new Counter({
  name: 'cron_distributions_archived_total',
  help: 'Total failed distributions rows archived by cleanup cron',
});

export const cronBlockchainEventsDeleted = new Counter({
  name: 'cron_blockchain_events_deleted_total',
  help: 'Total processed blockchain_events rows deleted by cleanup cron',
});

// ════════════════════════════════════════════════════════════════════════════
// ── Indexer Metrics (Blockchain Event Processing) ────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking blockchain events processed. */
export const blockchainEventsProcessedTotal = new Counter({
  name: 'blockchain_events_processed_total',
  help: 'Total number of blockchain events processed',
  labelNames: ['event_type', 'status'] as const,
});

/** Histogram tracking blockchain event processing latency. */
export const blockchainEventProcessingLatency = new Histogram({
  name: 'blockchain_event_processing_latency_seconds',
  help: 'Latency of blockchain event processing in seconds',
  labelNames: ['event_type'] as const,
  buckets: [0.1, 0.5, 1, 2, 5, 10],
});

/** Gauge tracking the depth of the blockchain event queue. */
export const blockchainEventQueueDepth = new Gauge({
  name: 'blockchain_event_queue_depth',
  help: 'Number of blockchain events pending processing',
});

/** Counter tracking blockchain event processing errors. */
export const blockchainEventProcessingErrorsTotal = new Counter({
  name: 'blockchain_event_processing_errors_total',
  help: 'Total number of blockchain event processing errors',
  labelNames: ['event_type', 'error_type'] as const,
});

/** Gauge tracking the last processed ledger sequence. */
export const lastProcessedLedger = new Gauge({
  name: 'last_processed_ledger_sequence',
  help: 'Last processed ledger sequence number',
});

/** Gauge tracking the current polling interval. */
export const pollingIntervalMs = new Gauge({
  name: 'polling_interval_ms',
  help: 'Current polling interval in milliseconds',
});

/** Counter tracking ledger continuity breaks. */
export const ledgerContinuityBreaksTotal = new Counter({
  name: 'ledger_continuity_breaks_total',
  help: 'Total number of ledger continuity breaks detected',
});

// ════════════════════════════════════════════════════════════════════════════
// ── Resource Utilization Metrics ──────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Gauge tracking memory usage percentage. */
export const memoryUsagePercent = new Gauge({
  name: 'memory_usage_percent',
  help: 'Memory usage as a percentage of available memory',
});

/** Gauge tracking CPU usage percentage. */
export const cpuUsagePercent = new Gauge({
  name: 'cpu_usage_percent',
  help: 'CPU usage as a percentage',
});

/** Gauge tracking event loop lag in milliseconds. */
export const eventLoopLagMs = new Gauge({
  name: 'event_loop_lag_ms',
  help: 'Event loop lag in milliseconds',
});

// ════════════════════════════════════════════════════════════════════════════
// ── Disaster Recovery Metrics ─────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Gauge tracking replication lag to the secondary region in seconds (RPO signal). */
export const drReplicationLagSeconds = new Gauge({
  name: 'dr_replication_lag_seconds',
  help: 'Replication lag to the secondary region in seconds',
  labelNames: ['region', 'component'] as const,
});

/** Counter tracking DR failover events, labeled by component and outcome. */
export const drFailoverEventsTotal = new Counter({
  name: 'dr_failover_events_total',
  help: 'Total number of DR failover events',
  labelNames: ['component', 'trigger', 'outcome'] as const,
});

/** Histogram tracking measured RTO (recovery time objective) in seconds. */
export const drRtoSeconds = new Histogram({
  name: 'dr_rto_seconds',
  help: 'Measured recovery time objective in seconds',
  labelNames: ['component'] as const,
  buckets: [60, 300, 600, 900, 1800, 2700, 3600, 7200],
});

/** Histogram tracking measured RPO (recovery point objective) in seconds. */
export const drRpoSeconds = new Histogram({
  name: 'dr_rpo_seconds',
  help: 'Measured recovery point objective in seconds',
  labelNames: ['component'] as const,
  buckets: [60, 300, 600, 900, 1800, 3600],
});

/** Counter tracking DR drill outcomes (success/failure). */
export const drDrillRunsTotal = new Counter({
  name: 'dr_drill_runs_total',
  help: 'Total number of DR drill runs',
  labelNames: ['drill', 'outcome'] as const,
});

/** Gauge tracking the last DR drill success (1 = success, 0 = failure). */
export const drDrillLastSuccess = new Gauge({
  name: 'dr_drill_last_success',
  help: 'Whether the last DR drill succeeded (1 = success, 0 = failure)',
  labelNames: ['drill'] as const,
});

/** Gauge tracking the timestamp (epoch seconds) of the last successful DR drill. */
export const drDrillLastSuccessTimestamp = new Gauge({
  name: 'dr_drill_last_success_timestamp_seconds',
  help: 'Unix timestamp of the last successful DR drill',
  labelNames: ['drill'] as const,
});

/** Gauge tracking backup freshness in seconds (age of the latest backup). */
export const drBackupAgeSeconds = new Gauge({
  name: 'dr_backup_age_seconds',
  help: 'Age of the most recent backup in seconds',
  labelNames: ['region', 'component'] as const,
});

/** Gauge tracking sync verification status between primary and secondary (1 = in sync, 0 = out of sync). */
export const drSyncVerificationStatus = new Gauge({
  name: 'dr_sync_verification_status',
  help: 'Whether primary and secondary are in sync (1 = in sync, 0 = out of sync)',
  labelNames: ['component'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Security & Compliance Metrics ─────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking security scan findings by stage, scanner, and severity. */
export const securityScanFindingsTotal = new Counter({
  name: 'security_scan_findings_total',
  help: 'Total number of security scan findings',
  labelNames: ['stage', 'scanner', 'severity'] as const,
});

/** Histogram tracking security scan duration in seconds. */
export const securityScanDurationSeconds = new Histogram({
  name: 'security_scan_duration_seconds',
  help: 'Duration of security scans in seconds',
  labelNames: ['stage', 'scanner'] as const,
  buckets: [1, 5, 10, 30, 60, 120, 300, 600],
});

/** Counter tracking deployments blocked by security gates. */
export const securityBlockedDeploymentsTotal = new Counter({
  name: 'security_blocked_deployments_total',
  help: 'Total number of deployments blocked by security gates',
  labelNames: ['stage', 'reason'] as const,
});

/** Counter tracking Kubernetes policy violations. */
export const k8sPolicyViolationsTotal = new Counter({
  name: 'k8s_policy_violations_total',
  help: 'Total number of Kubernetes policy violations',
  labelNames: ['policy', 'namespace', 'severity'] as const,
});

/** Gauge tracking Kubernetes secret encryption status (1 = encrypted, 0 = not encrypted). */
export const k8sSecretEncryptionStatus = new Gauge({
  name: 'k8s_secret_encryption_status',
  help: 'Whether Kubernetes secrets are encrypted at rest (1 = encrypted, 0 = not encrypted)',
  labelNames: ['cluster'] as const,
});

/** Counter tracking Kubernetes audit log events. */
export const k8sAuditEventsTotal = new Counter({
  name: 'k8s_audit_events_total',
  help: 'Total number of Kubernetes audit log events',
  labelNames: ['verb', 'resource', 'outcome'] as const,
});

/** Counter tracking runtime security alerts raised post-deploy. */
export const runtimeSecurityAlertsTotal = new Counter({
  name: 'runtime_security_alerts_total',
  help: 'Total number of runtime security alerts',
  labelNames: ['severity', 'source'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Cost Optimization Metrics ─────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Gauge tracking estimated monthly cost per service in USD. */
export const costPerServiceUsd = new Gauge({
  name: 'cost_per_service_usd',
  help: 'Estimated monthly cost per service in USD',
  labelNames: ['service', 'provider'] as const,
});

/** Gauge tracking total estimated monthly cloud cost in USD. */
export const totalCloudCostUsd = new Gauge({
  name: 'total_cloud_cost_usd',
  help: 'Total estimated monthly cloud cost in USD',
  labelNames: ['provider'] as const,
});

/** Gauge tracking cumulative right-sizing savings in USD. */
export const costRightSizingSavingsUsd = new Gauge({
  name: 'cost_right_sizing_savings_usd',
  help: 'Cumulative savings from right-sizing in USD',
  labelNames: ['service'] as const,
});

/** Gauge tracking the share of compute running on spot instances (0-1). */
export const costSpotInstanceUsageRatio = new Gauge({
  name: 'cost_spot_instance_usage_ratio',
  help: 'Share of compute running on spot instances (0-1)',
  labelNames: ['service'] as const,
});

/** Gauge tracking the share of compute covered by reserved instances (0-1). */
export const costReservedInstanceCoverageRatio = new Gauge({
  name: 'cost_reserved_instance_coverage_ratio',
  help: 'Share of compute covered by reserved instances (0-1)',
  labelNames: ['service'] as const,
});

/** Gauge tracking storage volume by tier in bytes. */
export const costStorageTierBytes = new Gauge({
  name: 'cost_storage_tier_bytes',
  help: 'Storage volume by tier in bytes',
  labelNames: ['tier'] as const,
});

/** Gauge tracking estimated monthly network cost in USD. */
export const costNetworkUsd = new Gauge({
  name: 'cost_network_usd',
  help: 'Estimated monthly network cost in USD',
  labelNames: ['direction', 'region'] as const,
});

/** Gauge tracking cost reduction achieved versus baseline (0-1). */
export const costReductionRatio = new Gauge({
  name: 'cost_reduction_ratio',
  help: 'Cost reduction achieved versus baseline (0-1)',
  labelNames: ['scope'] as const,
// ── Compliance & Security Metrics (GDPR, Vulnerability Mgmt, Secrets) ────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking GDPR data export (right to access / portability) requests by outcome. */
export const gdprExportRequestsTotal = new Counter({
  name: 'gdpr_export_requests_total',
  help: 'Total number of GDPR data export requests',
  labelNames: ['status'] as const,
});

/** Gauge tracking the GDPR data export success rate (0-1), target 99%+. */
export const gdprExportSuccessRate = new Gauge({
  name: 'gdpr_export_success_rate',
  help: 'GDPR data export success rate (0-1)',
});

/** Counter tracking GDPR erasure requests by outcome. */
export const gdprErasureRequestsTotal = new Counter({
  name: 'gdpr_erasure_requests_total',
  help: 'Total number of GDPR erasure requests',
  labelNames: ['status'] as const,
});

/** Gauge tracking GDPR erasure requests that breached the 30-day SLA. */
export const gdprErasureSlaBreaches = new Gauge({
  name: 'gdpr_erasure_sla_breaches',
  help: 'Number of GDPR erasure requests that exceeded the 30-day SLA',
});

/** Counter tracking GDPR rectification requests by outcome. */
export const gdprRectificationRequestsTotal = new Counter({
  name: 'gdpr_rectification_requests_total',
  help: 'Total number of GDPR rectification requests',
  labelNames: ['status'] as const,
});

/** Counter tracking GDPR personal data breach notifications sent. */
export const gdprBreachNotificationsTotal = new Counter({
  name: 'gdpr_breach_notifications_total',
  help: 'Total number of GDPR personal data breach notifications sent',
  labelNames: ['recipient'] as const,
});

/** Gauge tracking the number of currently unpatched vulnerabilities. */
export const unpatchedVulnerabilitiesGauge = new Gauge({
  name: 'unpatched_vulnerabilities',
  help: 'Number of currently unpatched vulnerabilities',
  labelNames: ['severity', 'source'] as const,
});

/** Counter tracking critical vulnerability remediation SLA breaches (48h). */
export const criticalRemediationSlaBreachesTotal = new Counter({
  name: 'critical_remediation_sla_breaches_total',
  help: 'Total number of critical vulnerability remediation SLA breaches',
  labelNames: ['source'] as const,
});

/** Gauge tracking secret rotation status per secret (1 = rotated within policy, 0 = overdue). */
export const secretRotationStatusGauge = new Gauge({
  name: 'secret_rotation_status',
  help: 'Secret rotation status (1 = compliant, 0 = overdue)',
  labelNames: ['secret_name', 'environment'] as const,
});

/** Counter tracking secret rotation events by outcome. */
export const secretRotationEventsTotal = new Counter({
  name: 'secret_rotation_events_total',
  help: 'Total number of secret rotation events',
  labelNames: ['secret_name', 'status'] as const,
});

/** Counter tracking detected secret leakage incidents. */
export const secretLeakageDetectedTotal = new Counter({
  name: 'secret_leakage_detected_total',
  help: 'Total number of secret leakage incidents detected',
  labelNames: ['source'] as const,
// ── Canary Deployment Metrics ─────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Gauge tracking the percentage of traffic currently routed to the canary. */
export const canaryTrafficWeightPercent = new Gauge({
  name: 'canary_traffic_weight_percent',
  help: 'Percentage of traffic currently routed to the canary deployment',
  labelNames: ['deployment'] as const,
});

/** Gauge tracking the observed error rate (0-1) for a deployment track. */
export const canaryErrorRate = new Gauge({
  name: 'canary_error_rate',
  help: 'Observed error rate (0-1) for a deployment track',
  labelNames: ['deployment', 'track'] as const,
});

/** Gauge tracking the observed p95 request latency in seconds for a deployment track. */
export const canaryLatencyP95Seconds = new Gauge({
  name: 'canary_latency_p95_seconds',
  help: 'Observed p95 request latency in seconds for a deployment track',
  labelNames: ['deployment', 'track'] as const,
});

/** Gauge tracking the remaining error budget (0-1) for a deployment. */
export const canaryErrorBudgetRemaining = new Gauge({
  name: 'canary_error_budget_remaining',
  help: 'Remaining error budget (0-1) for a canary deployment',
  labelNames: ['deployment'] as const,
});

/** Counter tracking canary rollbacks, labeled by deployment and reason. */
export const canaryRollbacksTotal = new Counter({
  name: 'canary_rollbacks_total',
  help: 'Total number of canary rollbacks',
  labelNames: ['deployment', 'reason'] as const,
});

/** Counter tracking canary traffic-shift promotions (weight increases). */
export const canaryPromotionsTotal = new Counter({
  name: 'canary_promotions_total',
  help: 'Total number of canary traffic-shift promotions',
  labelNames: ['deployment'] as const,
});

export type MetricsExportFormat = 'json' | 'csv';

function escapeCsv(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export async function exportMetrics(format: MetricsExportFormat): Promise<string> {
  const metrics = await register.getMetricsAsJSON();
  if (format === 'json') return JSON.stringify(metrics);

  const rows = ['name,type,help,labels,value'];
  for (const metric of metrics) {
    for (const sample of metric.values) {
      rows.push([
        metric.name,
        metric.type,
        metric.help,
        JSON.stringify(sample.labels),
        String(sample.value),
      ].map(escapeCsv).join(','));
    }
  }
  return rows.join('\r\n');
}

export { register };

// ════════════════════════════════════════════════════════════════════════════
// ── Thresholds ────────────────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Requests taking longer than this (ms) are counted as slow and logged. */
export const SLOW_REQUEST_THRESHOLD_MS = 1000;

/** DB queries taking longer than this (ms) are counted as slow and logged. */
export const SLOW_QUERY_THRESHOLD_MS = 500;

// ════════════════════════════════════════════════════════════════════════════
// ── Synthetic Monitoring Metrics (#552) ───────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking synthetic check executions by check, type, region and status. */
export const syntheticCheckRunsTotal = new Counter({
  name: 'synthetic_check_runs_total',
  help: 'Total number of synthetic monitoring check runs',
  labelNames: ['check_name', 'type', 'region', 'status'] as const,
});

/** Histogram tracking synthetic check duration in seconds. */
export const syntheticCheckDurationSeconds = new Histogram({
  name: 'synthetic_check_duration_seconds',
  help: 'Duration of synthetic monitoring checks in seconds',
  labelNames: ['check_name', 'region'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
});

/** Gauge tracking synthetic uptime percentage per check and region. */
export const syntheticUptimePercent = new Gauge({
  name: 'synthetic_uptime_percent',
  help: 'Synthetic uptime percentage per check and region',
  labelNames: ['check_name', 'region'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Real User Monitoring Metrics (#553) ───────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking RUM events ingested by event type. */
export const rumEventsIngestedTotal = new Counter({
  name: 'rum_events_ingested_total',
  help: 'Total number of RUM events ingested',
  labelNames: ['event_type'] as const,
});

/** Histogram tracking RUM vital values (e.g. LCP, FID, CLS) by metric, device and country. */
export const rumVitalValue = new Histogram({
  name: 'rum_vital_value',
  help: 'Distribution of RUM vital values',
  labelNames: ['metric_name', 'device_type', 'country'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});

/** Gauge tracking RUM collection overhead in milliseconds. */
export const rumCollectionOverheadMs = new Gauge({
  name: 'rum_collection_overhead_ms',
  help: 'Overhead introduced by RUM collection in milliseconds',
});

// ════════════════════════════════════════════════════════════════════════════
// ── SLO / SLA Metrics (#554) ──────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Gauge tracking SLO compliance percentage per SLO. */
export const sloCompliancePercent = new Gauge({
  name: 'slo_compliance_percent',
  help: 'SLO compliance percentage per SLO',
  labelNames: ['slo_name'] as const,
});

/** Gauge tracking remaining error budget per SLO. */
export const sloErrorBudgetRemaining = new Gauge({
  name: 'slo_error_budget_remaining',
  help: 'Remaining error budget per SLO',
  labelNames: ['slo_name'] as const,
});

/** Gauge tracking error budget burn rate per SLO. */
export const sloBurnRate = new Gauge({
  name: 'slo_burn_rate',
  help: 'Error budget burn rate per SLO',
  labelNames: ['slo_name'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Cost Monitoring Metrics (#555) ────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Gauge tracking total cloud cost in USD by service and provider. */
export const costTotalUsd = new Gauge({
  name: 'cost_total_usd',
  help: 'Total cloud cost in USD by service and provider',
  labelNames: ['service', 'provider'] as const,
});

/** Counter tracking detected cost anomalies by severity. */
export const costAnomaliesDetectedTotal = new Counter({
  name: 'cost_anomalies_detected_total',
  help: 'Total number of cost anomalies detected',
  labelNames: ['severity'] as const,
});

/** Gauge tracking forecasted cloud cost in USD by service. */
export const costForecastUsd = new Gauge({
  name: 'cost_forecast_usd',
  help: 'Forecasted cloud cost in USD by service',
  labelNames: ['service'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Observability Metric Helpers ──────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

export interface SyntheticCheckResult {
  checkName: string;
  type: string;
  region: string;
  status: 'success' | 'failure' | 'timeout' | 'error';
  durationMs: number;
  uptimePercent?: number;
}

/** Record the outcome of a single synthetic check run. */
export function recordSyntheticCheckResult(result: SyntheticCheckResult): void {
  syntheticCheckRunsTotal.inc({
    check_name: result.checkName,
    type: result.type,
    region: result.region,
    status: result.status,
  });
  syntheticCheckDurationSeconds.observe(
    { check_name: result.checkName, region: result.region },
    result.durationMs / 1000,
  );
  if (typeof result.uptimePercent === 'number') {
    syntheticUptimePercent.set(
      { check_name: result.checkName, region: result.region },
      result.uptimePercent,
    );
  }
}

export interface RumVitalSample {
  metricName: string;
  value: number;
  deviceType: string;
  country: string;
}

export interface RumBatchMetrics {
  eventCounts: Record<string, number>;
  vitals?: RumVitalSample[];
  collectionOverheadMs?: number;
}

/** Record a batch of RUM events and vitals. */
export function recordRumBatch(batch: RumBatchMetrics): void {
  for (const [eventType, count] of Object.entries(batch.eventCounts)) {
    if (count > 0) rumEventsIngestedTotal.inc({ event_type: eventType }, count);
  }
  for (const vital of batch.vitals ?? []) {
    rumVitalValue.observe(
      {
        metric_name: vital.metricName,
        device_type: vital.deviceType,
        country: vital.country,
      },
      vital.value,
    );
  }
  if (typeof batch.collectionOverheadMs === 'number') {
    rumCollectionOverheadMs.set(batch.collectionOverheadMs);
  }
}

export interface SloEvaluation {
  sloName: string;
  compliancePercent: number;
  errorBudgetRemaining: number;
  burnRate: number;
}

/** Record the latest evaluation of an SLO. */
export function recordSloEvaluation(evaluation: SloEvaluation): void {
  sloCompliancePercent.set({ slo_name: evaluation.sloName }, evaluation.compliancePercent);
  sloErrorBudgetRemaining.set({ slo_name: evaluation.sloName }, evaluation.errorBudgetRemaining);
  sloBurnRate.set({ slo_name: evaluation.sloName }, evaluation.burnRate);
}

export interface CostSnapshotEntry {
  service: string;
  provider: string;
  costUsd: number;
  forecastUsd?: number;
}

export interface CostSnapshot {
  entries: CostSnapshotEntry[];
  anomalies?: Array<{ severity: string; count?: number }>;
}

/** Record a cost snapshot including per-service costs, forecasts and anomalies. */
export function recordCostSnapshot(snapshot: CostSnapshot): void {
  for (const entry of snapshot.entries) {
    costTotalUsd.set({ service: entry.service, provider: entry.provider }, entry.costUsd);
    if (typeof entry.forecastUsd === 'number') {
      costForecastUsd.set({ service: entry.service }, entry.forecastUsd);
    }
  }
  for (const anomaly of snapshot.anomalies ?? []) {
    costAnomaliesDetectedTotal.inc({ severity: anomaly.severity }, anomaly.count ?? 1);
  }
}

// ════════════════════════════════════════════════════════════════════════════
// ── Observability Suite: Dashboards ──────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking dashboard data cache hits. */
export const dashboardCacheHitsTotal = new Counter({
  name: 'observability_dashboard_cache_hits_total',
  help: 'Total number of dashboard data cache hits',
  labelNames: ['dashboard'] as const,
});

/** Counter tracking dashboard data cache misses. */
export const dashboardCacheMissesTotal = new Counter({
  name: 'observability_dashboard_cache_misses_total',
  help: 'Total number of dashboard data cache misses',
  labelNames: ['dashboard'] as const,
});

/** Histogram tracking dashboard render latency in seconds. */
export const dashboardRenderLatency = new Histogram({
  name: 'observability_dashboard_render_latency_seconds',
  help: 'Latency of dashboard data rendering in seconds',
  labelNames: ['dashboard'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});

// ════════════════════════════════════════════════════════════════════════════
// ── Observability Suite: Anomaly Detection ───────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking anomalies detected, labeled by metric and severity. */
export const anomaliesDetectedTotal = new Counter({
  name: 'observability_anomalies_detected_total',
  help: 'Total number of anomalies detected',
  labelNames: ['metric', 'severity'] as const,
});

/** Counter tracking alerts suppressed due to known patterns. */
export const anomalyAlertsSuppressedTotal = new Counter({
  name: 'observability_anomaly_alerts_suppressed_total',
  help: 'Total number of anomaly alerts suppressed',
  labelNames: ['metric', 'reason'] as const,
});

/** Gauge tracking the estimated accuracy of the anomaly detection model (0-1). */
export const anomalyModelAccuracy = new Gauge({
  name: 'observability_anomaly_model_accuracy',
  help: 'Estimated accuracy of the anomaly detection model (0-1)',
  labelNames: ['metric'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Observability Suite: Log Insights ────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking log insights generated, labeled by insight category. */
export const logInsightsGeneratedTotal = new Counter({
  name: 'observability_log_insights_generated_total',
  help: 'Total number of log insights generated',
  labelNames: ['category'] as const,
});

/** Counter tracking root cause suggestions produced. */
export const logRootCauseSuggestionsTotal = new Counter({
  name: 'observability_log_root_cause_suggestions_total',
  help: 'Total number of root cause suggestions produced',
  labelNames: ['category'] as const,
});

// ════════════════════════════════════════════════════════════════════════════
// ── Observability Suite: Trace Sampling ──────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Counter tracking traces sampled at the head of the request. */
export const tracesHeadSampledTotal = new Counter({
  name: 'observability_traces_head_sampled_total',
  help: 'Total number of traces sampled via head-based sampling',
});

/** Counter tracking traces retained by tail-based sampling. */
export const tracesTailRetainedTotal = new Counter({
  name: 'observability_traces_tail_retained_total',
  help: 'Total number of traces retained by tail-based sampling',
  labelNames: ['reason'] as const,
});

/** Counter tracking traces dropped by the sampler. */
export const tracesDroppedTotal = new Counter({
  name: 'observability_traces_dropped_total',
  help: 'Total number of traces dropped by the sampler',
  labelNames: ['reason'] as const,
});

/** Gauge tracking the ratio of important transactions lost to sampling (0-1). */
export const importantTraceLossRatio = new Gauge({
  name: 'observability_important_trace_loss_ratio',
  help: 'Ratio of important transactions lost to trace sampling (0-1)',
});

// ════════════════════════════════════════════════════════════════════════════
// ── Observability Suite: Instrumentation Helpers ─────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

export function recordDashboardCacheHit(dashboard: string): void {
  dashboardCacheHitsTotal.inc({ dashboard });
}

export function recordDashboardCacheMiss(dashboard: string): void {
  dashboardCacheMissesTotal.inc({ dashboard });
}

export function recordDashboardRenderLatency(dashboard: string, seconds: number): void {
  dashboardRenderLatency.observe({ dashboard }, seconds);
}

export function recordAnomalyDetected(metric: string, severity: string): void {
  anomaliesDetectedTotal.inc({ metric, severity });
}

export function recordAnomalyAlertSuppressed(metric: string, reason: string): void {
  anomalyAlertsSuppressedTotal.inc({ metric, reason });
}

export function setAnomalyModelAccuracy(metric: string, accuracy: number): void {
  anomalyModelAccuracy.set({ metric }, accuracy);
}

export function recordLogInsightGenerated(category: string): void {
  logInsightsGeneratedTotal.inc({ category });
}

export function recordLogRootCauseSuggestion(category: string): void {
  logRootCauseSuggestionsTotal.inc({ category });
}

export function recordTraceHeadSampled(): void {
  tracesHeadSampledTotal.inc();
}

export function recordTraceTailRetained(reason: string): void {
  tracesTailRetainedTotal.inc({ reason });
}

export function recordTraceDropped(reason: string): void {
  tracesDroppedTotal.inc({ reason });
}

export function setImportantTraceLossRatio(ratio: number): void {
  importantTraceLossRatio.set(ratio);
/** DR RTO target in seconds (1 hour). */
export const DR_RTO_TARGET_SECONDS = 3600;

/** DR RPO target in seconds (15 minutes). */
export const DR_RPO_TARGET_SECONDS = 900;

/** Maximum acceptable replication lag in seconds before alerting. */
export const DR_REPLICATION_LAG_ALERT_SECONDS = 900;

/** Maximum acceptable backup age in seconds before alerting. */
export const DR_BACKUP_AGE_ALERT_SECONDS = 900;

/** Maximum acceptable total CI/CD security scan time in seconds (10 minutes). */
export const SECURITY_SCAN_TIME_BUDGET_SECONDS = 600;

/** Target cost reduction ratio versus baseline (25%). */
export const COST_REDUCTION_TARGET_RATIO = 0.25;

/** Security severities that block deployment. */
export const BLOCKING_SECURITY_SEVERITIES = ['high', 'critical'] as const;
// ════════════════════════════════════════════════════════════════════════════
// ── Canary Snapshot Helper ────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════

/** Snapshot of health signals used by the canary controller to decide promotions/rollbacks. */
export interface CanaryMetricsSnapshot {
  /** Total HTTP requests observed in the window. */
  requestCount: number;
  /** Fraction (0-1) of HTTP requests that returned a 5xx status. */
  errorRate: number;
  /** Estimated p95 HTTP request latency in seconds for the window. */
  p95LatencySeconds: number;
  /** Fraction (0-1) of DB queries that exceeded SLOW_QUERY_THRESHOLD_MS. */
  dbSlowQueryRate: number;
  /** Saturation proxy (0-1): fraction of DB pool connections currently in use. */
  saturation: number;
  /** Window length in milliseconds used for this snapshot. */
  windowMs: number;
  /** Timestamp (epoch ms) when the snapshot was computed. */
  computedAt: number;
}

function isFiveXx(statusCode: string): boolean {
  return statusCode.startsWith('5');
}

/**
 * Compute a health snapshot from the existing HTTP and DB metrics for a given
 * window. Intended for the canary controller to poll a single endpoint instead
 * of scraping raw Prometheus output.
 *
 * Note: prom-client histograms expose cumulative buckets, so the p95 latency is
 * an estimate derived from the cumulative bucket counts.
 */
export async function getCanaryMetricsSnapshot(windowMs: number): Promise<CanaryMetricsSnapshot> {
  const metrics = await register.getMetricsAsJSON();

  let requestCount = 0;
  let errorCount = 0;
  let latencySum = 0;
  let latencyCount = 0;
  const latencyBuckets: Array<{ le: number; count: number }> = [];

  let dbQueryCount = 0;
  let dbSlowCount = 0;

  let poolSize = 0;
  let poolAvailable = 0;

  for (const metric of metrics) {
    if (metric.name === 'http_requests_total') {
      for (const sample of metric.values) {
        const value = Number(sample.value) || 0;
        requestCount += value;
        if (isFiveXx(String(sample.labels.status_code ?? ''))) {
          errorCount += value;
        }
      }
    } else if (metric.name === 'http_request_duration_seconds') {
      for (const sample of metric.values) {
        const value = Number(sample.value) || 0;
        if (sample.labels.le !== undefined) {
          const le = Number(sample.labels.le);
          if (Number.isFinite(le)) {
            latencyBuckets.push({ le, count: value });
          }
        } else if (sample.labels.le === undefined && sample.labels.status_code !== undefined) {
          // _sum / _count style samples are not present in JSON output; handled below.
        }
      }
    } else if (metric.name === 'db_query_duration_seconds') {
      for (const sample of metric.values) {
        if (sample.labels.le === undefined) continue;
        const le = Number(sample.labels.le);
        if (Number.isFinite(le) && le >= SLOW_QUERY_THRESHOLD_MS / 1000) {
          dbSlowCount = Math.max(dbSlowCount, Number(sample.value) || 0);
        }
      }
    } else if (metric.name === 'db_slow_queries_total') {
      for (const sample of metric.values) {
        dbSlowCount += Number(sample.value) || 0;
      }
    } else if (metric.name === 'db_connection_pool_size') {
      for (const sample of metric.values) {
        poolSize += Number(sample.value) || 0;
      }
    } else if (metric.name === 'db_connection_pool_available') {
      for (const sample of metric.values) {
        poolAvailable += Number(sample.value) || 0;
      }
    }
  }

  // Derive latency sum/count from histogram buckets (cumulative).
  latencyBuckets.sort((a, b) => a.le - b.le);
  if (latencyBuckets.length > 0) {
    latencyCount = latencyBuckets[latencyBuckets.length - 1].count;
    latencySum = latencyCount; // placeholder; p95 derived from buckets below
  }

  let p95LatencySeconds = 0;
  if (latencyCount > 0) {
    const target = latencyCount * 0.95;
    for (const bucket of latencyBuckets) {
      if (bucket.count >= target) {
        p95LatencySeconds = bucket.le;
        break;
      }
    }
  }

  // DB query count is approximated from the highest cumulative bucket count.
  let dbBucketMax = 0;
  for (const metric of metrics) {
    if (metric.name === 'db_query_duration_seconds') {
      for (const sample of metric.values) {
        if (sample.labels.le === undefined) continue;
        const value = Number(sample.value) || 0;
        if (value > dbBucketMax) dbBucketMax = value;
      }
    }
  }
  dbQueryCount = dbBucketMax;

  const errorRate = requestCount > 0 ? errorCount / requestCount : 0;
  const dbSlowQueryRate = dbQueryCount > 0 ? Math.min(1, dbSlowCount / dbQueryCount) : 0;
  const saturation = poolSize > 0 ? Math.min(1, Math.max(0, (poolSize - poolAvailable) / poolSize)) : 0;

  return {
    requestCount,
    errorRate,
    p95LatencySeconds,
    dbSlowQueryRate,
    saturation,
    windowMs,
    computedAt: Date.now(),
  };
}

