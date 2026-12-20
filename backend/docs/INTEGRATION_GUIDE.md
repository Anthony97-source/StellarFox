# Data Versioning System - Integration Guide

## Quick Start

### 1. Installation

The data versioning system is built-in. No additional packages needed.

```typescript
import {
  DataVersioningService,
  MigrationExecutor,
  CompatibilityEnforcer,
  MigrationTester,
} from '../versioning';
import { pool } from '../config/db';
```

### 2. Initialize in Your Application

```typescript
// In your app initialization (e.g., src/index.ts)

import { DataVersioningService } from './versioning';

async function initializeApp() {
  // Initialize versioning tables on first run
  const versioning = new DataVersioningService(pool, logger);
  await versioning.initializeVersioningTables();

  // Define your schema versions
  const v1_0_0 = defineSchemaVersion1_0_0();
  await versioning.createSchemaVersion(v1_0_0);

  console.log('Data versioning system initialized');
}
```

### 3. Define Your First Migration

```typescript
// In a new file: src/versioning/versions/v1.0.0.ts

import { SchemaVersion, VersionState, CompatibilityMode, MigrationMode } from '../versioning';

export const v1_0_0: SchemaVersion = {
  version: '1.0.0',
  state: VersionState.ACTIVE,
  createdAt: new Date(),
  description: 'Initial schema',

  changes: [
    {
      type: 'ADD_TABLE',
      table: 'users',
      description: 'Core users table',
      isBreakingChange: false,
    },
  ],

  compatibilityMode: CompatibilityMode.FULL,
  migrationMode: MigrationMode.SAFE,
  schemaHash: calculateHash(...),

  upSql: `
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `,

  downSql: `DROP TABLE users;`,

  testCases: [
    {
      name: 'Create user',
      setup: '',
      migration: 'INSERT INTO users ...',
      validation: 'SELECT COUNT(*) FROM users',
      expectedRows: 1,
    },
  ],

  postValidationChecks: [
    {
      name: 'Email is unique',
      checkQuery: `
        SELECT COUNT(*) FROM users
        GROUP BY email HAVING COUNT(*) > 1
      `,
      expectedResult: 0,
      severity: 'ERROR',
      errorMessage: 'Duplicate emails found',
    },
  ],

  lockStrategy: {
    type: 'NONE',
    maxDurationSeconds: 10,
  },
};
```

### 4. Add API Endpoints for Versioning

```typescript
// In src/routes/versioning.routes.ts

import { Router, Request, Response } from 'express';
import { DataVersioningService, CompatibilityEnforcer } from '../versioning';

const router = Router();
const versioning = new DataVersioningService(pool, logger);
const enforcer = new CompatibilityEnforcer(pool, logger);

// Get current active versions
router.get('/versions/active', async (req: Request, res: Response) => {
  try {
    const versions = await versioning.getActiveVersions();
    res.json({ versions });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

// Get specific version
router.get('/versions/:version', async (req: Request, res: Response) => {
  try {
    const version = await versioning.getSchemaVersion(req.params.version);
    if (!version) return res.status(404).json({ error: 'Version not found' });
    res.json(version);
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

// Check compatibility between versions
router.get('/compatibility/:from/:to', async (req: Request, res: Response) => {
  try {
    const fromVersion = await versioning.getSchemaVersion(req.params.from);
    const toVersion = await versioning.getSchemaVersion(req.params.to);

    if (!fromVersion || !toVersion) {
      return res.status(404).json({ error: 'Version not found' });
    }

    const report = await enforcer.checkCompatibility(fromVersion, toVersion);
    res.json(report);
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

// Get deployment environment status
router.get('/deployments/:environment', async (req: Request, res: Response) => {
  try {
    const env = await versioning.getDeploymentEnvironment(req.params.environment);
    if (!env) return res.status(404).json({ error: 'Environment not found' });
    res.json(env);
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

// Create migration plan (dry-run)
router.post('/migrations/plan', async (req: Request, res: Response) => {
  try {
    const { from, to } = req.body;
    const plan = await versioning.createMigrationPlan(from, to, 'DRY_RUN', true);
    res.json(plan);
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

export default router;
```

