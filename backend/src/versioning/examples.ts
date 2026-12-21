/**
 * Data Versioning System - Practical Examples
 * Complete workflows for common migration scenarios
 */

import { Pool } from 'pg';
import {
  SchemaVersion,
  VersionState,
  CompatibilityMode,
  MigrationMode,
  SchemaChangeType,
  LockStrategy,
} from './types';
import { DataVersioningService } from './versioning.service';
import { MigrationExecutor } from './migration-executor';
import { CompatibilityEnforcer } from './compatibility-enforcer';
import { MigrationTester } from './migration-tester';

/**
 * Example 1: Simple Backward-Compatible Column Addition
 */
export async function exampleAddNotificationPreferences(pool: Pool): Promise<void> {
  const versioning = new DataVersioningService(pool);

  const v1_1_0: SchemaVersion = {
    version: '1.1.0',
    state: VersionState.DRAFT,
    createdAt: new Date(),
    previousVersion: '1.0.0',
    description: 'Add notification preferences to users',

    changes: [
      {
        type: SchemaChangeType.ADD_COLUMN,
        table: 'users',
        column: 'notification_preferences',
        description: 'JSON object storing notification settings',
        isBreakingChange: false,
      },
    ],

    compatibilityMode: CompatibilityMode.BACKWARD,
    migrationMode: MigrationMode.SAFE,
    schemaHash: 'hash1',

    upSql: `
      ALTER TABLE users 
      ADD COLUMN notification_preferences JSONB 
      DEFAULT '{"email": true, "push": false, "sms": false}'
      NOT NULL;
    `,

    downSql: `
      ALTER TABLE users 
      DROP COLUMN notification_preferences;
    `,

    testCases: [
      {
        name: 'Default preferences set for new users',
        setup: `
          INSERT INTO users (id, email, password_hash)
          VALUES ('test-user-1', 'test@example.com', 'hash')
        `,
        migration: 'SELECT * FROM users WHERE id = $1',
        validation: `
          SELECT notification_preferences->>'email' as email_enabled
          FROM users WHERE id = 'test-user-1'
        `,
        expectedRows: 1,
      },
    ],

    postValidationChecks: [
      {
        name: 'All users have notification preferences',
        checkQuery: `SELECT COUNT(*) FROM users WHERE notification_preferences IS NULL`,
        expectedResult: 0,
        severity: 'ERROR',
        errorMessage: 'Some users missing notification preferences',
      },
      {
        name: 'Preferences are valid JSON',
        checkQuery: `
          SELECT COUNT(*) FROM users 
          WHERE NOT (notification_preferences::text ~ '^{.*}$')
        `,
        expectedResult: 0,
        severity: 'WARNING',
        errorMessage: 'Some preferences contain invalid JSON',
      },
    ],

    lockStrategy: {
      type: 'NONE',
      maxDurationSeconds: 10,
    },
  };

  await versioning.createSchemaVersion(v1_1_0);
  console.log('Version 1.1.0 created successfully');
}

/**
 * Example 2: Breaking Change with Deprecation Period
 */
