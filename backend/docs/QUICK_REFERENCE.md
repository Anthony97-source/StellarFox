# Data Versioning System - Quick Reference

## Commands

### Initialize System
```typescript
const versioning = new DataVersioningService(pool, logger);
await versioning.initializeVersioningTables();
```

### Create Version
```typescript
const version: SchemaVersion = { /* ... */ };
await versioning.createSchemaVersion(version);
```

### Check Status
```typescript
// Get active versions
const versions = await versioning.getActiveVersions();

// Get specific version
const v = await versioning.getSchemaVersion('1.0.0');

// Get deployment status
const env = await versioning.getDeploymentEnvironment('blue');
```

### Test Migration
```typescript
const tester = new MigrationTester(pool, logger);
const suite = await tester.testSchemaVersion(v1_1_0);
console.log(`${suite.passedTests}/${suite.totalTests} passed`);
```

### Check Compatibility
```typescript
const enforcer = new CompatibilityEnforcer(pool);
const report = await enforcer.checkCompatibility(v1_0_0, v1_1_0);
console.log(report.compatible); // true/false
```

### Create Plan
```typescript
const plan = await versioning.createMigrationPlan(
  '1.0.0',
  '1.1.0',
  MigrationMode.SAFE,
  false, // dryRun
);
```

### Execute Migration
```typescript
const executor = new MigrationExecutor(pool, logger);
const progress = await executor.execute(plan, lockStrategy);
console.log(`${progress.percentComplete}% complete`);
```

### Switch Traffic
```typescript
await versioning.switchBlueGreenDeployment('blue', 'green', 5000);
```

### Rollback
```typescript
await versioning.rollbackMigration(
  planId,
  'Critical issue detected',
  'ops@example.com',
);
```

## Schema Change Types

```
ADD_TABLE          Add new table
DROP_TABLE         Remove table
ADD_COLUMN         Add new column
DROP_COLUMN        Remove column
MODIFY_COLUMN      Change column type/constraints
INDEX_CHANGE       Create/modify/drop index
RENAME             Rename table or column
DATA_TRANSFORMATION  Migrate/transform data
```

## Compatibility Modes

```
NONE        No compatibility - requires full redeploy
BACKWARD    Old clients work with new schema (recommended)
FORWARD     New clients work with old schema
FULL        Fully compatible in both directions
```

## Migration Modes

```
STRICT         Fail on any error
SAFE           Continue on warnings (recommended)
DRY_RUN        Preview without changes
TRANSACTIONAL  Full rollback on failure
```

## Lock Strategies

```typescript
// Small tables
{ type: 'NONE', maxDurationSeconds: 10 }

// Medium tables
{ type: 'ROW_LEVEL', maxDurationSeconds: 60, batchSize: 5000 }

// Large tables
{ type: 'NONE', maxDurationSeconds: 300, batchSize: 1000, batchDelayMs: 500 }

// Indexes
CREATE INDEX CONCURRENTLY ...
```

## Common Patterns

### Add Optional Column (Backward Compatible)
```typescript
{
  upSql: `ALTER TABLE users ADD COLUMN new_field TEXT DEFAULT NULL;`,
  downSql: `ALTER TABLE users DROP COLUMN new_field;`,
  compatibilityMode: CompatibilityMode.BACKWARD,
}
```

