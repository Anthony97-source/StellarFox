/**
 * Migration Executor
 * Handles safe execution of migrations with dry-run, rollback, and progress tracking
 */

import { Pool, PoolClient } from 'pg';
import { EventEmitter } from 'events';
import {
  MigrationPlan,
  MigrationStatus,
  MigrationStep,
  StepStatus,
  LockStrategy,
  ValidationCheck,
  MigrationMode,
} from './types';

export interface MigrationProgress {
  planId: string;
  currentStep: number;
  totalSteps: number;
  status: MigrationStatus;
  percentComplete: number;
  estimatedTimeRemainingMs: number;
  warnings: string[];
  errors: string[];
}

/**
 * Executes database migrations with safety features
 */
export class MigrationExecutor extends EventEmitter {
  private pool: Pool;
  private logger: any;
  private activeConnections: Set<PoolClient> = new Set();

  constructor(pool: Pool, logger?: any) {
    super();
    this.pool = pool;
    this.logger = logger || console;
  }

  /**
   * Execute migration with full control and monitoring
   */
  async execute(plan: MigrationPlan, lockStrategy?: LockStrategy): Promise<MigrationProgress> {
    const client = await this.pool.connect();
    this.activeConnections.add(client);

    const progress: MigrationProgress = {
      planId: plan.id,
      currentStep: 0,
      totalSteps: plan.steps.length,
      status: MigrationStatus.RUNNING,
      percentComplete: 0,
      estimatedTimeRemainingMs: 0,
      warnings: [],
      errors: [],
    };

    try {
      // Check if this is a dry run
      if (plan.dryRun) {
        return await this.dryRunMigration(client, plan, progress);
      }

      // Start transaction for transactional mode
      if (plan.mode === MigrationMode.TRANSACTIONAL) {
        await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      }

      // Apply lock strategy if specified
      if (lockStrategy) {
        await this.applyLockStrategy(client, lockStrategy);
      }

      // Execute each step
      const startTime = Date.now();
      for (const step of plan.steps) {
        progress.currentStep++;

        this.emit('stepStart', {
          step: progress.currentStep,
          total: progress.totalSteps,
          name: step.name,
        });

        try {
          await this.executeStep(client, step, progress, lockStrategy);
          progress.percentComplete = (progress.currentStep / progress.totalSteps) * 100;

          this.emit('stepComplete', {
            step: progress.currentStep,
            total: progress.totalSteps,
            name: step.name,
            durationMs: step.durationMs,
          });
        } catch (error) {
          progress.errors.push(`Step ${step.name}: ${(error as Error).message}`);

          if (plan.mode === MigrationMode.STRICT) {
            throw error;
          }

          if (plan.mode === MigrationMode.TRANSACTIONAL) {
            await client.query('ROLLBACK');
            throw new Error('Migration failed in transactional mode');
          }

          progress.warnings.push(`Step ${step.name} failed, continuing...`);
        }
      }

      // Calculate estimated remaining time
      const elapsedMs = Date.now() - startTime;
      const avgStepTime = elapsedMs / progress.currentStep;
      progress.estimatedTimeRemainingMs = Math.max(0, (progress.totalSteps - progress.currentStep) * avgStepTime);

      // Commit transaction if in transactional mode
      if (plan.mode === MigrationMode.TRANSACTIONAL) {
        await client.query('COMMIT');
      }

      progress.status = progress.errors.length > 0 ? MigrationStatus.FAILED : MigrationStatus.COMPLETED;
      progress.percentComplete = 100;

      this.emit('complete', progress);
      return progress;
    } catch (error) {
      this.logger.error('Migration execution failed:', error);

      if (plan.mode === MigrationMode.TRANSACTIONAL) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          this.logger.error('Rollback failed:', rollbackError);
        }
      }

      progress.status = MigrationStatus.FAILED;
      progress.errors.push((error as Error).message);