export async function exampleRenameEmailColumn(pool: Pool): Promise<void> {
  const versioning = new DataVersioningService(pool);

  // Phase 1: Add shadow column (backward compatible)
  const v1_2_0: SchemaVersion = {
    version: '1.2.0',
    state: VersionState.DRAFT,
    createdAt: new Date(),
    previousVersion: '1.1.0',
    description: 'Deprecation phase: add email_address column, keep email',

    changes: [
      {
        type: SchemaChangeType.ADD_COLUMN,
        table: 'users',
        column: 'email_address',
        description: 'Rename from email to email_address',
        isBreakingChange: false,
      },
    ],

    compatibilityMode: CompatibilityMode.BACKWARD,
    migrationMode: MigrationMode.SAFE,
    schemaHash: 'hash2',

    upSql: `
      -- Add new column
      ALTER TABLE users ADD COLUMN email_address TEXT;
      
      -- Copy existing data
      UPDATE users SET email_address = email WHERE email_address IS NULL;
      
      -- Make it required
      ALTER TABLE users ALTER COLUMN email_address SET NOT NULL;
      
      -- Create unique constraint
      ALTER TABLE users ADD CONSTRAINT uq_email_address UNIQUE (email_address);
    `,

    downSql: `
      ALTER TABLE users DROP COLUMN email_address;
    `,

    testCases: [
      {
        name: 'Data copied to new column',
        setup: 'INSERT INTO users VALUES (...)',
        migration: 'SELECT * FROM users',
        validation: `
          SELECT COUNT(*) FROM users 
          WHERE email = email_address
        `,
        expectedRows: 1,
      },
    ],

    featureFlags: {
      'deprecation_period_active': true,
      'old_email_column_active': true,
      'new_email_address_column_active': true,
    },

    postValidationChecks: [
      {
        name: 'No null email_address values',
        checkQuery: `SELECT COUNT(*) FROM users WHERE email_address IS NULL`,
        expectedResult: 0,
        severity: 'ERROR',
        errorMessage: 'Found null email_address values',
      },
      {
        name: 'Unique constraint works',
        checkQuery: `
          SELECT COUNT(*) FROM users 
          GROUP BY email_address 
          HAVING COUNT(*) > 1
        `,
        expectedResult: 0,
        severity: 'ERROR',
        errorMessage: 'Duplicate email_address values',
      },
    ],

    lockStrategy: {
      type: 'ROW_LEVEL',
      maxDurationSeconds: 60,
      batchSize: 5000,
      batchDelayMs: 100,
    },
  };

  // Phase 2: Remove old column (requires version bump, clients should upgrade)
  const v2_0_0: SchemaVersion = {
    version: '2.0.0',
    state: VersionState.DRAFT,
    createdAt: new Date(),
    previousVersion: '1.2.0',
    description: 'Breaking change: remove email column, use email_address',

    changes: [
      {
        type: SchemaChangeType.DROP_COLUMN,
        table: 'users',
        column: 'email',
        description: 'Remove deprecated email column',
        isBreakingChange: true,
      },
      {
        type: SchemaChangeType.RENAME,
        table: 'users',
        column: 'email_address',
        oldValue: 'email_address',
        newValue: 'email',
        description: 'Rename email_address back to email',
        isBreakingChange: true,
      },
    ],

    compatibilityMode: CompatibilityMode.NONE,
    migrationMode: MigrationMode.STRICT,
    schemaHash: 'hash3',

    upSql: `
      ALTER TABLE users DROP COLUMN email;
      ALTER TABLE users RENAME COLUMN email_address TO email;
    `,

    downSql: `
      ALTER TABLE users RENAME COLUMN email TO email_address;
      ALTER TABLE users ADD COLUMN email TEXT;
      UPDATE users SET email = email_address;
      ALTER TABLE users ALTER COLUMN email SET NOT NULL;
    `,

    postValidationChecks: [
      {
        name: 'No email_address column remains',
        checkQuery: `
          SELECT COUNT(*) FROM information_schema.columns
          WHERE table_name = 'users' AND column_name = 'email_address'
        `,
        expectedResult: 0,
        severity: 'ERROR',
        errorMessage: 'email_address column still exists',
      },
    ],

    lockStrategy: {
      type: 'ACCESS_EXCLUSIVE',
      maxDurationSeconds: 30,
    },
  };

  await versioning.createSchemaVersion(v1_2_0);
  await versioning.createSchemaVersion(v2_0_0);
  console.log('Deprecation migration versions created');
}

/**
 * Example 3: Large Table Migration with Batching
 */
export async function exampleAddIndexToLargeTable(pool: Pool): Promise<void> {
  const versioning = new DataVersioningService(pool);

  const v1_3_0: SchemaVersion = {
    version: '1.3.0',
    state: VersionState.DRAFT,
    createdAt: new Date(),
    previousVersion: '1.2.0',
    description: 'Add performance index to bets table',

    changes: [
      {
        type: SchemaChangeType.INDEX_CHANGE,
        table: 'bets',
        description: 'Add composite index for query optimization',
        isBreakingChange: false,
      },
    ],

    compatibilityMode: CompatibilityMode.FULL,
    migrationMode: MigrationMode.SAFE,
    schemaHash: 'hash4',

    upSql: `
      -- Using CONCURRENTLY to avoid table lock
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bets_user_market_created
      ON bets(user_id, market_id, created_at DESC);
    `,

    downSql: `
      DROP INDEX CONCURRENTLY IF EXISTS idx_bets_user_market_created;
    `,

    postValidationChecks: [
      {
        name: 'Index created successfully',
        checkQuery: `
          SELECT COUNT(*) FROM pg_indexes
          WHERE schemaname = 'public' 
          AND tablename = 'bets'
          AND indexname = 'idx_bets_user_market_created'
        `,
        expectedResult: 1,
        severity: 'ERROR',
        errorMessage: 'Index not created',
      },
    ],

    lockStrategy: {
      type: 'NONE',
      maxDurationSeconds: 300, // 5 minutes for large index
    },

    estimatedDurationSeconds: 180, // 3 minutes
  };

  await versioning.createSchemaVersion(v1_3_0);
  console.log('Large table migration version created');
}

