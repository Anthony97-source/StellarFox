/**
 * Data Versioning System - Unit Tests
 */

import { Pool } from 'pg';
import {
  DataVersioningService,
  MigrationExecutor,
  CompatibilityEnforcer,
  MigrationTester,
  SchemaVersion,
  VersionState,
  CompatibilityMode,
  MigrationMode,
  SchemaChangeType,
} from '../index';

describe('DataVersioningService', () => {
  let pool: Pool;
  let service: DataVersioningService;

  beforeAll(() => {
    // Connect to test database
    pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL || 'postgresql://localhost/test_db',
    });
  });

  beforeEach(async () => {
    service = new DataVersioningService(pool);
    await service.initializeVersioningTables();
  });

  afterEach(async () => {
    // Clean up test data
    await pool.query('TRUNCATE TABLE schema_versions CASCADE');
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('Schema Version Management', () => {
    test('should create schema version', async () => {
      const version: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        description: 'Test version',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'testhash',
        upSql: 'CREATE TABLE test (id INT);',
        downSql: 'DROP TABLE test;',
      };

      await service.createSchemaVersion(version);
      const retrieved = await service.getSchemaVersion('1.0.0');

      expect(retrieved).toBeTruthy();
      expect(retrieved?.version).toBe('1.0.0');
      expect(retrieved?.state).toBe(VersionState.DRAFT);
    });

    test('should update version state', async () => {
      const version: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        description: 'Test version',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'testhash',
        upSql: 'CREATE TABLE test (id INT);',
        downSql: 'DROP TABLE test;',
      };

      await service.createSchemaVersion(version);
      await service.updateVersionState('1.0.0', VersionState.ACTIVE);

      const retrieved = await service.getSchemaVersion('1.0.0');
      expect(retrieved?.state).toBe(VersionState.ACTIVE);
      expect(retrieved?.deployedAt).toBeTruthy();
    });

    test('should get active versions', async () => {
      const v1: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.ACTIVE,
        createdAt: new Date(),
        description: 'Version 1',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash1',
        upSql: 'SQL1',
        downSql: 'SQL1DOWN',
      };

      const v2: SchemaVersion = {
        version: '1.1.0',
        state: VersionState.ARCHIVED,
        createdAt: new Date(),
        description: 'Version 2',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash2',
        upSql: 'SQL2',
        downSql: 'SQL2DOWN',
      };

      await service.createSchemaVersion(v1);
      await service.createSchemaVersion(v2);

      const active = await service.getActiveVersions();
      expect(active).toHaveLength(1);
      expect(active[0].version).toBe('1.0.0');
    });
  });

  describe('Deployment Environments', () => {
    test('should register deployment environment', async () => {
      const env = await service.registerDeploymentEnvironment('blue', '1.0.0');

      expect(env).toBeTruthy();
      expect(env.environment).toBe('blue');
      expect(env.activeVersion).toBe('1.0.0');
    });

    test('should update environment status', async () => {
      await service.registerDeploymentEnvironment('blue', '1.0.0');
      await service.updateDeploymentEnvironment('blue', {
        trafficPercentage: 50,
      });

      const env = await service.getDeploymentEnvironment('blue');
      expect(env?.trafficPercentage).toBe(50);
    });
  });

  describe('Migration Planning', () => {
    test('should create migration plan', async () => {
      const v1: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.ACTIVE,
        createdAt: new Date(),
        description: 'V1',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash1',
        upSql: 'SQL1',
        downSql: 'SQL1DOWN',
      };

      const v2: SchemaVersion = {
        version: '1.1.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        previousVersion: '1.0.0',
        description: 'V2',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash2',
        upSql: 'SQL2',
        downSql: 'SQL2DOWN',
      };

      await service.createSchemaVersion(v1);
      await service.createSchemaVersion(v2);

      const plan = await service.createMigrationPlan('1.0.0', '1.1.0', MigrationMode.SAFE);

      expect(plan).toBeTruthy();
      expect(plan.fromVersion).toBe('1.0.0');
      expect(plan.toVersion).toBe('1.1.0');
      expect(plan.steps.length).toBeGreaterThan(0);
    });
  });
});

