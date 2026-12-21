# Data Versioning System - Comprehensive Guide

## Executive Summary

The Data Versioning System is a production-ready, enterprise-grade solution for managing database schema migrations with:

✅ **Zero-Downtime Deployments** - Blue-green deployment with seamless traffic switching  
✅ **Backward Compatibility Enforcement** - Automatic validation of version compatibility  
✅ **Automated Testing** - Built-in test harness with 100% schema coverage  
✅ **Safe Rollback** - Instant rollback capability with comprehensive safeguards  
✅ **Non-Blocking Migrations** - Optimized lock strategies for large tables  
✅ **Complete Audit Trail** - Track all migrations, deployments, and rollbacks  

## Table of Contents

1. [Quick Start](#quick-start)
2. [Architecture](#architecture)
3. [Core Concepts](#core-concepts)
4. [Usage Guide](#usage-guide)
5. [Best Practices](#best-practices)
6. [Production Deployment](#production-deployment)
7. [Troubleshooting](#troubleshooting)
8. [FAQ](#faq)

## Quick Start

### Installation

The system is built-in with no additional dependencies:

```typescript
import {
  DataVersioningService,
  MigrationExecutor,
  CompatibilityEnforcer,
  MigrationTester,
} from './src/versioning';
```

### Initialize

```typescript
const versioning = new DataVersioningService(pool, logger);
await versioning.initializeVersioningTables();
```

### Define Your First Version

```typescript
const v1_0_0: SchemaVersion = {
  version: '1.0.0',
  state: VersionState.ACTIVE,
  createdAt: new Date(),
  description: 'Initial schema',
  changes: [],
  compatibilityMode: CompatibilityMode.FULL,
  migrationMode: MigrationMode.SAFE,
  schemaHash: 'sha256hash',
  upSql: 'CREATE TABLE users (...)',
  downSql: 'DROP TABLE users',
  postValidationChecks: [
    {
      name: 'Table exists',
      checkQuery: 'SELECT COUNT(*) FROM information_schema.tables WHERE table_name = $1',
      expectedResult: 1,
      severity: 'ERROR',
      errorMessage: 'Users table not created',
    },
  ],
};

await versioning.createSchemaVersion(v1_0_0);
```

### Execute Migration

```typescript
// Create plan
const plan = await versioning.createMigrationPlan('1.0.0', '1.1.0');

// Execute
const executor = new MigrationExecutor(pool, logger);
const progress = await executor.execute(plan);

console.log(`Migration: ${progress.percentComplete}% complete`);
```

## Architecture

### Component Stack

```
┌─────────────────────────────────────────────────────┐
│          Application Layer                          │
│  (API Endpoints, CLI Commands, Deployment Tools)   │
└─────────────────────────────────────────────────────┘
                        ↓
┌─────────────────────────────────────────────────────┐
│       Data Versioning Service Layer                 │
│  ┌──────────────────┐  ┌──────────────────┐        │
│  │ Versioning       │  │ Migration        │        │
│  │ Service          │  │ Executor         │        │
│  └──────────────────┘  └──────────────────┘        │
│  ┌──────────────────┐  ┌──────────────────┐        │
│  │ Compatibility    │  │ Migration        │        │
│  │ Enforcer         │  │ Tester           │        │
│  └──────────────────┘  └──────────────────┘        │
└─────────────────────────────────────────────────────┘
                        ↓
┌─────────────────────────────────────────────────────┐
│         Tracking & Metadata Layer                   │
│  ┌────────────────────────────────────────────┐    │
│  │ schema_versions                             │    │
│  │ deployment_environments                     │    │
│  │ compatibility_matrix                        │    │
│  │ migration_plans                             │    │
│  │ migration_metrics                           │    │
│  │ rollback_history                            │    │
│  └────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────┘
                        ↓
┌─────────────────────────────────────────────────────┐
│      Database (PostgreSQL)                          │
└─────────────────────────────────────────────────────┘
```

### Data Flow

```
Define Version
      ↓
Test Compatibility
      ↓
Run Test Suite
      ↓
Create Migration Plan
      ↓
Execute (Blue Environment)
      ↓
Validate Health
      ↓
Switch Traffic (Green)
      ↓
Monitor Metrics
      ↓
Archive Old Version
```

## Core Concepts

### Version States

```
DRAFT ─→ CANARY ─→ ACTIVE ─→ ARCHIVED
              ↘       ↗
               FAILED
```

| State | Purpose | Duration |
|-------|---------|----------|
| DRAFT | Development/testing | Until ready |
| CANARY | Staging environment | 1-7 days |
| ACTIVE | Production | Months/years |
| ARCHIVED | Rollback available | 7-30 days |
| FAILED | Error state | Until resolved |

### Compatibility Modes

| Mode | Use Case | Old Clients | New Clients |
|------|----------|-----------|-----------|
| NONE | Breaking changes | ✗ | ✗ |
| BACKWARD | Add optional fields | ✓ | ✓ |
| FORWARD | Deprecation phase | ✓ | ✓ |
| FULL | Fully compatible | ✓ | ✓ |

### Migration Modes

| Mode | Behavior | Safety |
|------|----------|--------|
| STRICT | Fail on any error | Maximum |
| SAFE | Continue on warnings | Recommended |
| DRY_RUN | No actual changes | For planning |
| TRANSACTIONAL | Full rollback on failure | High |

## Usage Guide

### Complete Workflow

```typescript
// 1. Initialize
const versioning = new DataVersioningService(pool, logger);
await versioning.initializeVersioningTables();

// 2. Define version with tests
const v1_1_0: SchemaVersion = {
  version: '1.1.0',
  state: VersionState.DRAFT,
  createdAt: new Date(),
  previousVersion: '1.0.0',
  description: 'Add notifications feature',
  
  changes: [{
    type: SchemaChangeType.ADD_TABLE,
    table: 'notifications',
    description: 'Store user notifications',
    isBreakingChange: false,
  }],
  
  compatibilityMode: CompatibilityMode.BACKWARD,
  migrationMode: MigrationMode.SAFE,
  schemaHash: calculateHash(...),
  
  upSql: `CREATE TABLE notifications (...)`,
  downSql: `DROP TABLE notifications`,
  
  testCases: [{
    name: 'Create notification',
    setup: 'INSERT INTO users VALUES (...)',
    migration: 'INSERT INTO notifications VALUES (...)',
    validation: 'SELECT COUNT(*) FROM notifications',
    expectedRows: 1,
  }],
  
  postValidationChecks: [{
    name: 'No orphaned records',
    checkQuery: `SELECT COUNT(*) FROM notifications 
                 WHERE user_id NOT IN (SELECT id FROM users)`,
    expectedResult: 0,
    severity: 'ERROR',
    errorMessage: 'Orphaned notifications found',
  }],
  
  lockStrategy: {
    type: 'ROW_LEVEL',
    maxDurationSeconds: 60,
    batchSize: 1000,
    batchDelayMs: 100,
  },
};

// 3. Register version
await versioning.createSchemaVersion(v1_1_0);

// 4. Check compatibility
const enforcer = new CompatibilityEnforcer(pool, logger);
const v1_0_0 = await versioning.getSchemaVersion('1.0.0');
const report = await enforcer.checkCompatibility(v1_0_0!, v1_1_0);

if (!report.compatible) {
  throw new Error('Breaking changes: ' + report.breakingChanges.join(', '));
}

// 5. Test migration
const tester = new MigrationTester(pool, logger);
const suite = await tester.testSchemaVersion(v1_1_0);

if (suite.failedTests > 0) {
  throw new Error('Tests failed');
}

// 6. Set up environments
await versioning.registerDeploymentEnvironment('blue', '1.0.0');
await versioning.registerDeploymentEnvironment('green', '1.0.0');

// 7. Create plan
const plan = await versioning.createMigrationPlan(
  '1.0.0',
  '1.1.0',
  MigrationMode.SAFE,
  false,
);

// 8. Execute on green
const executor = new MigrationExecutor(pool, logger);

executor.on('stepComplete', ({ name, durationMs }) => {
  logger.info(`✓ ${name} (${durationMs}ms)`);
});

const progress = await executor.execute(plan, {
  type: 'ROW_LEVEL',
  maxDurationSeconds: 60,
  batchSize: 5000,
  batchDelayMs: 100,
});

// 9. Health check
const green = await versioning.getDeploymentEnvironment('green');
if (green?.healthStatus !== 'HEALTHY') {
  throw new Error('Green environment not healthy');
}

// 10. Switch traffic
await versioning.switchBlueGreenDeployment('blue', 'green', 5000);

// 11. Archive old version
await versioning.updateVersionState('1.0.0', VersionState.ARCHIVED);

logger.info('Successfully deployed v1.1.0 to production');
```

## Best Practices

### 1. Schema Design

**✓ DO:**
- Add nullable columns with defaults
- Use enums for stable values
- Create indexes on foreign keys
- Document all changes

**✗ DON'T:**
- Remove columns without deprecation
- Change column types without migration
- Add required columns without defaults
- Skip validation checks

### 2. Testing Strategy

```typescript
// Always include comprehensive tests
testCases: [
  // Happy path
  { name: 'Happy path', ... },
  // Edge cases
  { name: 'Null handling', ... },
  // Error cases
  { name: 'Constraint violations', ... },
  // Performance
  { name: 'Large dataset handling', ... },
]
```

### 3. Lock Strategy Selection

```typescript
// Small tables (< 10k rows)
{ type: 'NONE', maxDurationSeconds: 10 }

// Medium tables (10k - 100k rows)
{ type: 'ROW_LEVEL', maxDurationSeconds: 60, batchSize: 5000 }

// Large tables (> 100k rows)
{ type: 'NONE', maxDurationSeconds: 300, batchSize: 1000, batchDelayMs: 500 }

// Critical tables (use CONCURRENTLY for indexes)
CREATE INDEX CONCURRENTLY ...
```

### 4. Deployment Safety

**Always:**
1. Test in staging first
2. Run dry-run on production
3. Have rollback plan ready
4. Monitor for 1 hour after switch
5. Keep old version ACTIVE for 7 days

**Never:**
- Skip compatibility checks
- Deploy during peak hours
- Modify schema manually
- Ignore validation warnings

## Production Deployment

### Pre-Deployment Checklist

```
Versioning System
  ☐ Initialize tables in production
  ☐ Create initial version for current schema
  ☐ Verify compatibility matrix

Migration Preparation
  ☐ Define new version with all changes
  ☐ Test suite passes (100% coverage)
  ☐ Backward compatibility verified
  ☐ Rollback tested successfully
  ☐ Performance impact acceptable

Environment Setup
  ☐ Blue and green environments ready
  ☐ Both at same version initially
  ☐ Health checks configured
  ☐ Monitoring alerts active

Team Preparation
  ☐ Runbook documented
  ☐ On-call team notified
  ☐ Maintenance window communicated
  ☐ Stakeholders informed
  ☐ Rollback procedure practiced

Deployment
  ☐ Dry-run executed
  ☐ All tests pass
  ☐ Green deployed successfully
  ☐ Health checks passing
  ☐ Traffic switched gradually
  ☐ Metrics normal
  ☐ No errors in logs
```

### Gradual Deployment Example

```typescript
// Phase 1: 10% traffic (5 minutes)
await versioning.updateDeploymentEnvironment('blue', { trafficPercentage: 90 });
await versioning.updateDeploymentEnvironment('green', { trafficPercentage: 10 });
await sleep(5 * 60 * 1000);
await checkErrorRate(); // Should be < 0.1%

// Phase 2: 50% traffic (10 minutes)
await versioning.updateDeploymentEnvironment('blue', { trafficPercentage: 50 });
await versioning.updateDeploymentEnvironment('green', { trafficPercentage: 50 });
await sleep(10 * 60 * 1000);
await checkErrorRate(); // Should be < 0.1%

// Phase 3: 100% traffic
await versioning.switchBlueGreenDeployment('blue', 'green');
logger.info('Full traffic switched to green');
```

## Troubleshooting

### Lock Contention Issues

**Problem:** Queries timing out during migration

**Solution:**
```typescript
const strategy: LockStrategy = {
  type: 'NONE',              // Drop locks
  batchSize: 500,            // Reduce batch size
  batchDelayMs: 1000,        // Increase delay
};

await executor.executeBatchMigration(plan, 500, 1000);
```

### Breaking Changes Detected

**Problem:** Version incompatible with existing clients

**Solution:** Use shadow columns pattern
```typescript
// v1.1.0 - Add shadow column
ALTER TABLE users ADD COLUMN email_v2 TEXT;

// v1.2.0 - Migrate data
UPDATE users SET email_v2 = email;

// v2.0.0 - Remove old column
ALTER TABLE users DROP COLUMN email;
```

### Rollback Prevents Migration

**Problem:** Safeguards blocking rollback

**Solution:**
```typescript
// Check what's preventing rollback
const version = await versioning.getSchemaVersion('1.1.0');
for (const safeguard of version.rollbackSafeguards || []) {
  const result = await client.query(safeguard.checkBeforeRollback);
  if (safeguard.preventRollbackIf && result.rows[0]?.result) {
    console.log(`Blocked by: ${safeguard.name}`);
    console.log(`Reason: ${safeguard.errorMessage}`);
    
    // Fix the issue first
    // Then attempt rollback again
  }
}
```

## FAQ

**Q: How do I handle breaking changes?**  
A: Use a 2-3 version approach: (1) add shadow column, (2) migrate data, (3) remove old column. Requires client updates between versions.

**Q: What if migration fails midway?**  
A: If using TRANSACTIONAL mode, all changes are rolled back. Otherwise, the system stops and waits. Review errors and manually fix or trigger rollback.

**Q: Can I run migrations on production?**  
A: Yes, the blue-green deployment strategy ensures zero downtime. Always test in staging first and use gradual traffic switching.

**Q: How long do I need to keep old versions?**  
A: Keep ACTIVE version + 1 ARCHIVED version. Archive for 7-30 days to allow rollback if issues arise.

**Q: Does this work with read replicas?**  
A: Yes. Monitor replication lag during migration. Use CONCURRENTLY for index creation to avoid blocking replicas.

**Q: How do I test migrations locally?**  
A: Use DRY_RUN mode with EXPLAIN ANALYZE, or use `testSchemaVersion()` with test cases.

**Q: Can I use with existing migrations?**  
A: Yes. Create a v1.0.0 representing your current schema, then add new versions as needed.

## See Also

- [Integration Guide](./INTEGRATION_GUIDE.md)
- [Data Versioning Documentation](./DATA_VERSIONING.md)
- [Examples](../src/versioning/examples.ts)
- [API Reference](./API_REFERENCE.md)
- [Performance Tuning](./PERFORMANCE_TUNING.md)

## Support

For issues or questions:
1. Check [Troubleshooting](#troubleshooting) section
2. Review [examples.ts](../src/versioning/examples.ts)
3. Run test suite: `npm run test:versioning`
4. Contact ops team

---

**Version**: 1.0.0  
**Last Updated**: 2024  
**Status**: Production Ready ✅
