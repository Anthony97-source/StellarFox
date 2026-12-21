# Data Versioning System Documentation

## Overview

The Data Versioning System provides a comprehensive solution for managing database schema migrations with:

- **Zero-Downtime Deployments**: Blue-green deployment strategy with traffic switching
- **Backward Compatibility Enforcement**: Automatic validation of compatibility between versions
- **Automated Testing**: Built-in test harness for migration validation
- **Dry-Run Capability**: Preview migrations without applying changes
- **Rollback Support**: Safe rollback with comprehensive safeguards
- **Non-Blocking Migrations**: Lock strategy optimization for large table operations
- **Migration Metrics**: Track performance and impact of schema changes

## Architecture

### Core Components

1. **Data Versioning Service** (`versioning.service.ts`)
   - Manages schema versions and their lifecycle
   - Tracks deployment environments (blue/green)
   - Coordinates migration execution
   - Maintains compatibility matrix

2. **Migration Executor** (`migration-executor.ts`)
   - Executes migration plans with progress tracking
   - Supports dry-run, transactional, and batch modes
   - Monitors lock contention and performance
   - Provides event-based progress updates

3. **Compatibility Enforcer** (`compatibility-enforcer.ts`)
   - Validates backward/forward compatibility
   - Enforces compatibility rules
   - Detects breaking changes
   - Generates compatibility reports

4. **Migration Tester** (`migration-tester.ts`)
   - Automated test execution
   - Schema integrity validation
   - Performance testing
   - Test coverage reporting

## Key Concepts

### Version States

```
DRAFT → CANARY → ACTIVE → ARCHIVED
              ↘        ↗
               FAILED
```

- **DRAFT**: Version created but not deployed
- **CANARY**: Tested in canary/staging environment
- **ACTIVE**: Production version serving traffic
- **ARCHIVED**: Previous version kept for rollback
- **FAILED**: Deployment failed, requires investigation
- **DEPRECATED**: Scheduled for removal

### Compatibility Modes

- **NONE**: No compatibility support, requires all clients to upgrade
- **BACKWARD**: New schema compatible with old clients (recommended)
- **FORWARD**: Old clients can work with new data format
- **FULL**: Complete compatibility in both directions

### Migration Modes

- **STRICT**: Fail fast on any error
- **SAFE**: Continue on warnings, stop on errors (recommended)
- **DRY_RUN**: Analyze without applying changes
- **TRANSACTIONAL**: Execute in transaction with rollback capability

## Usage Guide

### 1. Initialize Versioning System

```typescript
import { DataVersioningService } from './versioning';
import { pool } from './config/db';

const versioning = new DataVersioningService(pool, logger);

// Initialize tracking tables
await versioning.initializeVersioningTables();
```

### 2. Define Schema Versions