/**
 * Example 4: Complete Production Deployment Workflow
 */
export async function exampleCompleteDeploymentWorkflow(
  pool: Pool,
  logger: any,
): Promise<void> {
  const versioning = new DataVersioningService(pool, logger);
  const enforcer = new CompatibilityEnforcer(pool, logger);
  const tester = new MigrationTester(pool, logger);
  const executor = new MigrationExecutor(pool, logger);

  // 1. Create new version
  const v1_4_0: SchemaVersion = {
    version: '1.4.0',
    state: VersionState.DRAFT,
    createdAt: new Date(),
    previousVersion: '1.3.0',
    description: 'Add market resolution tracking',
    changes: [],
    compatibilityMode: CompatibilityMode.BACKWARD,
    migrationMode: MigrationMode.SAFE,
    schemaHash: 'hash5',
    upSql: 'ALTER TABLE markets ADD COLUMN resolution_confidence NUMERIC(5,4);',
    downSql: 'ALTER TABLE markets DROP COLUMN resolution_confidence;',
    testCases: [],
    postValidationChecks: [],
  };

  await versioning.createSchemaVersion(v1_4_0);

  // 2. Check compatibility with current version
  const v1_3_0 = await versioning.getSchemaVersion('1.3.0');
  if (!v1_3_0) throw new Error('Version 1.3.0 not found');

  const compatibility = await enforcer.checkCompatibility(v1_3_0, v1_4_0);
  logger.info('Compatibility check:', compatibility);

  if (!compatibility.compatible) {
    logger.error('Breaking changes detected:', compatibility.breakingChanges);
    return;
  }

  // 3. Run tests
  const testSuite = await tester.testSchemaVersion(v1_4_0);
  logger.info(`Tests: ${testSuite.passedTests}/${testSuite.totalTests} passed`);

  if (testSuite.failedTests > 0) {
    logger.error('Tests failed');
    return;
  }

  // 4. Register deployment environments
  await versioning.registerDeploymentEnvironment('blue', '1.3.0');
  await versioning.registerDeploymentEnvironment('green', '1.3.0');

  // 5. Create migration plan
  const plan = await versioning.createMigrationPlan('1.3.0', '1.4.0', MigrationMode.SAFE, false);

  // 6. Run dry-run first
  const dryRunPlan = await versioning.createMigrationPlan('1.3.0', '1.4.0', MigrationMode.SAFE, true);

  executor.on('stepStart', ({ step, total, name }) => {
    logger.info(`[${step}/${total}] ${name}`);
  });

  executor.on('stepComplete', ({ name, durationMs }) => {
    logger.info(`✓ ${name} (${durationMs}ms)`);
  });

  logger.info('Running dry-run...');
  await executor.execute(dryRunPlan);

  // 7. Execute migration in green environment
  logger.info('Deploying to green environment...');
  const strategy: LockStrategy = {
    type: 'ROW_LEVEL',
    maxDurationSeconds: 60,
    batchSize: 5000,
    batchDelayMs: 100,
  };

  const progress = await executor.execute(plan, strategy);

  if (progress.status !== 'COMPLETED') {
    logger.error('Migration failed:', progress.errors);
    return;
  }

  logger.info('Migration completed successfully');

  // 8. Update green environment status
  await versioning.updateDeploymentEnvironment('green', {
    activeVersion: '1.4.0',
    readyForTraffic: true,
  });

  // 9. Switch traffic (blue to green)
  logger.info('Switching traffic to green environment...');
  const switched = await versioning.switchBlueGreenDeployment('blue', 'green', 5000);

  if (!switched) {
    logger.error('Blue-green switch failed');
    return;
  }

  logger.info('Successfully deployed version 1.4.0 to production');

  // 10. Monitor for issues
  await new Promise((resolve) => setTimeout(resolve, 60000)); // Wait 1 minute

  // 11. Archive old version if no issues
  await versioning.updateVersionState('1.3.0', VersionState.ARCHIVED);
  logger.info('Version 1.3.0 archived');
}