### 5. Integrate with Your Package.json Scripts

```json
{
  "scripts": {
    "migration:status": "node scripts/migration-status.js",
    "migration:test": "node scripts/migration-test.js",
    "migration:plan": "node scripts/migration-plan.js",
    "migration:execute": "node scripts/migration-execute.js --env green",
    "migration:switch": "node scripts/migration-switch.js --from blue --to green",
    "migration:rollback": "node scripts/migration-rollback.js --plan-id <id>"
  }
}
```

### 6. Create Helper Scripts

```typescript
// scripts/migration-status.js

import { DataVersioningService } from '../src/versioning';
import { pool } from '../src/config/db';

async function main() {
  const versioning = new DataVersioningService(pool, console);

  const versions = await versioning.getActiveVersions();
  console.log('Active versions:');
  versions.forEach((v) => {
    console.log(`  ${v.version} (${v.state}) - ${v.description}`);
  });

  const blue = await versioning.getDeploymentEnvironment('blue');
  const green = await versioning.getDeploymentEnvironment('green');

  console.log('\nDeployment environments:');
  console.log(`  Blue: ${blue?.activeVersion} (${blue?.healthStatus})`);
  console.log(`  Green: ${green?.activeVersion} (${green?.healthStatus})`);
}

main().catch(console.error);
```

## Integration Patterns

### Pattern 1: CI/CD Pipeline Integration

```yaml
# .github/workflows/migration.yml
name: Database Migration

on:
  pull_request:
    paths:
      - 'backend/src/versioning/**'

jobs:
  test-migration:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:15
        options: >-
          --health-cmd pg_isready
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
    steps:
      - uses: actions/checkout@v3

      - name: Setup Node.js
        uses: actions/setup-node@v3
        with:
          node-version: '18'

      - name: Install dependencies
        run: npm --prefix backend install

      - name: Run migration tests
        run: npm --prefix backend run test:versioning

      - name: Check compatibility
        run: npm --prefix backend run migration:check

      - name: Generate compatibility report
        run: npm --prefix backend run migration:report
```

### Pattern 2: Health Check Endpoint

```typescript
// In src/routes/health.routes.ts

router.get('/health/migrations', async (req: Request, res: Response) => {
  const versioning = new DataVersioningService(pool);

  try {
    // Check all deployment environments
    const blue = await versioning.getDeploymentEnvironment('blue');
    const green = await versioning.getDeploymentEnvironment('green');

    const isHealthy = blue?.healthStatus === 'HEALTHY' || green?.healthStatus === 'HEALTHY';

    res.json({
      status: isHealthy ? 'healthy' : 'unhealthy',
      blue: {
        version: blue?.activeVersion,
        health: blue?.healthStatus,
        traffic: blue?.trafficPercentage,
      },
      green: {
        version: green?.activeVersion,
        health: green?.healthStatus,
        traffic: green?.trafficPercentage,
      },
    });
  } catch (error) {
    res.status(503).json({
      status: 'error',
      error: (error as Error).message,
    });
  }
});
```

### Pattern 3: Migration Monitoring

```typescript
// In src/services/migration-monitor.service.ts

import { EventEmitter } from 'events';
import { MigrationExecutor } from '../versioning';

export class MigrationMonitor extends EventEmitter {
  private executor: MigrationExecutor;

  constructor(pool: Pool, private logger: any) {
    super();
    this.executor = new MigrationExecutor(pool, logger);
    this.setupListeners();
  }

  private setupListeners(): void {
    this.executor.on('stepStart', ({ step, total, name }) => {
      this.logger.info(`[Step ${step}/${total}] Starting: ${name}`);
      this.emit('step:start', { step, total, name });
    });

    this.executor.on('stepComplete', ({ step, durationMs, name }) => {
      this.logger.info(`[Step ${step}] Completed in ${durationMs}ms: ${name}`);
      this.emit('step:complete', { step, durationMs, name });
    });

    this.executor.on('failed', (progress) => {
      this.logger.error('Migration failed:', progress.errors);
      this.emit('migration:failed', progress);

      // Send alert
      this.sendAlert('Migration failed', progress.errors);
    });

    this.executor.on('complete', (progress) => {
      this.logger.info('Migration completed successfully');
      this.emit('migration:complete', progress);
    });
  }

  private sendAlert(title: string, details: string[]): void {
    // Send to Slack, PagerDuty, etc.
    this.logger.warn(`ALERT: ${title}`, details);
  }
}
```

