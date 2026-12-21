import { z } from 'zod';
import { logger } from '../utils/logger';

const envSchema = z.object({
  DATABASE_URL: z.string().url('DATABASE_URL must be a valid URL'),
  REDIS_URL: z.string().url('REDIS_URL must be a valid URL'),
  STELLAR_RPC_URL: z.string().url('STELLAR_RPC_URL must be a valid URL'),
  RPC_PROVIDERS: z.string().optional(),
  RPC_HEALTH_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
  ORACLE_PRIVATE_KEY: z
    .string()
    .min(1, 'ORACLE_PRIVATE_KEY is required')
    .refine(
      (v) => /^S[A-Z2-7]{55}$/.test(v),
      'ORACLE_PRIVATE_KEY must be a valid Stellar secret key (56-char base32 starting with S)',
    ),
  ADMIN_JWT_SECRET: z.string().min(1, 'ADMIN_JWT_SECRET is required'),
  FACTORY_CONTRACT_ADDRESS: z.string().min(1, 'FACTORY_CONTRACT_ADDRESS is required'),
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // No hardcoded default: the JWT signing secret must be supplied via the
  // environment or the secret manager. In production it is resolved from the
  // secret manager (see SECRET_MANAGER_* below) rather than from code.
  JWT_SECRET: z.string().min(1, 'JWT_SECRET is required'),
  // Per-token-type secrets (recommended for production). Each falls back to
  // JWT_SECRET when unset, so a single compromised secret only affects the
  // token type it was actually used for once these are configured distinctly.
  JWT_ACCESS_SECRET: z.string().min(1).optional(),
  JWT_REFRESH_SECRET: z.string().min(1).optional(),
  JWT_TEMP_SECRET: z.string().min(1).optional(),
  JWT_RESET_SECRET: z.string().min(1).optional(),

  // ── Secret Management (Vault or compatible) ─────────────────────────────────
  // When SECRET_MANAGER_ENABLED is true, secrets are fetched at runtime from the
  // configured secret manager instead of being read directly from process.env.
  SECRET_MANAGER_ENABLED: z.coerce.boolean().default(false),
  SECRET_MANAGER_PROVIDER: z.enum(['vault', 'aws-secrets-manager', 'gcp-secret-manager']).default('vault'),
  // HashiCorp Vault connection settings.
  VAULT_ADDR: z.string().url().optional(),
  VAULT_TOKEN: z.string().min(1).optional(),
  VAULT_NAMESPACE: z.string().optional(),
  VAULT_MOUNT_PATH: z.string().default('secret'),
  VAULT_SECRET_PATH: z.string().default('backend'),
  // Optional AppRole auth (preferred over a static token in production).
  VAULT_ROLE_ID: z.string().min(1).optional(),
  VAULT_SECRET_ID: z.string().min(1).optional(),
  // TLS / connection tuning.
  VAULT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  VAULT_CACHE_TTL_MS: z.coerce.number().int().positive().default(300_000),
  // Secret rotation automation.
  SECRET_ROTATION_ENABLED: z.coerce.boolean().default(false),
  // Rotation cadence in days; defaults to quarterly (90 days).
  SECRET_ROTATION_INTERVAL_DAYS: z.coerce.number().int().positive().default(90),
  // How long before expiry rotation should be triggered (days).
  SECRET_ROTATION_WARN_DAYS: z.coerce.number().int().positive().default(14),
  // Number of previous secret versions retained for rollback.
  SECRET_VERSION_RETENTION: z.coerce.number().int().positive().default(5),
  // Audit trail sink for secret access/rotation events.
  SECRET_AUDIT_ENABLED: z.coerce.boolean().default(true),
  // Leakage detection (git / repository scanning).
  SECRET_LEAK_DETECTION_ENABLED: z.coerce.boolean().default(true),
  SECRET_LEAK_SCAN_PATHS: z.string().default('.'),
  SECRET_LEAK_SCAN_EXCLUDE: z.string().default('node_modules,.git,dist,build,coverage'),
  // Fail startup if a secret is detected in the working tree / history.
  SECRET_LEAK_FAIL_ON_DETECT: z.coerce.boolean().default(false),
  STELLAR_NETWORK: z.string().default('testnet'),
  HORIZON_URL: z.string().url().optional(),
  ORACLE_PUBLIC_KEY: z.string().optional(),
  ADMIN_PUBLIC_KEY: z.string().optional(),
  TREASURY_CONTRACT_ADDRESS: z.string().optional(),
  ORACLE_API_KEY: z.string().optional(),
  ORACLE_UPDATE_LIMIT: z.coerce.number().int().positive().default(1),
  ORACLE_UPDATE_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  ENABLE_SWAGGER: z.coerce.boolean().default(false),
  GENESIS_LEDGER: z.coerce.number().int().positive().default(100000),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  BOXING_API_URL: z.string().url().optional(),
  SENTRY_DSN: z.string().url().optional(),
  ALERT_WEBHOOK_URL: z.string().url().optional(),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  DB_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  DB_POOL_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  ALLOWED_ORIGINS: z.string().default('http://localhost:3000'),
  MAX_EXPORT_ROWS: z.coerce.number().int().positive().default(1000000),
  BATCH_PROCESSOR_ENABLED: z.coerce.boolean().default(true),
  BATCH_PROCESSOR_SIZE: z.coerce.number().int().positive().default(10),
  BATCH_PROCESSOR_MIN_SIZE: z.coerce.number().int().positive().default(5),
  BATCH_PROCESSOR_MAX_SIZE: z.coerce.number().int().positive().default(100),
  BATCH_PROCESSOR_CONCURRENCY: z.coerce.number().int().positive().default(3),
  BATCH_PROCESSOR_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  DLQ_ENABLED: z.coerce.boolean().default(true),
  DLQ_MAX_RETRIES: z.coerce.number().int().positive().default(5),
  SCHEMA_VALIDATION_ENABLED: z.coerce.boolean().default(true),

  // ── Async Job Queue (BullMQ over Redis) ─────────────────────────────────────
  // Disabled lets the backend run without the queue subsystem (e.g. lightweight
  // instances, tests). When disabled, enqueue() throws and workers are not started.
  JOB_QUEUE_ENABLED: z.coerce.boolean().default(true),
  // Per-worker concurrency: how many jobs one Worker instance processes in parallel.
  JOB_QUEUE_CONCURRENCY: z.coerce.number().int().positive().max(64).default(4),
  // Default retry attempts for jobs that do not override it. 0 = no retries.
  JOB_QUEUE_MAX_RETRIES: z.coerce.number().int().min(0).default(3),
  // Base delay for exponential backoff between retries (ms).
  JOB_QUEUE_BACKOFF_MS: z.coerce.number().int().positive().default(2000),
  // Keep at most N completed / failed jobs per queue for inspection; older ones are
  // pruned automatically by BullMQ. 0 keeps none beyond the active set.
  JOB_QUEUE_REMOVE_ON_COMPLETE: z.coerce.number().int().min(0).default(100),
  JOB_QUEUE_REMOVE_ON_FAIL: z.coerce.number().int().min(0).default(500),
  // Stalled-job watchdog: how often BullMQ scans for workers that died mid-job, and
  // how many times a job may stall before being marked permanently failed.
  JOB_QUEUE_STALLED_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  JOB_QUEUE_MAX_STALLED_COUNT: z.coerce.number().int().positive().default(1),
  // Optional rate limit: max jobs a worker will *start* per second for a queue
  // (BullMQ `limiter.max` with duration 1000ms). 0 disables the limiter.
  JOB_QUEUE_MAX_ACTIVE: z.coerce.number().int().min(0).default(0),
  // Expose queue Prometheus metrics at /metrics.
  JOB_QUEUE_METRICS_ENABLED: z.coerce.boolean().default(true),
  // Enable BullMQ-backed scheduled (repeatable) jobs. Defaults to false because the
  // same tasks currently run via node-cron (cron/*.cron.ts); enabling this without
  // disabling the matching node-cron jobs would run them twice. See queue/README.md
  // for the migration path.
  JOB_QUEUE_SCHEDULER_ENABLED: z.coerce.boolean().default(false),

  // ── Observability: Synthetic Monitoring (#552) ──────────────────────────────
  // Master switch for synthetic API/flow/WebSocket/DB/third-party checks.
  SYNTHETIC_MONITORING_ENABLED: z.coerce.boolean().default(true),
  // How often synthetic checks run. 60s = every 1 minute.
  SYNTHETIC_CHECK_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
  // Comma-separated list of geographic probe locations.
  SYNTHETIC_REGIONS: z
    .string()
    .default('us-east-1,eu-west-1,ap-southeast-1')
    .transform((v) =>
      v
        .split(',')
        .map((r) => r.trim())
        .filter((r) => r.length > 0),
    ),
  // Per-check timeout in milliseconds.
  SYNTHETIC_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),

  // ── Observability: Real User Monitoring (#553) ──────────────────────────────
  RUM_ENABLED: z.coerce.boolean().default(true),
  // Fraction of page loads tracked (0-1). 0.95 = 95% of page loads.
  RUM_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.95),
  // Number of RUM events buffered before a flush.
  RUM_BATCH_SIZE: z.coerce.number().int().positive().default(20),
  // How often buffered RUM events are flushed (ms).
  RUM_FLUSH_INTERVAL_MS: z.coerce.number().int().positive().default(5000),

  // ── Observability: SLA/SLO Tracking (#554) ──────────────────────────────────
  SLO_EVALUATION_ENABLED: z.coerce.boolean().default(true),
  // Cron expression for SLO evaluation / error-budget burn rate calculation.
  SLO_EVALUATION_CRON: z.string().default('*/5 * * * *'),
  // Cron expression for the monthly SLO compliance report.
  SLO_MONTHLY_REPORT_CRON: z.string().default('0 6 1 * *'),

  // ── Observability: Cost Monitoring (#555) ───────────────────────────────────
  COST_MONITORING_ENABLED: z.coerce.boolean().default(true),
  // Cron expression for ingesting cloud cost data.
  COST_INGESTION_CRON: z.string().default('0 2 * * *'),
  // Percentage deviation from forecast that triggers a cost anomaly alert.
  COST_ANOMALY_THRESHOLD_PERCENT: z.coerce.number().positive().default(25),
  // Optional cloud billing integrations (disabled unless explicitly enabled).
  AWS_COST_EXPLORER_ENABLED: z.coerce.boolean().default(false),
  GCP_BILLING_ENABLED: z.coerce.boolean().default(false),
  // Currency used for cost reporting.
  COST_CURRENCY: z.string().default('USD'),

  // ── Disaster Recovery ───────────────────────────────────────────────────────
  // Master switch for DR automation (backup replication, failover triggers, drills).
  DR_ENABLED: z.coerce.boolean().default(false),
  // Primary and secondary regions used for cross-region replication/failover.
  DR_PRIMARY_REGION: z.string().min(1).default('us-east-1'),
  DR_SECONDARY_REGION: z.string().min(1).default('us-west-2'),
  // Failover endpoints for the secondary region (API, read replica, etc.).
  DR_FAILOVER_API_URL: z.string().url().optional(),
  DR_FAILOVER_HEALTH_URL: z.string().url().optional(),
  // DNS failover provider configuration (e.g. 'route53', 'cloudflare').
  DR_DNS_PROVIDER: z.enum(['route53', 'cloudflare', 'generic']).default('generic'),
  DR_DNS_ZONE_ID: z.string().optional(),
  DR_DNS_RECORD_NAME: z.string().optional(),
  DR_DNS_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  // Database replica / failover connection strings.
  DR_DATABASE_REPLICA_URL: z.string().url().optional(),
  DR_DATABASE_FAILOVER_URL: z.string().url().optional(),
  // Configuration sync endpoint used to replicate config to the secondary region.
  DR_CONFIG_SYNC_URL: z.string().url().optional(),
  DR_CONFIG_SYNC_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  // Recovery objectives. RTO must stay under 1 hour, RPO under 15 minutes.
  DR_RTO_SECONDS: z.coerce.number().int().positive().max(3600).default(3600),
  DR_RPO_SECONDS: z.coerce.number().int().positive().max(900).default(900),
  // Monthly DR drill schedule (cron expression) and drill timeout.
  DR_DRILL_SCHEDULE: z.string().default('0 3 1 * *'),
  DR_DRILL_TIMEOUT_MS: z.coerce.number().int().positive().default(1_800_000),
  // Backup retention / verification.
  DR_BACKUP_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  DR_SYNC_VERIFICATION_ENABLED: z.coerce.boolean().default(true),

  // ── Kubernetes Security Hardening ───────────────────────────────────────────
  K8S_NAMESPACE: z.string().min(1).default('default'),
  K8S_POD_SECURITY_STANDARD: z
    .enum(['privileged', 'baseline', 'restricted'])
    .default('restricted'),
  K8S_IMAGE_PULL_POLICY: z
    .enum(['Always', 'IfNotPresent', 'Never'])
    .default('Always'),
  K8S_SERVICE_ACCOUNT_NAME: z.string().min(1).default('default'),
  K8S_AUTOMOUNT_SERVICE_ACCOUNT_TOKEN: z.coerce.boolean().default(false),
  K8S_NETWORK_POLICY_ENABLED: z.coerce.boolean().default(true),
  K8S_RBAC_ENABLED: z.coerce.boolean().default(true),
  // Reference (not the raw key) to the KMS/secret holding the encryption key.
  K8S_SECRET_ENCRYPTION_KEY_REF: z.string().optional(),
  K8S_AUDIT_LOG_ENABLED: z.coerce.boolean().default(true),
  K8S_AUDIT_LOG_PATH: z.string().default('/var/log/kubernetes/audit.log'),
  K8S_AUDIT_LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  // Resource quotas applied per namespace.
  K8S_RESOURCE_QUOTA_CPU: z.string().default('4'),
  K8S_RESOURCE_QUOTA_MEMORY: z.string().default('8Gi'),
  K8S_RESOURCE_QUOTA_PODS: z.coerce.number().int().positive().default(50),

  // ── Infrastructure Cost Optimization ────────────────────────────────────────
  COST_OPTIMIZATION_ENABLED: z.coerce.boolean().default(false),
  COST_SPOT_INSTANCES_ENABLED: z.coerce.boolean().default(false),
  COST_SPOT_MAX_PRICE: z.coerce.number().positive().optional(),
  COST_RESERVED_INSTANCES_ENABLED: z.coerce.boolean().default(false),
  COST_RESERVED_INSTANCE_COVERAGE_TARGET: z.coerce.number().min(0).max(1).default(0.7),
  COST_RIGHTSIZING_ENABLED: z.coerce.boolean().default(true),
  COST_RIGHTSIZING_CPU_THRESHOLD: z.coerce.number().min(0).max(1).default(0.3),
  COST_STORAGE_TIERING_ENABLED: z.coerce.boolean().default(true),
  COST_STORAGE_INFREQUENT_ACCESS_DAYS: z.coerce.number().int().positive().default(30),
  COST_STORAGE_ARCHIVE_DAYS: z.coerce.number().int().positive().default(90),
  // Network cost thresholds (monthly USD) that trigger alerts/optimization.
  COST_NETWORK_EGRESS_THRESHOLD_USD: z.coerce.number().positive().default(500),
  COST_MONTHLY_BUDGET_USD: z.coerce.number().positive().optional(),
  COST_REDUCTION_TARGET_PERCENT: z.coerce.number().min(0).max(100).default(25),
  // ── Deployment (blue-green & canary) ────────────────────────────────────────
  // Which slot this instance occupies in a blue-green pair. Defaults to 'blue'
  // so existing single-environment deployments keep validating unchanged.
  DEPLOYMENT_ENV: z.enum(['blue', 'green']).default('blue'),
  // Version identifier reported by health checks and used for traffic switching.
  DEPLOYMENT_VERSION: z.string().min(1).default('0.0.0'),
  // Canary traffic shifting: when enabled, a fraction of traffic is routed to the
  // canary slot and gradually increased (5% -> 25% -> 50% -> 100%).
  CANARY_ENABLED: z.coerce.boolean().default(false),
  // Current canary traffic weight as a percentage (0-100).
  CANARY_WEIGHT: z.coerce.number().min(0).max(100).default(0),
  // Error rate (percentage) above which the canary is automatically rolled back.
  CANARY_ERROR_THRESHOLD: z.coerce.number().min(0).max(100).default(5),
  // Latency (ms) above which the canary is considered unhealthy and rolled back.
  CANARY_LATENCY_THRESHOLD_MS: z.coerce.number().int().positive().default(1000),
  // Error budget used for canary promotion decisions: total allowed errors and the
  // rolling window (hours) over which they are counted.
  ERROR_BUDGET_TOTAL: z.coerce.number().int().min(0).default(100),
  ERROR_BUDGET_WINDOW_HOURS: z.coerce.number().int().positive().default(24),
});