/**
 * Example 5: Emergency Rollback Scenario
 */
export async function exampleEmergencyRollback(
  pool: Pool,
  planId: string,
  logger: any,
): Promise<void> {
  const versioning = new DataVersioningService(pool, logger);

  logger.warn('Initiating emergency rollback...');

  const success = await versioning.rollbackMigration(
    planId,
    'Critical performance regression detected',
    'ops-team@example.com',
  );

  if (success) {
    logger.info('Rollback completed successfully');

    // Switch traffic back to blue
    await versioning.switchBlueGreenDeployment('green', 'blue', 5000);
    logger.info('Traffic switched back to blue environment');
  } else {
    logger.error('Rollback failed - manual intervention required');
  }
}

/**
 * Example 6: Data Migration with Transformation
 */
export async function exampleDataTransformation(pool: Pool): Promise<void> {
  const versioning = new DataVersioningService(pool);

  const v1_5_0: SchemaVersion = {
    version: '1.5.0',
    state: VersionState.DRAFT,
    createdAt: new Date(),
    previousVersion: '1.4.0',
    description: 'Migrate market status from text to enum',

    changes: [
      {
        type: SchemaChangeType.DATA_TRANSFORMATION,
        table: 'markets',
        column: 'status',
        description: 'Convert status to enum type',
        isBreakingChange: false,
      },
    ],

    compatibilityMode: CompatibilityMode.BACKWARD,
    migrationMode: MigrationMode.SAFE,
    schemaHash: 'hash6',

    upSql: `
      -- Create enum type
      CREATE TYPE market_status AS ENUM (
        'open', 'locked', 'resolved', 'cancelled', 'disputed'
      );
      
      -- Add new column
      ALTER TABLE markets ADD COLUMN status_new market_status;
      
      -- Migrate data with validation
      UPDATE markets 
      SET status_new = CASE 
        WHEN status IN ('open', 'locked', 'resolved', 'cancelled', 'disputed')
          THEN status::market_status
        ELSE 'cancelled'::market_status
      END
      WHERE status_new IS NULL;
      
      -- Verify no nulls
      ALTER TABLE markets ALTER COLUMN status_new SET NOT NULL;
      
      -- Drop old column and rename
      ALTER TABLE markets DROP COLUMN status;
      ALTER TABLE markets RENAME COLUMN status_new TO status;
    `,

    downSql: `
      ALTER TABLE markets RENAME COLUMN status TO status_new;
      ALTER TABLE markets ADD COLUMN status TEXT;
      UPDATE markets SET status = status_new::TEXT;
      ALTER TABLE markets ALTER COLUMN status SET NOT NULL;
      ALTER TABLE markets DROP COLUMN status_new;
      DROP TYPE market_status;
    `,

    preValidationChecks: [
      {
        name: 'No unknown status values',
        checkQuery: `
          SELECT COUNT(DISTINCT status) FROM markets
          WHERE status NOT IN ('open', 'locked', 'resolved', 'cancelled', 'disputed')
        `,
        expectedResult: 0,
        severity: 'WARNING',
        errorMessage: 'Found unknown status values',
      },
    ],

    postValidationChecks: [
      {
        name: 'All statuses migrated correctly',
        checkQuery: `SELECT COUNT(*) FROM markets WHERE status_new IS NULL`,
        expectedResult: 0,
        severity: 'ERROR',
        errorMessage: 'Some statuses not migrated',
      },
      {
        name: 'No data loss',
        checkQuery: `
          SELECT (SELECT COUNT(*) FROM markets) = 
                 (SELECT COUNT(*) FROM markets WHERE status_new IS NOT NULL)
        `,
        expectedResult: true,
        severity: 'ERROR',
        errorMessage: 'Data loss during migration',
      },
    ],

    lockStrategy: {
      type: 'ROW_LEVEL',
      maxDurationSeconds: 120,
      batchSize: 1000,
      batchDelayMs: 200,
    },

    estimatedDurationSeconds: 90,
  };

  await versioning.createSchemaVersion(v1_5_0);
  console.log('Data transformation migration version created');
}
