/**
 * Data versioning system types for safe, non-blocking database migrations
 * Supports blue-green deployment, backward compatibility, and zero-downtime transitions
 */

/**
 * Version state in the deployment lifecycle
 */
export enum VersionState {
  /** Initial state - schema defined but not deployed */
  DRAFT = 'DRAFT',
  /** Deployed to canary/blue environment for testing */
  CANARY = 'CANARY',
  /** Active - serving production traffic */
  ACTIVE = 'ACTIVE',
  /** Previous active version - kept for rollback capability */
  ARCHIVED = 'ARCHIVED',
  /** Failed deployment - awaiting cleanup */
  FAILED = 'FAILED',
  /** Deprecated - scheduled for removal */
  DEPRECATED = 'DEPRECATED',
}

/**
 * Compatibility mode between versions
 */
export enum CompatibilityMode {
  /** No compatibility - requires all clients to upgrade simultaneously */
  NONE = 'NONE',
  /** Backward compatible - older clients can read new schema */
  BACKWARD = 'BACKWARD',
  /** Forward compatible - newer clients can read old schema */
  FORWARD = 'FORWARD',
  /** Full compatibility - bidirectional support */
  FULL = 'FULL',
}

/**
 * Migration execution mode
 */
export enum MigrationMode {
  /** Fail fast on any error */
  STRICT = 'STRICT',
  /** Continue on warnings but stop on errors */
  SAFE = 'SAFE',
  /** Dry run only - no changes applied */
  DRY_RUN = 'DRY_RUN',
  /** Simulate with rollback capability */
  TRANSACTIONAL = 'TRANSACTIONAL',
}

/**
 * Schema change type classification
 */
export enum SchemaChangeType {
  /** Adding a new column (backward compatible if nullable or has default) */
  ADD_COLUMN = 'ADD_COLUMN',
  /** Removing a column (breaking change) */
  DROP_COLUMN = 'DROP_COLUMN',
  /** Modifying column constraints or type */
  MODIFY_COLUMN = 'MODIFY_COLUMN',
  /** Adding a table */
  ADD_TABLE = 'ADD_TABLE',
  /** Dropping a table */
  DROP_TABLE = 'DROP_TABLE',
  /** Creating or modifying an index */
  INDEX_CHANGE = 'INDEX_CHANGE',
  /** Data transformation operation */
  DATA_TRANSFORMATION = 'DATA_TRANSFORMATION',
  /** Renaming a column or table */
  RENAME = 'RENAME',
}

/**
 * Individual schema change description
 */
export interface SchemaChange {
  type: SchemaChangeType;
  table: string;
  column?: string;
  oldValue?: unknown;
  newValue?: unknown;
  isBreakingChange: boolean;
  description: string;
  affectedRecords?: number;
}

/**
 * Schema version metadata and tracking
 */
export interface SchemaVersion {
  /** Unique version identifier (semver) */
  version: string;
  /** Version state in deployment lifecycle */
  state: VersionState;
  /** Timestamp when version was created */
  createdAt: Date;
  /** Timestamp when version was deployed to production */
  deployedAt?: Date;
  /** Timestamp when version was archived */
  archivedAt?: Date;
  /** Previous version this supersedes */
  previousVersion?: string;
  /** Next version in sequence */
  nextVersion?: string;
  /** All changes in this version */
  changes: SchemaChange[];
  /** Compatibility mode supported */
  compatibilityMode: CompatibilityMode;
  /** Migration execution mode */
  migrationMode: MigrationMode;
  /** SHA256 hash of schema definition */
  schemaHash: string;
  /** Human-readable description of this version */
  description: string;
  /** Migration SQL statements */
  upSql: string;
  /** Rollback SQL statements */
  downSql: string;
  /** Test cases to validate the migration */
  testCases?: MigrationTestCase[];
  /** Pre-migration validation checks */
  preValidationChecks?: ValidationCheck[];
  /** Post-migration validation checks */
  postValidationChecks?: ValidationCheck[];
  /** Rollback safeguards */
  rollbackSafeguards?: RollbackSafeguard[];
  /** Estimated time to execute migration in seconds */
  estimatedDurationSeconds?: number;
  /** Lock strategy for zero-downtime execution */
  lockStrategy?: LockStrategy;
  /** Feature flags controlling this version */
  featureFlags?: Record<string, boolean>;
}

/**
 * Blue-green deployment tracker
 */
export interface DeploymentEnvironment {
  /** Environment identifier (blue, green, canary) */
  environment: string;
  /** Active schema version */
  activeVersion: string;
  /** Deployment state */
  state: DeploymentState;
  /** Traffic percentage routing to this environment */
  trafficPercentage: number;
  /** Number of active connections */
  activeConnections: number;
  /** Health check status */
  healthStatus: HealthStatus;
  /** Timestamp of last health check */
  lastHealthCheckAt: Date;
  /** Ready for traffic? */
  readyForTraffic: boolean;
  /** Deployment start time */
  deployedAt: Date;
  /** Deployment completion time */
  completedAt?: Date;
  /** Error message if deployment failed */
  errorMessage?: string;
}

export enum DeploymentState {
  INITIALIZING = 'INITIALIZING',
  RUNNING_MIGRATIONS = 'RUNNING_MIGRATIONS',
  VALIDATING = 'VALIDATING',
  READY = 'READY',
  ACTIVE = 'ACTIVE',
  DRAINING = 'DRAINING',
  ARCHIVED = 'ARCHIVED',
  FAILED = 'FAILED',
}

