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
  JWT_SECRET: z.string().min(1).default('change-me-in-production'),
  // Per-token-type secrets (recommended for production). Each falls back to
  // JWT_SECRET when unset, so a single compromised secret only affects the
  // token type it was actually used for once these are configured distinctly.
  JWT_ACCESS_SECRET: z.string().min(1).optional(),
  JWT_REFRESH_SECRET: z.string().min(1).optional(),
  JWT_TEMP_SECRET: z.string().min(1).optional(),
  JWT_RESET_SECRET: z.string().min(1).optional(),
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
});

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

  validatedEnv = result.data;
  logger.info('Environment variables validated successfully');
  return validatedEnv;
}

export function getEnv(): Env {
  if (!validatedEnv) {
    throw new Error('Environment not validated. Call validateEnv() first.');
  }
  return validatedEnv;
}