### Add Required Column with Default (Backward Compatible)
```typescript
{
  upSql: `ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';`,
  downSql: `ALTER TABLE users DROP COLUMN status;`,
  compatibilityMode: CompatibilityMode.BACKWARD,
}
```

### Breaking Change - Shadow Column Pattern

**Version 1.1.0** (Backward compatible):
```typescript
{
  upSql: `
    ALTER TABLE users ADD COLUMN email_v2 TEXT;
    UPDATE users SET email_v2 = email;
    ALTER TABLE users ALTER COLUMN email_v2 SET NOT NULL;
  `,
  compatibilityMode: CompatibilityMode.BACKWARD,
  featureFlags: { 'deprecation_period_active': true }
}
```

**Version 2.0.0** (Breaking):
```typescript
{
  upSql: `
    ALTER TABLE users DROP COLUMN email;
    ALTER TABLE users RENAME COLUMN email_v2 TO email;
  `,
  compatibilityMode: CompatibilityMode.NONE,
}
```

### Large Table Migration

```typescript
const executor = new MigrationExecutor(pool);
await executor.executeBatchMigration(
  plan,
  10000,  // batch size
  100,    // delay between batches
);
```

### Create Index Concurrently

```typescript
{
  upSql: `CREATE INDEX CONCURRENTLY idx_name ON table(columns);`,
  downSql: `DROP INDEX CONCURRENTLY idx_name;`,
  lockStrategy: { type: 'NONE', maxDurationSeconds: 300 }
}
```

## Testing

### Create Test Case
```typescript
{
  testCases: [{
    name: 'Migration test',
    setup: 'INSERT INTO users VALUES (...)',
    migration: 'UPDATE users SET status = $1',
    validation: 'SELECT COUNT(*) FROM users WHERE status = $1',
    expectedRows: 1,
  }]
}
```

### Create Validation Check
```typescript
{
  postValidationChecks: [{
    name: 'No null emails',
    checkQuery: 'SELECT COUNT(*) FROM users WHERE email IS NULL',
    expectedResult: 0,
    severity: 'ERROR',
    errorMessage: 'Found users without email'
  }]
}
```

### Run Tests
```typescript
const tester = new MigrationTester(pool);
const suite = await tester.testSchemaVersion(version);
const report = await tester.generateTestCoverageReport(suite);
console.log(report);
```

## Events

```typescript
executor.on('stepStart', ({ step, total, name }) => {
  console.log(`Step ${step}/${total}: ${name}`);
});

executor.on('stepComplete', ({ step, durationMs, name }) => {
  console.log(`✓ ${name} (${durationMs}ms)`);
});

executor.on('failed', (progress) => {
  console.error('Migration failed:', progress.errors);
});

executor.on('complete', (progress) => {
  console.log('Migration complete: 100%');
});
```

## Monitoring

### Check Version Status
```typescript
const versions = await versioning.getActiveVersions();
versions.forEach(v => {
  console.log(`${v.version} (${v.state})`);
});
```

### Monitor Deployment
```typescript
const env = await versioning.getDeploymentEnvironment('green');
console.log(`Version: ${env.activeVersion}`);
console.log(`Health: ${env.healthStatus}`);
console.log(`Traffic: ${env.trafficPercentage}%`);
console.log(`Ready: ${env.readyForTraffic}`);
```

### Check Compatibility Matrix
```typescript
const matrix = await versioning.checkCompatibility('1.0.0', '1.1.0');
console.log(`Can upgrade: ${matrix.canUpgrade}`);
console.log(`Can downgrade: ${matrix.canDowngrade}`);
console.log(`Mode: ${matrix.compatibilityMode}`);
console.log(`Breaking changes: ${matrix.breakingChanges.length}`);
```

## Deployment Workflow

1. **Prepare**: Define version with tests
2. **Test**: Run test suite (100% pass)
3. **Verify**: Check compatibility report
4. **Plan**: Create migration plan
5. **DryRun**: Execute dry-run first
6. **Deploy**: Execute on green environment
7. **Validate**: Health checks pass
8. **Switch**: Gradual traffic migration (10% → 50% → 100%)
9. **Monitor**: Watch metrics for 1 hour
10. **Archive**: Mark old version as archived

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Lock contention | Reduce batch size, increase delay |
| Breaking changes | Use shadow column pattern |
| Test failure | Review test setup and validation |
| Compatibility error | Check compatibility mode |
| Migration timeout | Increase max duration or reduce batch size |
| Rollback blocked | Check rollback safeguards |

## Important Notes

⚠️ **Always:**
- Test in staging first
- Run dry-run on production
- Use gradual traffic switch
- Monitor for 1 hour after switch
- Keep old version available for rollback

⚠️ **Never:**
- Skip compatibility checks
- Deploy during peak hours
- Modify schema manually after versioning
- Ignore validation warnings
- Remove versions without archive

## Documentation

- [Complete Guide](./VERSIONING_SYSTEM_README.md)
- [Integration Guide](./INTEGRATION_GUIDE.md)
- [Data Versioning Docs](./DATA_VERSIONING.md)
- [Examples](../src/versioning/examples.ts)

## Quick Links

- **Initialize**: `versioning.initializeVersioningTables()`
- **Create**: `versioning.createSchemaVersion(version)`
- **Test**: `tester.testSchemaVersion(version)`
- **Execute**: `executor.execute(plan, lockStrategy)`
- **Switch**: `versioning.switchBlueGreenDeployment('blue', 'green')`
- **Rollback**: `versioning.rollbackMigration(planId, reason, user)`

---

**Pro Tip**: Store all version definitions in separate files under `src/versioning/versions/` for easy organization and version control.