export enum HealthStatus {
  HEALTHY = 'HEALTHY',
  DEGRADED = 'DEGRADED',
  UNHEALTHY = 'UNHEALTHY',
  CHECKING = 'CHECKING',
}

/**
 * Schema compatibility matrix between versions
 */
export interface CompatibilityMatrix {
  /** Source version */
  fromVersion: string;
  /** Target version */
  toVersion: string;
  /** Is upgrade path safe? */
  canUpgrade: boolean;
  /** Is downgrade path safe? */
  canDowngrade: boolean;
  /** Compatibility mode in this transition */
  compatibilityMode: CompatibilityMode;
  /** Breaking changes in this transition */
  breakingChanges: SchemaChange[];
  /** Data transformation required? */
  requiresDataTransformation: boolean;
  /** Estimated duration in seconds */
  estimatedDurationSeconds: number;
  /** Can perform without full lock? */
  supportsNonBlocking: boolean;
  /** Client SDK version requirements */
  requiredClientVersions?: {
    minimum?: string;
    maximum?: string;
  };
}

/**
 * Migration test case
 */
export interface MigrationTestCase {
  name: string;
  description: string;
  setup: string; // SQL to set up test data
  migration: string; // Migration to test
  validation: string; // SQL to validate results
  expectedRows?: number;
  expectedState?: Record<string, unknown>;
}

/**
 * Pre/post migration validation check
 */
export interface ValidationCheck {
  name: string;
  description: string;
  checkQuery: string;
  expectedResult: boolean | number | string;
  errorMessage: string;
  severity: 'ERROR' | 'WARNING';
}

/**
 * Rollback safeguard configuration
 */
export interface RollbackSafeguard {
  name: string;
  description: string;
  checkBeforeRollback: string; // SQL query to validate rollback safety
  preventRollbackIf: boolean; // If true, prevent rollback if check passes
  errorMessage: string;
}

/**
 * Lock strategy for zero-downtime migrations
 */
export interface LockStrategy {
  /** Lock type: EXCLUSIVE, ACCESS_EXCLUSIVE, ROW_LEVEL, NONE */
  type: 'EXCLUSIVE' | 'ACCESS_EXCLUSIVE' | 'ROW_LEVEL' | 'NONE';
  /** Maximum lock duration in seconds */
  maxDurationSeconds: number;
  /** Chunk size for batch operations */
  batchSize?: number;
  /** Whether to use advisory locks */
  useAdvisoryLock?: boolean;
  /** Delay between batches in milliseconds */
  batchDelayMs?: number;
}

/**
 * Migration execution plan and tracking
 */
export interface MigrationPlan {
  id: string;
  fromVersion: string;
  toVersion: string;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  mode: MigrationMode;
  dryRun: boolean;
  steps: MigrationStep[];
  status: MigrationStatus;
  errorMessage?: string;
  rollbackPlan?: MigrationPlan;
  metadata?: Record<string, unknown>;
}

export enum MigrationStatus {
  PENDING = 'PENDING',
  RUNNING = 'RUNNING',
  VALIDATING = 'VALIDATING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  ROLLED_BACK = 'ROLLED_BACK',
  PAUSED = 'PAUSED',
}

/**
 * Individual migration step execution
 */
export interface MigrationStep {
  sequence: number;
  name: string;
  description: string;
  sql: string;
  type: 'PRE_CHECK' | 'MIGRATION' | 'VALIDATION' | 'ROLLBACK';
  status: StepStatus;
  startedAt?: Date;
  completedAt?: Date;
  durationMs?: number;
  rowsAffected?: number;
  errorMessage?: string;
  warnings?: string[];
}

export enum StepStatus {
  PENDING = 'PENDING',
  RUNNING = 'RUNNING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  SKIPPED = 'SKIPPED',
}

/**
 * Schema migration metrics for monitoring
 */
export interface MigrationMetrics {
  version: string;
  deploymentEnvironment: string;
  totalDurationMs: number;
  dataScannedRecords: number;
  dataModifiedRecords: number;
  peakMemoryMb: number;
  peakCpuPercent: number;
  lockContentionMs: number;
  replicationLagSeconds?: number;
  failureRate: number;
  rollbackCount: number;
}

/**
 * Client compatibility requirements
 */
export interface ClientCompatibility {
  /** Client API version */
  clientVersion: string;
  /** Minimum supported server schema version */
  minSchemaVersion: string;
  /** Maximum supported server schema version */
  maxSchemaVersion: string;
  /** Feature flags required */
  requiredFeatures: string[];
  /** Deprecated endpoints */
  deprecatedEndpoints?: string[];
  /** New endpoints available */
  newEndpoints?: string[];
}

/**
 * Backward compatibility enforcement rules
 */
export interface CompatibilityRule {
  /** Rule identifier */
  id: string;
  /** Rule type */
  type: 'SCHEMA' | 'API' | 'DATA' | 'CUSTOM';
  /** Rule description */
  description: string;
  /** Source versions this rule applies to */
  fromVersions: string[];
  /** Target versions this rule applies to */
  toVersions: string[];
  /** Validation function reference */
  validationFunction: string;
  /** Error message if rule violated */
  errorMessage: string;
  /** Is this rule enforced? */
  enforced: boolean;
}
