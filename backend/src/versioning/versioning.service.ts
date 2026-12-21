/**
 * Core data versioning service
 * Manages schema versions, deployments, and migrations with zero-downtime support
 */

import { createHash } from 'crypto';
import { Pool, PoolClient } from 'pg';
import {
  SchemaVersion,
  VersionState,
  DeploymentEnvironment,
  DeploymentState,
  HealthStatus,
  MigrationPlan,
  MigrationStatus,
  MigrationStep,
  StepStatus,
  CompatibilityMatrix,
  CompatibilityMode,
  MigrationMode,
  SchemaChangeType,
} from './types';

/**
 * Main versioning service for managing database schema versions
 */
export class DataVersioningService {
  private pool: Pool;
  private logger: any; // Replace with your logger

  constructor(pool: Pool, logger?: any) {
    this.pool = pool;
    this.logger = logger || console;
  }

  /**
   * Initialize versioning infrastructure tables
   */
  async initializeVersioningTables(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Schema versions tracking
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_versions (
          version TEXT PRIMARY KEY,
          state TEXT NOT NULL DEFAULT 'DRAFT',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          deployed_at TIMESTAMPTZ,
          archived_at TIMESTAMPTZ,
          previous_version TEXT,
          next_version TEXT,
          changes JSONB NOT NULL DEFAULT '[]',
          compatibility_mode TEXT NOT NULL DEFAULT 'NONE',
          migration_mode TEXT NOT NULL DEFAULT 'SAFE',
          schema_hash TEXT NOT NULL,
          description TEXT,
          up_sql TEXT NOT NULL,
          down_sql TEXT NOT NULL,
          test_cases JSONB DEFAULT '[]',
          pre_validation_checks JSONB DEFAULT '[]',
          post_validation_checks JSONB DEFAULT '[]',
          rollback_safeguards JSONB DEFAULT '[]',
          estimated_duration_seconds INTEGER,
          lock_strategy JSONB,
          feature_flags JSONB DEFAULT '{}',
          metadata JSONB DEFAULT '{}',
          CONSTRAINT valid_state CHECK (state IN ('DRAFT', 'CANARY', 'ACTIVE', 'ARCHIVED', 'FAILED', 'DEPRECATED'))
        );
      `);

      // Deployment environments tracking
      await client.query(`
        CREATE TABLE IF NOT EXISTS deployment_environments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          environment TEXT NOT NULL UNIQUE,
          active_version TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'INITIALIZING',
          traffic_percentage INTEGER NOT NULL DEFAULT 100 CHECK (traffic_percentage >= 0 AND traffic_percentage <= 100),
          active_connections INTEGER NOT NULL DEFAULT 0,
          health_status TEXT NOT NULL DEFAULT 'CHECKING',
          last_health_check_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          ready_for_traffic BOOLEAN NOT NULL DEFAULT FALSE,
          deployed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          completed_at TIMESTAMPTZ,
          error_message TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          FOREIGN KEY (active_version) REFERENCES schema_versions(version),
          CONSTRAINT valid_deployment_state CHECK (state IN ('INITIALIZING', 'RUNNING_MIGRATIONS', 'VALIDATING', 'READY', 'ACTIVE', 'DRAINING', 'ARCHIVED', 'FAILED')),
          CONSTRAINT valid_health_status CHECK (health_status IN ('HEALTHY', 'DEGRADED', 'UNHEALTHY', 'CHECKING'))
        );
      `);

      // Compatibility matrix
      await client.query(`
        CREATE TABLE IF NOT EXISTS compatibility_matrix (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          from_version TEXT NOT NULL,
          to_version TEXT NOT NULL,
          can_upgrade BOOLEAN NOT NULL DEFAULT TRUE,
          can_downgrade BOOLEAN NOT NULL DEFAULT FALSE,
          compatibility_mode TEXT NOT NULL DEFAULT 'NONE',
          breaking_changes JSONB NOT NULL DEFAULT '[]',
          requires_data_transformation BOOLEAN NOT NULL DEFAULT FALSE,
          estimated_duration_seconds INTEGER,
          supports_non_blocking BOOLEAN NOT NULL DEFAULT TRUE,
          required_client_versions JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (from_version, to_version),
          FOREIGN KEY (from_version) REFERENCES schema_versions(version),
          FOREIGN KEY (to_version) REFERENCES schema_versions(version),
          CONSTRAINT valid_compatibility_mode CHECK (compatibility_mode IN ('NONE', 'BACKWARD', 'FORWARD', 'FULL'))
        );
      `);

      // Migration plans and execution history
      await client.query(`
        CREATE TABLE IF NOT EXISTS migration_plans (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          from_version TEXT NOT NULL,
          to_version TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          started_at TIMESTAMPTZ,
          completed_at TIMESTAMPTZ,
          mode TEXT NOT NULL DEFAULT 'SAFE',
          dry_run BOOLEAN NOT NULL DEFAULT FALSE,
          steps JSONB NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'PENDING',
          error_message TEXT,
          rollback_plan_id UUID,
          metadata JSONB DEFAULT '{}',
          FOREIGN KEY (from_version) REFERENCES schema_versions(version),
          FOREIGN KEY (to_version) REFERENCES schema_versions(version),
          FOREIGN KEY (rollback_plan_id) REFERENCES migration_plans(id),
          CONSTRAINT valid_migration_status CHECK (status IN ('PENDING', 'RUNNING', 'VALIDATING', 'COMPLETED', 'FAILED', 'ROLLED_BACK', 'PAUSED')),
          CONSTRAINT valid_migration_mode CHECK (mode IN ('STRICT', 'SAFE', 'DRY_RUN', 'TRANSACTIONAL'))
        );
      `);

      // Migration metrics
      await client.query(`
        CREATE TABLE IF NOT EXISTS migration_metrics (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          version TEXT NOT NULL,
          deployment_environment TEXT NOT NULL,
          total_duration_ms INTEGER NOT NULL,
          data_scanned_records BIGINT NOT NULL DEFAULT 0,
          data_modified_records BIGINT NOT NULL DEFAULT 0,
          peak_memory_mb INTEGER,
          peak_cpu_percent NUMERIC(5,2),
          lock_contention_ms INTEGER NOT NULL DEFAULT 0,
          replication_lag_seconds INTEGER,
          failure_rate NUMERIC(5,4) NOT NULL DEFAULT 0,
          rollback_count INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          FOREIGN KEY (version) REFERENCES schema_versions(version)
        );
      `);

      // Backward compatibility rules
      await client.query(`
        CREATE TABLE IF NOT EXISTS compatibility_rules (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          description TEXT,
          from_versions TEXT[] NOT NULL,
          to_versions TEXT[] NOT NULL,
          validation_function TEXT NOT NULL,
          error_message TEXT,
          enforced BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT valid_rule_type CHECK (type IN ('SCHEMA', 'API', 'DATA', 'CUSTOM'))
        );
      `);

      // Rollback history
      await client.query(`
        CREATE TABLE IF NOT EXISTS rollback_history (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          from_version TEXT NOT NULL,
          to_version TEXT NOT NULL,
          migration_plan_id UUID NOT NULL,
          reason TEXT NOT NULL,
          initiated_by TEXT NOT NULL,
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          completed_at TIMESTAMPTZ,
          success BOOLEAN,
          error_message TEXT,
          FOREIGN KEY (migration_plan_id) REFERENCES migration_plans(id),
          FOREIGN KEY (from_version) REFERENCES schema_versions(version),
          FOREIGN KEY (to_version) REFERENCES schema_versions(version)
        );
      `);

      // Create indexes for performance
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_schema_versions_state ON schema_versions(state);
        CREATE INDEX IF NOT EXISTS idx_schema_versions_created_at ON schema_versions(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_deployment_environments_state ON deployment_environments(state);
        CREATE INDEX IF NOT EXISTS idx_migration_plans_status ON migration_plans(status);
        CREATE INDEX IF NOT EXISTS idx_migration_plans_versions ON migration_plans(from_version, to_version);
        CREATE INDEX IF NOT EXISTS idx_compatibility_matrix_versions ON compatibility_matrix(from_version, to_version);
        CREATE INDEX IF NOT EXISTS idx_rollback_history_migration ON rollback_history(migration_plan_id);
      `);

      await client.query('COMMIT');
      this.logger.info('Versioning tables initialized successfully');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Create a new schema version
   */
  async createSchemaVersion(version: SchemaVersion): Promise<void> {
    const client = await this.pool.connect();
    try {
      const schemaHash = this.calculateSchemaHash(version);

      await client.query(
        `
        INSERT INTO schema_versions (
          version, state, created_at, previous_version, changes,
          compatibility_mode, migration_mode, schema_hash, description,
          up_sql, down_sql, test_cases, pre_validation_checks,
          post_validation_checks, rollback_safeguards, estimated_duration_seconds,
          lock_strategy, feature_flags, metadata
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
        `,
        [
          version.version,
          version.state,
          version.createdAt,
          version.previousVersion,
          JSON.stringify(version.changes),
          version.compatibilityMode,
          version.migrationMode,
          schemaHash,
          version.description,
          version.upSql,
          version.downSql,
          JSON.stringify(version.testCases || []),
          JSON.stringify(version.preValidationChecks || []),
          JSON.stringify(version.postValidationChecks || []),
          JSON.stringify(version.rollbackSafeguards || []),
          version.estimatedDurationSeconds,
          JSON.stringify(version.lockStrategy),
          JSON.stringify(version.featureFlags || {}),
          JSON.stringify(version.metadata || {}),
        ],
      );

      this.logger.info(`Schema version ${version.version} created`);
    } finally {
      client.release();
    }
  }

  /**
   * Get schema version by version identifier
   */
  async getSchemaVersion(version: string): Promise<SchemaVersion | null> {
    const result = await this.pool.query(
      `
      SELECT * FROM schema_versions WHERE version = $1
      `,
      [version],
    );

    if (result.rows.length === 0) return null;

    const row = result.rows[0];
    return this.rowToSchemaVersion(row);
  }

  /**
   * Get all active schema versions
   */
  async getActiveVersions(): Promise<SchemaVersion[]> {
    const result = await this.pool.query(`
      SELECT * FROM schema_versions
      WHERE state IN ('ACTIVE', 'CANARY')
      ORDER BY created_at DESC
    `);

    return result.rows.map((row) => this.rowToSchemaVersion(row));
  }

  /**
   * Update schema version state
   */
  async updateVersionState(version: string, state: VersionState): Promise<void> {
    const timestamp =
      state === VersionState.ARCHIVED
        ? new Date()
        : state === VersionState.ACTIVE
          ? new Date()
          : undefined;

    const updateField =
      state === VersionState.ARCHIVED ? 'archived_at' : state === VersionState.ACTIVE ? 'deployed_at' : null;

    let query = `UPDATE schema_versions SET state = $1`;
    const params: any[] = [state];

    if (updateField) {
      query += `, ${updateField} = $${params.length + 1}`;
      params.push(timestamp);
    }

    query += ` WHERE version = $${params.length + 1}`;
    params.push(version);

    await this.pool.query(query, params);
    this.logger.info(`Schema version ${version} state updated to ${state}`);
  }

  /**
   * Register deployment environment
   */
  async registerDeploymentEnvironment(
    environment: string,
    initialVersion: string,
  ): Promise<DeploymentEnvironment> {
    const result = await this.pool.query(
      `
      INSERT INTO deployment_environments (
        environment, active_version, state, health_status, deployed_at
      ) VALUES ($1, $2, $3, $4, NOW())
      RETURNING *
      `,
      [environment, initialVersion, DeploymentState.INITIALIZING, HealthStatus.CHECKING],
    );

    return this.rowToDeploymentEnvironment(result.rows[0]);
  }

  /**
   * Get deployment environment status
   */
  async getDeploymentEnvironment(environment: string): Promise<DeploymentEnvironment | null> {
    const result = await this.pool.query(
      `
      SELECT * FROM deployment_environments WHERE environment = $1
      `,
      [environment],
    );

    if (result.rows.length === 0) return null;
    return this.rowToDeploymentEnvironment(result.rows[0]);
  }

  /**
   * Update deployment environment status
   */
  async updateDeploymentEnvironment(
    environment: string,
    updates: Partial<DeploymentEnvironment>,
  ): Promise<void> {
    const setClause: string[] = [];
    const params: any[] = [];
    let paramIndex = 1;

    if (updates.state) {
      setClause.push(`state = $${paramIndex++}`);
      params.push(updates.state);
    }
    if (updates.healthStatus) {
      setClause.push(`health_status = $${paramIndex++}`);
      params.push(updates.healthStatus);
    }
    if (updates.trafficPercentage !== undefined) {
      setClause.push(`traffic_percentage = $${paramIndex++}`);
      params.push(updates.trafficPercentage);
    }
    if (updates.activeConnections !== undefined) {
      setClause.push(`active_connections = $${paramIndex++}`);
      params.push(updates.activeConnections);
    }
    if (updates.readyForTraffic !== undefined) {
      setClause.push(`ready_for_traffic = $${paramIndex++}`);
      params.push(updates.readyForTraffic);
    }
    if (updates.errorMessage !== undefined) {
      setClause.push(`error_message = $${paramIndex++}`);
      params.push(updates.errorMessage);
    }
    if (updates.completedAt) {
      setClause.push(`completed_at = $${paramIndex++}`);
      params.push(updates.completedAt);
    }

    setClause.push(`updated_at = NOW()`);

    const query = `
      UPDATE deployment_environments
      SET ${setClause.join(', ')}
      WHERE environment = $${paramIndex++}
    `;
    params.push(environment);

    await this.pool.query(query, params);
  }

  /**
   * Check if migration path is compatible
   */
  async checkCompatibility(fromVersion: string, toVersion: string): Promise<CompatibilityMatrix | null> {
    const result = await this.pool.query(
      `
      SELECT * FROM compatibility_matrix
      WHERE from_version = $1 AND to_version = $2
      `,
      [fromVersion, toVersion],
    );

    if (result.rows.length === 0) return null;

    const row = result.rows[0];
    return {
      fromVersion: row.from_version,
      toVersion: row.to_version,
      canUpgrade: row.can_upgrade,
      canDowngrade: row.can_downgrade,
      compatibilityMode: row.compatibility_mode,
      breakingChanges: row.breaking_changes,
      requiresDataTransformation: row.requires_data_transformation,
      estimatedDurationSeconds: row.estimated_duration_seconds,
      supportsNonBlocking: row.supports_non_blocking,
      requiredClientVersions: row.required_client_versions,
    };
  }

  /**
   * Register compatibility matrix between versions
   */
  async registerCompatibilityMatrix(matrix: CompatibilityMatrix): Promise<void> {
    await this.pool.query(
      `
      INSERT INTO compatibility_matrix (
        from_version, to_version, can_upgrade, can_downgrade,
        compatibility_mode, breaking_changes, requires_data_transformation,
        estimated_duration_seconds, supports_non_blocking, required_client_versions
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (from_version, to_version) DO UPDATE SET
        can_upgrade = EXCLUDED.can_upgrade,
        can_downgrade = EXCLUDED.can_downgrade,
        compatibility_mode = EXCLUDED.compatibility_mode,
        breaking_changes = EXCLUDED.breaking_changes,
        requires_data_transformation = EXCLUDED.requires_data_transformation,
        estimated_duration_seconds = EXCLUDED.estimated_duration_seconds,
        supports_non_blocking = EXCLUDED.supports_non_blocking,
        required_client_versions = EXCLUDED.required_client_versions,
        updated_at = NOW()
      `,
      [
        matrix.fromVersion,
        matrix.toVersion,
        matrix.canUpgrade,
        matrix.canDowngrade,
        matrix.compatibilityMode,
        JSON.stringify(matrix.breakingChanges),
        matrix.requiresDataTransformation,
        matrix.estimatedDurationSeconds,
        matrix.supportsNonBlocking,
        JSON.stringify(matrix.requiredClientVersions),
      ],
    );
  }

  /**
   * Create a migration plan
   */
  async createMigrationPlan(
    fromVersion: string,
    toVersion: string,
    mode: MigrationMode = MigrationMode.SAFE,
    dryRun: boolean = false,
  ): Promise<MigrationPlan> {
    const sourceVersion = await this.getSchemaVersion(fromVersion);
    const targetVersion = await this.getSchemaVersion(toVersion);

    if (!sourceVersion || !targetVersion) {
      throw new Error('Source or target version not found');
    }

    const steps = this.planMigrationSteps(sourceVersion, targetVersion, mode);

    const result = await this.pool.query(
      `
      INSERT INTO migration_plans (
        from_version, to_version, mode, dry_run, steps, status, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
      RETURNING id
      `,
      [fromVersion, toVersion, mode, dryRun, JSON.stringify(steps), MigrationStatus.PENDING],
    );

    const planId = result.rows[0].id;

    return {
      id: planId,
      fromVersion,
      toVersion,
      createdAt: new Date(),
      mode,
      dryRun,
      steps,
      status: MigrationStatus.PENDING,
    };
  }

  /**
   * Execute migration plan with zero-downtime support
   */
  async executeMigrationPlan(planId: string, environment: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      // Fetch migration plan
      const planResult = await client.query(`SELECT * FROM migration_plans WHERE id = $1`, [planId]);
      if (planResult.rows.length === 0) throw new Error('Migration plan not found');

      const plan = planResult.rows[0];
      const targetVersion = plan.to_version;
      const steps = plan.steps;

      // Update plan status
      await client.query(`UPDATE migration_plans SET status = $1, started_at = NOW() WHERE id = $2`, [
        MigrationStatus.RUNNING,
        planId,
      ]);

      // Update deployment environment state
      await this.updateDeploymentEnvironment(environment, { state: DeploymentState.RUNNING_MIGRATIONS });

      // Execute migration steps
      for (const step of steps) {
        const stepSuccess = await this.executeMigrationStep(client, step, planId);
        if (!stepSuccess && plan.mode === MigrationMode.STRICT) {
          throw new Error(`Migration step failed: ${step.name}`);
        }
      }

      // Validate post-migration state
      const targetVersionObj = await this.getSchemaVersion(targetVersion);
      if (targetVersionObj?.postValidationChecks) {
        const validationPassed = await this.runValidationChecks(
          client,
          targetVersionObj.postValidationChecks,
          planId,
        );
        if (!validationPassed) {
          throw new Error('Post-migration validation failed');
        }
      }

      // Update plan status to completed
      await client.query(
        `UPDATE migration_plans SET status = $1, completed_at = NOW() WHERE id = $2`,
        [MigrationStatus.COMPLETED, planId],
      );

      // Update deployment environment
      await this.updateDeploymentEnvironment(environment, {
        state: DeploymentState.READY,
        activeVersion: targetVersion,
        readyForTraffic: true,
      });

      return true;
    } catch (error) {
      this.logger.error(`Migration plan ${planId} failed:`, error);

      // Update plan status to failed
      await client.query(`UPDATE migration_plans SET status = $1, error_message = $2 WHERE id = $3`, [
        MigrationStatus.FAILED,
        (error as Error).message,
        planId,
      ]);

      await this.updateDeploymentEnvironment(environment, {
        state: DeploymentState.FAILED,
        errorMessage: (error as Error).message,
      });

      return false;
    } finally {
      client.release();
    }
  }

  /**
   * Execute individual migration step
   */
  private async executeMigrationStep(client: PoolClient, step: MigrationStep, planId: string): Promise<boolean> {
    try {
      const startTime = Date.now();

      // Execute the SQL
      const result = await client.query(step.sql);

      const duration = Date.now() - startTime;

      // Update step status
      await client.query(
        `
        UPDATE migration_plans SET steps = jsonb_set(
          steps,
          '{${step.sequence - 1}}',
          jsonb_build_object(
            'status', $1,
            'completed_at', $2,
            'duration_ms', $3,
            'rows_affected', $4
          )
        ) WHERE id = $5
        `,
        [StepStatus.COMPLETED, new Date(), duration, result.rowCount, planId],
      );

      return true;
    } catch (error) {
      this.logger.error(`Migration step ${step.name} failed:`, error);

      await client.query(
        `
        UPDATE migration_plans SET steps = jsonb_set(
          steps,
          '{${step.sequence - 1}}',
          jsonb_build_object(
            'status', $1,
            'error_message', $2
          )
        ) WHERE id = $3
        `,
        [StepStatus.FAILED, (error as Error).message, planId],
      );

      return false;
    }
  }

  /**
   * Run validation checks
   */
  private async runValidationChecks(client: PoolClient, checks: any[], planId: string): Promise<boolean> {
    for (const check of checks) {
      try {
        const result = await client.query(check.checkQuery);

        // Validate result
        let passed = false;
        if (typeof check.expectedResult === 'boolean') {
          passed = result.rows.length > 0 === check.expectedResult;
        } else if (typeof check.expectedResult === 'number') {
          passed = result.rows[0]?.count === check.expectedResult;
        } else {
          passed = result.rows[0]?.result === check.expectedResult;
        }

        if (!passed && check.severity === 'ERROR') {
          this.logger.error(`Validation check ${check.name} failed: ${check.errorMessage}`);
          return false;
        }
      } catch (error) {
        this.logger.error(`Validation check ${check.name} error:`, error);
        return false;
      }
    }

    return true;
  }

  /**
   * Plan migration steps based on source and target versions
   */
  private planMigrationSteps(
    source: SchemaVersion,
    target: SchemaVersion,
    mode: MigrationMode,
  ): MigrationStep[] {
    const steps: MigrationStep[] = [];
    let sequence = 1;

    // Pre-migration checks
    if (target.preValidationChecks) {
      steps.push({
        sequence: sequence++,
        name: 'Pre-migration validation',
        description: 'Run pre-migration validation checks',
        sql: '', // Placeholder
        type: 'PRE_CHECK',
        status: StepStatus.PENDING,
      });
    }

    // Main migration
    steps.push({
      sequence: sequence++,
      name: 'Execute migration',
      description: `Migrate from ${source.version} to ${target.version}`,
      sql: target.upSql,
      type: 'MIGRATION',
      status: StepStatus.PENDING,
    });

    // Post-migration validation
    if (target.postValidationChecks) {
      steps.push({
        sequence: sequence++,
        name: 'Post-migration validation',
        description: 'Run post-migration validation checks',
        sql: '', // Placeholder
        type: 'VALIDATION',
        status: StepStatus.PENDING,
      });
    }

    return steps;
  }

  /**
   * Perform zero-downtime blue-green deployment switch
   */
  async switchBlueGreenDeployment(
    blueEnv: string,
    greenEnv: string,
    trafficSwitchDelayMs: number = 5000,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Validate both environments are ready
      const blue = await this.getDeploymentEnvironment(blueEnv);
      const green = await this.getDeploymentEnvironment(greenEnv);

      if (!blue || !green) throw new Error('Deployment environments not found');
      if (!green.readyForTraffic) throw new Error('Green environment not ready for traffic');

      // Start traffic switch - begin routing to green
      await this.updateDeploymentEnvironment(greenEnv, { trafficPercentage: 100 });
      await this.updateDeploymentEnvironment(blueEnv, { trafficPercentage: 0 });

      // Wait for in-flight requests to complete
      await new Promise((resolve) => setTimeout(resolve, trafficSwitchDelayMs));

      // Update state
      await this.updateDeploymentEnvironment(greenEnv, { state: DeploymentState.ACTIVE });
      await this.updateDeploymentEnvironment(blueEnv, { state: DeploymentState.DRAINING });

      await client.query('COMMIT');
      this.logger.info(`Successfully switched from ${blueEnv} to ${greenEnv}`);
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      this.logger.error('Blue-green switch failed:', error);
      return false;
    } finally {
      client.release();
    }
  }

  /**
   * Rollback migration
   */
  async rollbackMigration(planId: string, reason: string, initiatedBy: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      // Get original plan
      const planResult = await client.query(`SELECT * FROM migration_plans WHERE id = $1`, [planId]);
      if (planResult.rows.length === 0) throw new Error('Migration plan not found');

      const plan = planResult.rows[0];
      const fromVersion = plan.to_version; // Current version
      const toVersion = plan.from_version; // Previous version

      // Get the rollback SQL
      const targetVersion = await this.getSchemaVersion(toVersion);
      if (!targetVersion) throw new Error('Target version not found');

      await client.query('BEGIN');

      // Execute rollback
      await client.query(targetVersion.downSql);

      // Record rollback in history
      await client.query(
        `
        INSERT INTO rollback_history (
          from_version, to_version, migration_plan_id, reason, initiated_by, success
        ) VALUES ($1, $2, $3, $4, $5, TRUE)
        `,
        [fromVersion, toVersion, planId, reason, initiatedBy],
      );

      // Update migration plan status
      await client.query(
        `UPDATE migration_plans SET status = $1, completed_at = NOW() WHERE id = $2`,
        [MigrationStatus.ROLLED_BACK, planId],
      );

      await client.query('COMMIT');
      this.logger.info(`Successfully rolled back migration plan ${planId}`);
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      this.logger.error(`Rollback failed:`, error);
      return false;
    } finally {
      client.release();
    }
  }

  /**
   * Calculate schema hash for integrity verification
   */
  private calculateSchemaHash(version: SchemaVersion): string {
    const hash = createHash('sha256');
    hash.update(JSON.stringify(version.changes));
    hash.update(version.upSql);
    hash.update(version.downSql);
    return hash.digest('hex');
  }

  /**
   * Convert database row to SchemaVersion object
   */
  private rowToSchemaVersion(row: any): SchemaVersion {
    return {
      version: row.version,
      state: row.state,
      createdAt: row.created_at,
      deployedAt: row.deployed_at,
      archivedAt: row.archived_at,
      previousVersion: row.previous_version,
      nextVersion: row.next_version,
      changes: row.changes,
      compatibilityMode: row.compatibility_mode,
      migrationMode: row.migration_mode,
      schemaHash: row.schema_hash,
      description: row.description,
      upSql: row.up_sql,
      downSql: row.down_sql,
      testCases: row.test_cases,
      preValidationChecks: row.pre_validation_checks,
      postValidationChecks: row.post_validation_checks,
      rollbackSafeguards: row.rollback_safeguards,
      estimatedDurationSeconds: row.estimated_duration_seconds,
      lockStrategy: row.lock_strategy,
      featureFlags: row.feature_flags,
    };
  }

  /**
   * Convert database row to DeploymentEnvironment object
   */
  private rowToDeploymentEnvironment(row: any): DeploymentEnvironment {
    return {
      environment: row.environment,
      activeVersion: row.active_version,
      state: row.state,
      trafficPercentage: row.traffic_percentage,
      activeConnections: row.active_connections,
      healthStatus: row.health_status,
      lastHealthCheckAt: row.last_health_check_at,
      readyForTraffic: row.ready_for_traffic,
      deployedAt: row.deployed_at,
      completedAt: row.completed_at,
      errorMessage: row.error_message,
    };
  }
}