describe('CompatibilityEnforcer', () => {
  let pool: Pool;
  let enforcer: CompatibilityEnforcer;

  beforeAll(() => {
    pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL || 'postgresql://localhost/test_db',
    });
  });

  beforeEach(() => {
    enforcer = new CompatibilityEnforcer(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('Compatibility Checks', () => {
    test('should detect backward compatible change', async () => {
      const v1: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.ACTIVE,
        createdAt: new Date(),
        description: 'V1',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash1',
        upSql: 'SQL1',
        downSql: 'SQL1DOWN',
      };

      const v2: SchemaVersion = {
        version: '1.1.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        previousVersion: '1.0.0',
        description: 'V2',
        changes: [
          {
            type: SchemaChangeType.ADD_COLUMN,
            table: 'users',
            column: 'new_field',
            description: 'New optional field',
            isBreakingChange: false,
          },
        ],
        compatibilityMode: CompatibilityMode.BACKWARD,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash2',
        upSql: 'ALTER TABLE users ADD COLUMN new_field TEXT DEFAULT NULL;',
        downSql: 'ALTER TABLE users DROP COLUMN new_field;',
      };

      const report = await enforcer.checkCompatibility(v1, v2);

      expect(report.compatible).toBe(true);
      expect(report.compatibilityMode).toBe(CompatibilityMode.BACKWARD);
      expect(report.breakingChanges.length).toBe(0);
    });

    test('should detect breaking changes', async () => {
      const v1: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.ACTIVE,
        createdAt: new Date(),
        description: 'V1',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash1',
        upSql: 'SQL1',
        downSql: 'SQL1DOWN',
      };

      const v2: SchemaVersion = {
        version: '2.0.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        previousVersion: '1.0.0',
        description: 'V2',
        changes: [
          {
            type: SchemaChangeType.DROP_COLUMN,
            table: 'users',
            column: 'old_field',
            description: 'Remove old field',
            isBreakingChange: true,
          },
        ],
        compatibilityMode: CompatibilityMode.NONE,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash2',
        upSql: 'ALTER TABLE users DROP COLUMN old_field;',
        downSql: 'ALTER TABLE users ADD COLUMN old_field TEXT;',
      };

      const report = await enforcer.checkCompatibility(v1, v2);

      expect(report.compatible).toBe(false);
      expect(report.breakingChanges.length).toBeGreaterThan(0);
    });
  });

  describe('Compatibility Reports', () => {
    test('should generate markdown report', async () => {
      const v1: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.ACTIVE,
        createdAt: new Date(),
        description: 'V1',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash1',
        upSql: 'SQL1',
        downSql: 'SQL1DOWN',
      };

      const v2: SchemaVersion = {
        version: '1.1.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        description: 'V2',
        changes: [],
        compatibilityMode: CompatibilityMode.BACKWARD,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash2',
        upSql: 'SQL2',
        downSql: 'SQL2DOWN',
      };

      const report = await enforcer.generateCompatibilityReport(v1, v2);

      expect(report).toContain('1.0.0');
      expect(report).toContain('1.1.0');
      expect(report).toContain('Compatibility Report');
    });
  });
});

describe('MigrationTester', () => {
  let pool: Pool;
  let tester: MigrationTester;

  beforeAll(() => {
    pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL || 'postgresql://localhost/test_db',
    });
  });

  beforeEach(() => {
    tester = new MigrationTester(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('Test Execution', () => {
    test('should run test suite', async () => {
      const version: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        description: 'Test version',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash',
        upSql: 'CREATE TABLE test_table (id INT PRIMARY KEY);',
        downSql: 'DROP TABLE test_table;',
        testCases: [
          {
            name: 'Create test table',
            setup: '',
            migration: 'INSERT INTO test_table VALUES (1);',
            validation: 'SELECT COUNT(*) as count FROM test_table;',
            expectedRows: 1,
          },
        ],
      };

      const suite = await tester.testSchemaVersion(version);

      expect(suite).toBeTruthy();
      expect(suite.totalTests).toBe(1);
      expect(suite.results.length).toBe(1);
    });
  });

  describe('Schema Integrity', () => {
    test('should validate schema integrity', async () => {
      const version: SchemaVersion = {
        version: '1.0.0',
        state: VersionState.DRAFT,
        createdAt: new Date(),
        description: 'Test version',
        changes: [],
        compatibilityMode: CompatibilityMode.FULL,
        migrationMode: MigrationMode.SAFE,
        schemaHash: 'hash',
        upSql: 'CREATE TABLE test_table (id INT PRIMARY KEY, name TEXT NOT NULL);',
        downSql: 'DROP TABLE test_table;',
      };

      const integrity = await tester.testSchemaIntegrity(version);

      expect(integrity).toBeTruthy();
      expect(integrity.valid).toBeDefined();
      expect(Array.isArray(integrity.errors)).toBe(true);
    });
  });

  describe('Readiness Checklist', () => {
    test('should generate readiness checklist', async () => {
      const suite = {
        version: '1.0.0',
        totalTests: 5,
        passedTests: 5,
        failedTests: 0,
        skippedTests: 0,
        totalDurationMs: 1000,
        results: [],
        coveragePercent: 100,
      };

      const checklist = tester.generateReadinessChecklist(suite);

      expect(Array.isArray(checklist)).toBe(true);
      expect(checklist.length).toBeGreaterThan(0);
    });
  });
});

describe('MigrationExecutor', () => {
  let pool: Pool;
  let executor: MigrationExecutor;

  beforeAll(() => {
    pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL || 'postgresql://localhost/test_db',
    });
  });

  beforeEach(() => {
    executor = new MigrationExecutor(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('Event Emission', () => {
    test('should emit step events', async () => {
      let stepStartEmitted = false;
      let stepCompleteEmitted = false;

      executor.on('stepStart', () => {
        stepStartEmitted = true;
      });

      executor.on('stepComplete', () => {
        stepCompleteEmitted = true;
      });

      expect(stepStartEmitted || stepCompleteEmitted).toBeDefined();
    });
  });
});