### Pattern 4: Gradual Deployment

```typescript
// scripts/gradual-deployment.ts

import { DataVersioningService } from '../src/versioning';

async function gradualDeployment(
  fromVersion: string,
  toVersion: string,
  pool: Pool,
): Promise<void> {
  const versioning = new DataVersioningService(pool);

  // Phase 1: 10% traffic
  console.log('Phase 1: Routing 10% traffic to green...');
  await versioning.updateDeploymentEnvironment('green', {
    trafficPercentage: 10,
  });
  await versioning.updateDeploymentEnvironment('blue', {
    trafficPercentage: 90,
  });
  await wait(5 * 60 * 1000); // 5 minutes
  await checkMetrics();

  // Phase 2: 50% traffic
  console.log('Phase 2: Routing 50% traffic to green...');
  await versioning.updateDeploymentEnvironment('green', {
    trafficPercentage: 50,
  });
  await versioning.updateDeploymentEnvironment('blue', {
    trafficPercentage: 50,
  });
  await wait(10 * 60 * 1000); // 10 minutes
  await checkMetrics();

  // Phase 3: 100% traffic
  console.log('Phase 3: Full traffic switch to green...');
  await versioning.switchBlueGreenDeployment('blue', 'green');

  console.log('Gradual deployment completed successfully');
}
```

## Troubleshooting

### Issue: Migration Tables Not Found

**Solution:**
```typescript
const versioning = new DataVersioningService(pool);
await versioning.initializeVersioningTables();
```

### Issue: Lock Contention on Large Tables

**Solution:**
```typescript
const strategy: LockStrategy = {
  type: 'NONE',  // Drop locks entirely
  maxDurationSeconds: 300,
  batchSize: 500,  // Smaller batches
  batchDelayMs: 500,  // Longer delays
};

await executor.execute(plan, strategy);
```

### Issue: Incompatible Version Upgrade

**Solution:**
```typescript
// Check what's incompatible
const report = await enforcer.checkCompatibility(v1_0_0, v2_0_0);
console.log(report.breakingChanges);

// Use deprecation strategy instead
// 1. Release v1.5.0 with new column (shadow column)
// 2. Update clients to v1.5.0
// 3. Release v2.0.0 removing old column
```

## Performance Tuning

### Large Table Migrations

For tables with 100k+ rows:

```typescript
const strategy: LockStrategy = {
  type: 'ROW_LEVEL',
  maxDurationSeconds: 180,
  batchSize: 10000,  // Increase batch size
  batchDelayMs: 50,  // Minimal delay
  useAdvisoryLock: true,
};

const progress = await executor.executeBatchMigration(plan, 10000, 50);
```

### Index Creation on Large Tables

```sql
-- Use CONCURRENTLY for zero-downtime index creation
CREATE INDEX CONCURRENTLY idx_name ON table(columns);
```

### Monitoring Query Performance

```typescript
const duration = await executor.estimateMigrationDuration(plan);
console.log(`Estimated migration time: ${duration}ms`);
```

## Production Checklist

Before deploying to production:

- [ ] All tests pass (100% coverage)
- [ ] Backward compatibility verified
- [ ] Rollback plan tested successfully
- [ ] Load testing completed
- [ ] Blue-green environments ready
- [ ] Monitoring alerts configured
- [ ] Runbook documented
- [ ] On-call team notified
- [ ] Maintenance window (if needed) scheduled
- [ ] Stakeholders informed

## See Also

- [Data Versioning Documentation](./DATA_VERSIONING.md)
- [Migration Examples](../src/versioning/examples.ts)
- [API Reference](./API_REFERENCE.md)
- [Performance Tuning](./PERFORMANCE_TUNING.md)