// Variables that must be present when DR automation is enabled in production.
const DR_REQUIRED_IN_PRODUCTION = [
  'DR_FAILOVER_API_URL',
  'DR_DNS_ZONE_ID',
  'DR_DNS_RECORD_NAME',
  'DR_DATABASE_REPLICA_URL',
  'DR_DATABASE_FAILOVER_URL',
  'DR_CONFIG_SYNC_URL',
] as const;

export type Env = z.infer<typeof envSchema>;

let validatedEnv: Env | null = null;

export function validateEnv(): Env {
  if (validatedEnv) return validatedEnv;

  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const errors = result.error.issues.map(issue => {
      const path = issue.path.join('.');
      return `${path}: ${issue.message}`;
    });
    logger.error('Environment validation failed:');
    errors.forEach(err => logger.error(`  - ${err}`));
    process.exit(1);
  }

  const data = result.data;

  if (data.NODE_ENV === 'production' && data.DR_ENABLED) {
    const missing = DR_REQUIRED_IN_PRODUCTION.filter(key => !data[key]);
    if (missing.length > 0) {
      logger.error('Disaster recovery is enabled in production but required variables are missing:');
      missing.forEach(key => logger.error(`  - ${key}`));
      process.exit(1);
    }
  }

  validatedEnv = data;
  logger.info('Environment variables validated successfully');

  // Guard against insecure production configuration: the JWT secret must not be
  // a well-known placeholder and the secret manager should be enabled.
  if (validatedEnv.NODE_ENV === 'production') {
    const weakSecrets = ['change-me-in-production', 'changeme', 'secret', 'default'];
    if (weakSecrets.includes(validatedEnv.JWT_SECRET.toLowerCase())) {
      logger.error('JWT_SECRET is set to an insecure placeholder value; refusing to start in production');
      process.exit(1);
    }
    if (!validatedEnv.SECRET_MANAGER_ENABLED) {
      logger.warn('SECRET_MANAGER_ENABLED is false in production; secrets are read from process.env');
    }
  }

  return validatedEnv;
}

export function getEnv(): Env {
  if (!validatedEnv) {
    throw new Error('Environment not validated. Call validateEnv() first.');
  }
  return validatedEnv;
}