```typescript
import { SchemaVersion, VersionState, CompatibilityMode, SchemaChangeType } from './versioning';

const v1_1_0: SchemaVersion = {
  version: '1.1.0',
  state: VersionState.DRAFT,
  createdAt: new Date(),
  previousVersion: '1.0.0',
  description: 'Add notifications feature',
  
  changes: [
    {
      type: SchemaChangeType.ADD_TABLE,
      table: 'notifications',
      description: 'New notifications table',
      isBreakingChange: false,
    },
    {
      type: SchemaChangeType.ADD_COLUMN,
      table: 'users',
      column: 'notification_preferences',
      description: 'Store notification settings',
      isBreakingChange: false,
    },
  ],
  
  compatibilityMode: CompatibilityMode.BACKWARD,
  migrationMode: MigrationMode.SAFE,
  schemaHash: calculateSchemaHash(...),
  
  upSql: `
    CREATE TABLE notifications (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    
    ALTER TABLE users ADD COLUMN notification_preferences JSONB DEFAULT '{}';
    CREATE INDEX idx_notifications_user_read ON notifications(user_id, read_at);
  `,
  
  downSql: `
    ALTER TABLE users DROP COLUMN notification_preferences;
    DROP TABLE notifications;
  `,
  
  testCases: [
    {
      name: 'Create notification',
      setup: 'INSERT INTO users VALUES (...)',
      migration: 'INSERT INTO notifications ...',
      validation: 'SELECT COUNT(*) as count FROM notifications',
      expectedRows: 1,
    },
  ],
  
  preValidationChecks: [
    {
      name: 'No orphaned user_ids',
      checkQuery: 'SELECT COUNT(*) FROM notifications WHERE user_id NOT IN (SELECT id FROM users)',
      expectedResult: 0,
      severity: 'ERROR',
      errorMessage: 'Found orphaned notification user_ids',
    },
  ],
  
  postValidationChecks: [
    {
      name: 'All users have preferences',
      checkQuery: 'SELECT COUNT(*) FROM users WHERE notification_preferences IS NULL',
      expectedResult: 0,
      severity: 'WARNING',
      errorMessage: 'Some users missing notification preferences',
    },
  ],
  
  lockStrategy: {
    type: 'ROW_LEVEL',
    maxDurationSeconds: 30,
    batchSize: 1000,
    useAdvisoryLock: true,
    batchDelayMs: 100,
  },
};

await versioning.createSchemaVersion(v1_1_0);
```

### 3. Validate Compatibility

```typescript
const enforcer = new CompatibilityEnforcer(pool, logger);

const report = await enforcer.checkCompatibility(v1_0_0, v1_1_0);

if (!report.compatible) {
  console.error('Breaking changes detected:', report.breakingChanges);
  // Address breaking changes
}

// Save for documentation
const markdown = await enforcer.generateCompatibilityReport(v1_0_0, v1_1_0);
console.log(markdown);
```

### 4. Test Migration

```typescript
const tester = new MigrationTester(pool, logger);

// Run test suite
const suite = await tester.testSchemaVersion(v1_1_0);

console.log(`Tests passed: ${suite.passedTests}/${suite.totalTests}`);
console.log(`Coverage: ${suite.coveragePercent}%`);

// Generate report
const testReport = await tester.generateTestCoverageReport(suite);

// Test rollback capability
const canRollback = await tester.testRollbackCapability(v1_1_0);
if (!canRollback) {
  throw new Error('Rollback test failed!');
}

// Validate schema integrity
const integrity = await tester.testSchemaIntegrity(v1_1_0);
if (!integrity.valid) {
  throw new Error('Schema integrity issues: ' + integrity.errors.join(', '));
}
```

### 5. Create Deployment Plan

```typescript
// Set up blue-green environments
await versioning.registerDeploymentEnvironment('blue', '1.0.0');
await versioning.registerDeploymentEnvironment('green', '1.0.0');

// Update green to new version
await versioning.updateDeploymentEnvironment('green', {
  state: DeploymentState.INITIALIZING,
});

// Create migration plan
const plan = await versioning.createMigrationPlan(
  '1.0.0',  // fromVersion
  '1.1.0',  // toVersion
  MigrationMode.SAFE,
  false,    // dryRun
);
```

### 6. Execute Migration

```typescript
const executor = new MigrationExecutor(pool, logger);

// Monitor progress
executor.on('stepStart', ({ step, total, name }) => {
  console.log(`Step ${step}/${total}: ${name}`);
});

executor.on('stepComplete', ({ step, durationMs }) => {
  console.log(`  ✓ Completed in ${durationMs}ms`);
});

executor.on('failed', (progress) => {
  console.error('Migration failed!', progress.errors);
});

// Execute with lock strategy for safety
const progress = await executor.execute(plan, {
  type: 'ROW_LEVEL',
  maxDurationSeconds: 60,
  batchSize: 5000,
  useAdvisoryLock: true,
  batchDelayMs: 100,
});

console.log(`Migration completed: ${progress.percentComplete}%`);
```

### 7. Blue-Green Switch

```typescript
// Wait for validation and health checks
const green = await versioning.getDeploymentEnvironment('green');
if (green?.healthStatus !== HealthStatus.HEALTHY) {
  throw new Error('Green environment not healthy');
}

// Switch traffic from blue to green (zero downtime)
const switched = await versioning.switchBlueGreenDeployment(
  'blue',
  'green',
  5000,  // 5 second grace period for in-flight requests
);

if (!switched) {
  throw new Error('Failed to switch to green');
}

console.log('Traffic switched to green environment');

// Mark old version as archived after stabilization
await versioning.updateVersionState('1.0.0', VersionState.ARCHIVED);
```

### 8. Rollback if Needed

```typescript
// Monitor for issues
await new Promise((resolve) => setTimeout(resolve, 60000)); // Wait 1 minute

const issues = await checkForCriticalIssues();
if (issues.length > 0) {
  console.error('Critical issues detected, initiating rollback');
  
  const rollbackSuccess = await versioning.rollbackMigration(
    plan.id,
    `Critical issues: ${issues.join(', ')}`,
    'ops-team@example.com',
  );
  
  if (!rollbackSuccess) {
    throw new Error('Rollback failed!');
  }
  
  console.log('Successfully rolled back to previous version');
}
```

## Best Practices

### Schema Design

1. **Always add NOT NULL columns with defaults**
   ```sql
   -- Good: backward compatible
   ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
   
   -- Bad: breaks existing clients
   ALTER TABLE users ADD COLUMN status TEXT NOT NULL;
   ```

2. **Use enum types for stability**
   ```sql
   CREATE TYPE user_status AS ENUM ('active', 'inactive', 'suspended');
   ALTER TABLE users ADD COLUMN status user_status DEFAULT 'active';
   ```

3. **Plan for data transformations**
   ```typescript
   {
     type: SchemaChangeType.DATA_TRANSFORMATION,
     table: 'users',
     description: 'Normalize email addresses',
     isBreakingChange: false,
   }
   ```

### Migration Strategy

1. **Test in staging first**
   ```typescript
   // 1. Dry run on staging
   const dryRunPlan = await versioning.createMigrationPlan(
     '1.0.0',
     '1.1.0',
     MigrationMode.DRY_RUN,
     true,  // dryRun
   );
   
   // 2. Full test in staging environment
   // 3. Production deployment with blue-green
   ```

2. **Use batch operations for large tables**
   ```typescript
   const progress = await executor.executeBatchMigration(
     plan,
     10000,  // 10k rows per batch
     500,    // 500ms delay between batches
   );
   ```

3. **Monitor lock contention**
   ```typescript
   executor.on('stepComplete', ({ name, durationMs }) => {
     if (durationMs > expectedDuration * 1.5) {
       logger.warn(`Step ${name} exceeded expected time: ${durationMs}ms`);
     }
   });
   ```

### Deployment Safety

1. **Always have rollback plan**
   - Test rollback before production
   - Keep previous version ACTIVE during stabilization period
   - Monitor for 1-2 hours before archiving

2. **Gradual traffic switch**
   ```typescript
   // Switch 10% of traffic
   await versioning.updateDeploymentEnvironment('blue', {
     trafficPercentage: 90,
   });
   await versioning.updateDeploymentEnvironment('green', {
     trafficPercentage: 10,
   });
   
   // Monitor for 5 minutes
   await monitorErrors();
   
   // Switch remaining traffic
   await versioning.switchBlueGreenDeployment('blue', 'green');
   ```

3. **Document everything**
   - Maintain migration runbooks
   - Document compatibility matrix
   - Track all rollbacks with reasons

## Troubleshooting

### Migration Stuck Due to Lock Contention

```typescript
// Adjust lock strategy
const strategy: LockStrategy = {
  type: 'NONE',  // Drop locks if not critical
  maxDurationSeconds: 120,
  batchSize: 100,  // Reduce batch size
  batchDelayMs: 1000,  // Increase delay between batches
};

executor.execute(plan, strategy);
```

### Breaking Changes Detected

```typescript
// If backward compatibility is not achievable:

// Option 1: Create shadow column
{
  type: SchemaChangeType.ADD_COLUMN,
  table: 'users',
  column: 'email_v2',  // New column with new logic
  description: 'Support for new email format',
  isBreakingChange: false,
}

// Option 2: Deprecation period (feature flag)
{
  version: '1.1.0',
  featureFlags: {
    'old_email_format_active': true,
    'new_email_format_active': false,
  },
}

// Option 3: API versioning
// Keep old endpoints working, add new versioned endpoints
```

### Rollback Safeguards Preventing Rollback

```typescript
// Check safeguards
const version = await versioning.getSchemaVersion('1.1.0');
for (const safeguard of version.rollbackSafeguards || []) {
  const result = await client.query(safeguard.checkBeforeRollback);
  if (safeguard.preventRollbackIf && result.rows[0]?.result) {
    console.error(`Rollback prevented by: ${safeguard.name}`);
    console.log(`Reason: ${safeguard.errorMessage}`);
    
    // Manually resolve issue before rollback
  }
}
```

## Monitoring

### Key Metrics

```typescript
interface MigrationMetrics {
  version: string;
  deploymentEnvironment: string;
  totalDurationMs: number;        // How long migration took
  dataScannedRecords: number;     // Records examined
  dataModifiedRecords: number;    // Records changed
  peakMemoryMb: number;           // Memory usage
  peakCpuPercent: number;         // CPU usage
  lockContentionMs: number;       // Time blocked on locks
  replicationLagSeconds?: number; // If using replication
  failureRate: number;            // 0-1, errors/attempts
  rollbackCount: number;          // Times rolled back
}
```

### Health Checks

```typescript
// Before switching traffic
const health = await versioning.getDeploymentEnvironment('green');

if (
  health?.healthStatus === HealthStatus.HEALTHY &&
  health?.activeConnections > 0 &&
  health?.readyForTraffic
) {
  // Safe to switch
}
```

## See Also

- [Migration Examples](./examples/migrations/)
- [Compatibility Rules](./compatibility-rules.md)
- [Performance Tuning](./performance-tuning.md)
- [Disaster Recovery](./disaster-recovery.md)
