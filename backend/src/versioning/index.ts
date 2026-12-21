/**
 * Data Versioning System
 * Comprehensive solution for safe, non-blocking database migrations with zero downtime
 */

export * from './types';
export { DataVersioningService } from './versioning.service';
export { MigrationExecutor, MigrationProgress } from './migration-executor';
export { CompatibilityEnforcer, CompatibilityReport } from './compatibility-enforcer';
export { MigrationTester, MigrationTestSuite, TestResult } from './migration-tester';

/**
 * Complete data versioning workflow example:
 *
 * 1. Initialize versioning infrastructure:
 *    const service = new DataVersioningService(pool, logger);
 *    await service.initializeVersioningTables();
 *
 * 2. Define schema versions with backward compatibility:
 *    const v1_0_0: SchemaVersion = {
 *      version: '1.0.0',
 *      state: VersionState.ACTIVE,
 *      createdAt: new Date(),
 *      changes: [...],
 *      compatibilityMode: CompatibilityMode.FULL,
 *      migrationMode: MigrationMode.SAFE,
 *      schemaHash: 'sha256hash',
 *      description: 'Initial schema',
 *      upSql: 'CREATE TABLE...',
 *      downSql: 'DROP TABLE...',
 *      testCases: [...],
 *      preValidationChecks: [...],
 *      postValidationChecks: [...]
 *    };
 *
 * 3. Register versions:
 *    await service.createSchemaVersion(v1_0_0);
 *    await service.createSchemaVersion(v1_1_0);
 *
 * 4. Check compatibility between versions:
 *    const compatibilityMatrix = await service.checkCompatibility('1.0.0', '1.1.0');
 *
 * 5. Register compatibility rules:
 *    await service.registerCompatibilityMatrix({
 *      fromVersion: '1.0.0',
 *      toVersion: '1.1.0',
 *      canUpgrade: true,
 *      canDowngrade: false,
 *      compatibilityMode: CompatibilityMode.BACKWARD,
 *      supportsNonBlocking: true
 *    });
 *
 * 6. Test migration:
 *    const tester = new MigrationTester(pool, logger);
 *    const testSuite = await tester.testSchemaVersion(v1_1_0);
 *
 * 7. Create and validate migration plan:
 *    const plan = await service.createMigrationPlan('1.0.0', '1.1.0', MigrationMode.SAFE);
 *
 * 8. Set up blue-green deployment:
 *    await service.registerDeploymentEnvironment('blue', '1.0.0');
 *    await service.registerDeploymentEnvironment('green', '1.0.0');
 *
 * 9. Deploy to green environment:
 *    const executor = new MigrationExecutor(pool, logger);
 *    const progress = await executor.execute(plan, lockStrategy);
 *
 * 10. Switch traffic with zero downtime:
 *     await service.switchBlueGreenDeployment('blue', 'green', 5000);
 *
 * 11. If issues detected, rollback:
 *     await service.rollbackMigration(plan.id, 'Critical issue', 'admin@example.com');
 */