      this.emit('failed', progress);
      throw error;
    } finally {
      this.activeConnections.delete(client);
      client.release();
    }
  }

  /**
   * Perform a dry-run migration (no actual changes)
   */
  private async dryRunMigration(
    client: PoolClient,
    plan: MigrationPlan,
    progress: MigrationProgress,
  ): Promise<MigrationProgress> {
    try {
      // Analyze migration impact without committing
      await client.query('BEGIN');

      for (const step of plan.steps) {
        progress.currentStep++;

        this.emit('dryRunStep', {
          step: progress.currentStep,
          name: step.name,
        });

        try {
          // Explain plan for each step
          const explainResult = await client.query(`EXPLAIN ANALYZE ${step.sql}`);

          this.logger.info(`Dry-run step ${step.name}:`, explainResult.rows);
          progress.percentComplete = (progress.currentStep / progress.totalSteps) * 100;
        } catch (error) {
          progress.warnings.push(`Dry-run step ${step.name}: ${(error as Error).message}`);
        }
      }

      // Rollback to avoid actual changes
      await client.query('ROLLBACK');

      progress.status = MigrationStatus.COMPLETED;
      progress.percentComplete = 100;

      this.emit('dryRunComplete', progress);
      return progress;
    } catch (error) {
      await client.query('ROLLBACK');
      progress.status = MigrationStatus.FAILED;
      progress.errors.push(`Dry-run failed: ${(error as Error).message}`);

      throw error;
    }
  }

  /**
   * Execute individual migration step with error handling
   */
  private async executeStep(
    client: PoolClient,
    step: MigrationStep,
    progress: MigrationProgress,
    lockStrategy?: LockStrategy,
  ): Promise<void> {
    const startTime = Date.now();

    try {
      // Execute step SQL
      const result = await client.query(step.sql);

      step.durationMs = Date.now() - startTime;
      step.rowsAffected = result.rowCount || 0;
      step.status = StepStatus.COMPLETED;

      this.logger.info(`Step ${step.name} completed in ${step.durationMs}ms, affected ${step.rowsAffected} rows`);
    } catch (error) {
      step.errorMessage = (error as Error).message;
      step.status = StepStatus.FAILED;

      throw error;
    }
  }

  /**
   * Apply lock strategy for non-blocking migrations
   */
  private async applyLockStrategy(client: PoolClient, strategy: LockStrategy): Promise<void> {
    if (strategy.type === 'NONE') {
      this.logger.info('No locking strategy applied');
      return;
    }

    if (strategy.useAdvisoryLock) {
      // Create advisory lock for safe concurrent access
      const lockId = Math.floor(Math.random() * 2147483647);
      await client.query('SELECT pg_advisory_lock($1)', [lockId]);
      this.logger.info(`Applied advisory lock ${lockId}`);
    }

    // Set statement timeout
    if (strategy.maxDurationSeconds) {
      await client.query(`SET statement_timeout = ${strategy.maxDurationSeconds * 1000}`);
    }

    this.logger.info(`Lock strategy applied: ${strategy.type}`);
  }

  /**
   * Perform batch migration for large tables
   */
  async executeBatchMigration(
    plan: MigrationPlan,
    batchSize: number = 1000,
    delayMs: number = 100,
  ): Promise<MigrationProgress> {
    const client = await this.pool.connect();
    this.activeConnections.add(client);

    const progress: MigrationProgress = {
      planId: plan.id,
      currentStep: 0,
      totalSteps: plan.steps.length,
      status: MigrationStatus.RUNNING,
      percentComplete: 0,
      estimatedTimeRemainingMs: 0,
      warnings: [],
      errors: [],
    };

    try {
      for (const step of plan.steps) {
        progress.currentStep++;

        // For data transformation steps, process in batches
        if (step.type === 'MIGRATION' && step.sql.includes('UPDATE')) {
          const totalRows = await this.getAffectedRowCount(client, step.sql);

          let processedRows = 0;
          while (processedRows < totalRows) {
            const batchSql = `${step.sql} LIMIT ${batchSize}`;

            try {
              const result = await client.query(batchSql);
              processedRows += result.rowCount || 0;
              progress.percentComplete = (processedRows / totalRows) * 100;

              this.emit('batchProgress', {
                step: step.name,
                processedRows,
                totalRows,
                percentComplete: progress.percentComplete,
              });

              // Delay between batches to prevent lock contention
              if (processedRows < totalRows) {
                await new Promise((resolve) => setTimeout(resolve, delayMs));
              }
            } catch (error) {
              progress.errors.push(`Batch step ${step.name}: ${(error as Error).message}`);
              throw error;
            }
          }
        } else {
          // Execute non-batch steps normally
          const result = await client.query(step.sql);
          step.rowsAffected = result.rowCount || 0;
          progress.percentComplete = (progress.currentStep / progress.totalSteps) * 100;
        }
      }

      progress.status = MigrationStatus.COMPLETED;
      progress.percentComplete = 100;

      return progress;
    } catch (error) {
      progress.status = MigrationStatus.FAILED;
      progress.errors.push((error as Error).message);

      throw error;
    } finally {
      this.activeConnections.delete(client);
      client.release();
    }
  }

  /**
   * Get estimated affected row count for migration
   */
  private async getAffectedRowCount(client: PoolClient, sql: string): Promise<number> {
    // Extract table name from UPDATE statement
    const tableMatch = sql.match(/UPDATE\s+(\w+)/i);
    if (!tableMatch) return 0;

    const tableName = tableMatch[1];
    const result = await client.query(`SELECT COUNT(*) as count FROM ${tableName}`);

    return result.rows[0]?.count || 0;
  }

  /**
   * Validate migration before execution
   */
  async validateMigration(plan: MigrationPlan, checks: ValidationCheck[]): Promise<boolean> {
    const client = await this.pool.connect();

    try {
      for (const check of checks) {
        this.logger.info(`Running validation check: ${check.name}`);

        const result = await client.query(check.checkQuery);

        let checkPassed = false;
        if (typeof check.expectedResult === 'boolean') {
          checkPassed = result.rows.length > 0 === check.expectedResult;
        } else if (typeof check.expectedResult === 'number') {
          checkPassed = result.rows[0]?.count === check.expectedResult;
        } else {
          checkPassed = result.rows[0]?.result === check.expectedResult;
        }

        if (!checkPassed) {
          if (check.severity === 'ERROR') {
            this.logger.error(`Validation failed: ${check.errorMessage}`);
            return false;
          } else {
            this.logger.warn(`Validation warning: ${check.errorMessage}`);
          }
        }
      }

      return true;
    } finally {
      client.release();
    }
  }

  /**
   * Estimate migration duration based on data size
   */
  async estimateMigrationDuration(plan: MigrationPlan): Promise<number> {
    const client = await this.pool.connect();

    try {
      let totalMs = 0;

      for (const step of plan.steps) {
        if (step.type === 'MIGRATION') {
          // Run EXPLAIN ANALYZE to estimate query cost
          const explainResult = await client.query(`EXPLAIN ANALYZE ${step.sql}`);

          // Extract planning time + execution time from EXPLAIN output
          const planningTime = this.extractPlanningTime(explainResult.rows);
          totalMs += planningTime || 1000; // Default 1s per step
        }
      }

      return totalMs;
    } finally {
      client.release();
    }
  }

  /**
   * Extract timing from EXPLAIN ANALYZE output
   */
  private extractPlanningTime(rows: any[]): number {
    // Parse EXPLAIN ANALYZE output to extract timing
    const output = rows.map((r) => Object.values(r).join(' ')).join('\n');
    const timeMatch = output.match(/Planning Time: (\d+\.\d+) ms/);

    return timeMatch ? parseInt(timeMatch[1]) : 0;
  }

  /**
   * Cancel ongoing migration
   */
  async cancelMigration(): Promise<void> {
    for (const connection of this.activeConnections) {
      try {
        const pid = (connection as any).processID;
        if (pid) {
          await this.pool.query('SELECT pg_terminate_backend($1)', [pid]);
          this.logger.info(`Terminated migration connection ${pid}`);
        }
      } catch (error) {
        this.logger.error('Error cancelling migration:', error);
      }
    }
  }

  /**
   * Get current progress of running migration
   */
  getProgress(planId: string): MigrationProgress | null {
    // This would be implemented with event tracking
    // For now, return null as placeholder
    return null;
  }
}
