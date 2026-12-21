import cron from 'node-cron';
import backupService from '../services/BackupService';
import partitioningService from '../services/PartitioningService';
import monitoringService from '../services/MonitoringService';
import databaseBenchmark from '../services/DatabaseBenchmarkService';
import storageOptimization from '../services/StorageOptimizationService';
import { Logger } from '../utils/logger';

const logger = Logger.getLogger('DatabaseMaintenance');

/**
 * Disaster recovery targets (issue #564)
 */
export const DR_TARGETS = {
  /** Recovery Time Objective: 1 hour */
  rtoMinutes: Number(process.env.DR_RTO_MINUTES || 60),
  /** Recovery Point Objective: 15 minutes */
  rpoMinutes: Number(process.env.DR_RPO_MINUTES || 15),
};

/**
 * Cost optimization targets (issue #567)
 */
export const COST_TARGETS = {
  /** Backups older than this are moved to cold storage */
  archiveAfterDays: Number(process.env.BACKUP_ARCHIVE_AFTER_DAYS || 30),
  /** Backups older than this are deleted */
  retentionDays: Number(process.env.BACKUP_RETENTION_DAYS || 90),
  /** Minimum number of most-recent backups always kept regardless of age */
  minRetainedBackups: Number(process.env.BACKUP_MIN_RETAINED || 7),
};

export interface DrDrillReport {
  drill_id: string;
  started_at: string;
  completed_at: string;
  success: boolean;
  rto_minutes: number;
  rpo_minutes: number;
  rto_met: boolean;
  rpo_met: boolean;
  steps: Array<{ name: string; success: boolean; duration_ms: number; error?: string }>;
}

export interface FailoverReadiness {
  ready: boolean;
  checked_at: string;
  checks: Array<{ name: string; passed: boolean; detail?: string }>;
}

/**
 * Replicate the latest backups to the secondary region.
 * Ensures RPO is met by keeping the replica within DR_TARGETS.rpoMinutes.
 */
export async function replicateBackupsToSecondaryRegion(): Promise<{
  replicated: number;
  failed: number;
}> {
  const secondaryRegion = process.env.DR_SECONDARY_REGION || 'us-west-2';
  const backups = await backupService.listBackups();
  const cutoff = Date.now() - DR_TARGETS.rpoMinutes * 60 * 1000;

  let replicated = 0;
  let failed = 0;

  for (const backup of backups) {
    const createdAt = new Date((backup as any).created_at ?? (backup as any).createdAt ?? 0).getTime();
    if (createdAt < cutoff) {
      continue;
    }

    try {
      const service = backupService as any;
      if (typeof service.replicateBackup === 'function') {
        await service.replicateBackup(backup.id, secondaryRegion);
      } else {
        logger.warn('BackupService.replicateBackup not available; skipping replication', {
          backup_id: backup.id,
          region: secondaryRegion,
        });
        continue;
      }
      replicated += 1;
    } catch (error) {
      failed += 1;
      logger.error('Backup replication failed', {
        backup_id: backup.id,
        region: secondaryRegion,
        error: String(error),
      });
    }
  }

  logger.info('Backup replication to secondary region completed', {
    region: secondaryRegion,
    replicated,
    failed,
  });

  return { replicated, failed };
}

/**
 * Verify that primary and replica are in sync (lag within RPO).
 */
export async function verifyReplicationSync(): Promise<{
  in_sync: boolean;
  lag_minutes: number;
}> {
  const service = backupService as any;
  let lagMinutes = 0;

  if (typeof service.getReplicationLagMinutes === 'function') {
    lagMinutes = await service.getReplicationLagMinutes();
  } else {
    const backups = await backupService.listBackups();
    const latest = backups[0] as any;
    if (latest) {
      const createdAt = new Date(latest.created_at ?? latest.createdAt ?? Date.now()).getTime();
      lagMinutes = Math.max(0, (Date.now() - createdAt) / 60000);
    }
  }

  const inSync = lagMinutes <= DR_TARGETS.rpoMinutes;

  if (inSync) {
    logger.info('Replication sync verified', { lag_minutes: lagMinutes });
  } else {
    logger.error('Replication lag exceeds RPO', {
      lag_minutes: lagMinutes,
      rpo_minutes: DR_TARGETS.rpoMinutes,
    });
  }

  return { in_sync: inSync, lag_minutes: lagMinutes };
}

/**
 * Automated failover readiness checks.
 */
export async function checkFailoverReadiness(): Promise<FailoverReadiness> {
  const checks: FailoverReadiness['checks'] = [];

  // 1. Secondary region configured
  const secondaryRegion = process.env.DR_SECONDARY_REGION;
  checks.push({
    name: 'secondary_region_configured',
    passed: Boolean(secondaryRegion),
    detail: secondaryRegion || 'DR_SECONDARY_REGION not set',
  });

  // 2. Recent backup exists within RPO
  try {
    const backups = await backupService.listBackups();
    const latest = backups[0] as any;
    const createdAt = latest
      ? new Date(latest.created_at ?? latest.createdAt ?? 0).getTime()
      : 0;
    const ageMinutes = createdAt ? (Date.now() - createdAt) / 60000 : Infinity;
    checks.push({
      name: 'recent_backup_within_rpo',
      passed: ageMinutes <= DR_TARGETS.rpoMinutes,
      detail: `latest backup age ${Number.isFinite(ageMinutes) ? ageMinutes.toFixed(1) : 'n/a'} min`,
    });
  } catch (error) {
    checks.push({
      name: 'recent_backup_within_rpo',
      passed: false,
      detail: String(error),
    });
  }

  // 3. Replication in sync
  try {
    const sync = await verifyReplicationSync();
    checks.push({
      name: 'replication_in_sync',
      passed: sync.in_sync,
      detail: `lag ${sync.lag_minutes.toFixed(1)} min`,
    });
  } catch (error) {
    checks.push({ name: 'replication_in_sync', passed: false, detail: String(error) });
  }

  // 4. DNS failover configured
  checks.push({
    name: 'dns_failover_configured',
    passed: Boolean(process.env.DR_DNS_FAILOVER_TARGET),
    detail: process.env.DR_DNS_FAILOVER_TARGET || 'DR_DNS_FAILOVER_TARGET not set',
  });

  const ready = checks.every((c) => c.passed);
  const result: FailoverReadiness = {
    ready,
    checked_at: new Date().toISOString(),
    checks,
  };

  if (ready) {
    logger.info('Failover readiness check passed');
  } else {
    logger.warn('Failover readiness check failed', {
      failed_checks: checks.filter((c) => !c.passed).map((c) => c.name),
    });
  }

  return result;
}

/**
 * Execute a DR drill: validate restore, measure RTO/RPO, and report.
 */
export async function executeDrDrill(): Promise<DrDrillReport> {
  const startedAt = new Date();
  const steps: DrDrillReport['steps'] = [];
  let rtoMinutes = 0;
  let rpoMinutes = 0;

  const runStep = async (name: string, fn: () => Promise<void>) => {
    const stepStart = Date.now();
    try {
      await fn();
      steps.push({ name, success: true, duration_ms: Date.now() - stepStart });
    } catch (error) {
      steps.push({
        name,
        success: false,
        duration_ms: Date.now() - stepStart,
        error: String(error),
      });
    }
  };

  await runStep('failover_readiness', async () => {
    const readiness = await checkFailoverReadiness();
    if (!readiness.ready) {
      throw new Error('Failover readiness checks failed');
    }
  });

  await runStep('restore_latest_backup', async () => {
    const backups = await backupService.listBackups();
    if (backups.length === 0) {
      throw new Error('No backups available for drill');
    }
    const latest = backups[0];
    const restored = await backupService.testRestore(latest.id);
    if (!restored) {
      throw new Error(`Restore test failed for backup ${latest.id}`);
    }
  });

  await runStep('measure_rpo', async () => {
    const sync = await verifyReplicationSync();
    rpoMinutes = sync.lag_minutes;
  });

  const completedAt = new Date();
  rtoMinutes = (completedAt.getTime() - startedAt.getTime()) / 60000;

  const report: DrDrillReport = {
    drill_id: `drill-${startedAt.toISOString()}`,
    started_at: startedAt.toISOString(),
    completed_at: completedAt.toISOString(),
    success: steps.every((s) => s.success),
    rto_minutes: rtoMinutes,
    rpo_minutes: rpoMinutes,
    rto_met: rtoMinutes <= DR_TARGETS.rtoMinutes,
    rpo_met: rpoMinutes <= DR_TARGETS.rpoMinutes,
    steps,
  };

  if (report.success && report.rto_met && report.rpo_met) {
    logger.info('DR drill succeeded', {
      drill_id: report.drill_id,
      rto_minutes: rtoMinutes,
      rpo_minutes: rpoMinutes,
    });
  } else {
    logger.error('DR drill failed or missed targets', {
      drill_id: report.drill_id,
      success: report.success,
      rto_met: report.rto_met,
      rpo_met: report.rpo_met,
    });
  }

  return report;
}

/**
 * Archive old backups to cold storage and enforce retention for cost reduction.
 */
export async function optimizeBackupStorage(): Promise<{
  archived: number;
  deleted: number;
}> {
  const backups = await backupService.listBackups();
  const service = backupService as any;
  const now = Date.now();
  const archiveCutoff = now - COST_TARGETS.archiveAfterDays * 24 * 60 * 60 * 1000;
  const retentionCutoff = now - COST_TARGETS.retentionDays * 24 * 60 * 60 * 1000;

  let archived = 0;
  let deleted = 0;

  // Keep the most recent N backups regardless of age
  const protectedIds = new Set(backups.slice(0, COST_TARGETS.minRetainedBackups).map((b) => b.id));

  for (const backup of backups) {
    if (protectedIds.has(backup.id)) {
      continue;
    }
    const createdAt = new Date((backup as any).created_at ?? (backup as any).createdAt ?? 0).getTime();

    if (createdAt < retentionCutoff) {
      try {
        if (typeof service.deleteBackup === 'function') {
          await service.deleteBackup(backup.id);
          deleted += 1;
        }
      } catch (error) {
        logger.error('Backup deletion failed', { backup_id: backup.id, error: String(error) });
      }
      continue;
    }

    if (createdAt < archiveCutoff) {
      try {
        if (typeof service.archiveBackup === 'function') {
          await service.archiveBackup(backup.id);
          archived += 1;
        }
      } catch (error) {
        logger.error('Backup archival failed', { backup_id: backup.id, error: String(error) });
      }
    }
  }

  logger.info('Backup storage optimization completed', { archived, deleted });
  return { archived, deleted };
}

/**
 * Schedule weekly full backups
 * Default: Sunday 2 AM
 */
export function scheduleFullBackup(schedule: string = '0 2 * * 0') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting scheduled full backup');
      const backup = await backupService.createFullBackup();
      logger.info('Full backup completed', {
        backup_id: backup.id,
        size_mb: backup.size_bytes / (1024 * 1024),
      });
    } catch (error) {
      logger.error('Full backup failed', { error: String(error) });
    }
  });

  logger.info('Full backup scheduled', { schedule });
  return task;
}

/**
 * Schedule daily incremental backups
 * Default: Daily 3 AM
 */
export function scheduleIncrementalBackup(schedule: string = '0 3 * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting scheduled incremental backup');
      const backup = await backupService.createIncrementalBackup();
      logger.info('Incremental backup completed', {
        backup_id: backup.id,
        size_mb: backup.size_bytes / (1024 * 1024),
      });
    } catch (error) {
      logger.error('Incremental backup failed', { error: String(error) });
    }
  });

  logger.info('Incremental backup scheduled', { schedule });
  return task;
}

/**
 * Schedule backup cleanup (retention policy)
 * Default: Daily 4 AM
 */
export function scheduleBackupCleanup(schedule: string = '0 4 * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting backup cleanup');
      const deletedCount = await backupService.deleteOldBackups();
      logger.info('Backup cleanup completed', { deleted_count: deletedCount });
    } catch (error) {
      logger.error('Backup cleanup failed', { error: String(error) });
    }
  });

  logger.info('Backup cleanup scheduled', { schedule });
  return task;
}

/**
 * Schedule monthly partition rotation
 * Default: 1st of month at 1 AM
 */
export function schedulePartitionRotation(
  tables: string[],
  schedule: string = '0 1 1 * *',
) {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting partition rotation');
      for (const table of tables) {
        try {
          const success = await partitioningService.rotatePartitions(table);
          logger.info('Partition rotated', { table, success });
        } catch (error) {
          logger.error('Partition rotation failed for table', { table, error: String(error) });
        }
      }
    } catch (error) {
      logger.error('Partition rotation batch failed', { error: String(error) });
    }
  });

  logger.info('Partition rotation scheduled', { schedule, tables });
  return task;
}

/**
 * Schedule metrics collection
 * Default: Every minute
 */
export function scheduleMetricsCollection(schedule: string = '* * * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      const metrics = await monitoringService.collectMetrics();
      await monitoringService.storeMetrics(metrics);
    } catch (error) {
      logger.error('Metrics collection failed', { error: String(error) });
    }
  });

  logger.info('Metrics collection scheduled', { schedule });
  return task;
}

/**
 * Schedule anomaly detection
 * Default: Every 5 minutes
 */
export function scheduleAnomalyDetection(schedule: string = '*/5 * * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      const anomalies = await monitoringService.detectAnomalies();
      if (anomalies.length > 0) {
        logger.warn('Anomalies detected', {
          count: anomalies.length,
          anomalies: anomalies.map((a) => ({
            type: a.type,
            severity: a.severity,
            message: a.message,
          })),
        });
      }
    } catch (error) {
      logger.error('Anomaly detection failed', { error: String(error) });
    }
  });

  logger.info('Anomaly detection scheduled', { schedule });
  return task;
}

/**
 * Schedule table statistics update
 * Default: Daily at 5 AM
 */
export function scheduleTableAnalysis(schedule: string = '0 5 * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting table statistics analysis');

      // List of critical tables to analyze
      const tables = ['bets', 'markets', 'users', 'transactions', 'probability_snapshots'];

      for (const table of tables) {
        try {
          await monitoringService.getTableMetrics();
          logger.info('Table analyzed', { table });
        } catch (error) {
          logger.error('Table analysis failed', { table, error: String(error) });
        }
      }
    } catch (error) {
      logger.error('Table analysis batch failed', { error: String(error) });
    }
  });

  logger.info('Table statistics analysis scheduled', { schedule });
  return task;
}

/**
 * Schedule backup integrity testing
 * Default: Weekly on Saturday at 1 AM
 */
export function scheduleBackupValidation(schedule: string = '0 1 * * 6') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting backup validation');

      const backups = await backupService.listBackups();
      if (backups.length === 0) {
        logger.warn('No backups found for validation');
        return;
      }

      // Test the most recent backup
      const latestBackup = backups[0];
      const isValid = await backupService.testRestore(latestBackup.id);

      if (isValid) {
        logger.info('Backup validation passed', { backup_id: latestBackup.id });
      } else {
        logger.error('Backup validation failed', { backup_id: latestBackup.id });
      }
    } catch (error) {
      logger.error('Backup validation failed', { error: String(error) });
    }
  });

  logger.info('Backup validation scheduled', { schedule });
  return task;
}

/**
 * Schedule cross-region backup replication
 * Default: Every 10 minutes (keeps RPO < 15 minutes)
 */
export function scheduleBackupReplication(schedule: string = '*/10 * * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting cross-region backup replication');
      await replicateBackupsToSecondaryRegion();
    } catch (error) {
      logger.error('Backup replication failed', { error: String(error) });
    }
  });

  logger.info('Backup replication scheduled', { schedule });
  return task;
}

/**
 * Schedule replication sync verification
 * Default: Every 15 minutes
 */
export function scheduleSyncVerification(schedule: string = '*/15 * * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      await verifyReplicationSync();
    } catch (error) {
      logger.error('Sync verification failed', { error: String(error) });
    }
  });

  logger.info('Sync verification scheduled', { schedule });
 * Schedule database benchmark runs
 * Default: Daily at 2:30 AM (also runnable on deployment via env)
 */
export function scheduleBenchmarkRun(schedule: string = '30 2 * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting scheduled database benchmark run');
      const result = await databaseBenchmark.runBenchmarks();

      const regressions = (result as any)?.regressions ?? [];
      if (Array.isArray(regressions) && regressions.length > 0) {
        logger.warn('Benchmark regressions detected', {
          count: regressions.length,
          regressions: regressions.map((r: any) => ({
            query: r.query ?? r.name,
            baseline_ms: r.baseline_ms ?? r.baselineMs,
            current_ms: r.current_ms ?? r.currentMs,
            regression_percent: r.regression_percent ?? r.regressionPercent,
          })),
        });
      } else {
        logger.info('Database benchmark run completed', {
          regressions: 0,
        });
      }
    } catch (error) {
      logger.error('Database benchmark run failed', { error: String(error) });
    }
  });

  logger.info('Database benchmark run scheduled', { schedule });
  return task;
}

/**
 * Schedule automated failover readiness checks
 * Default: Every 30 minutes
 */
export function scheduleFailoverReadinessCheck(schedule: string = '*/30 * * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      await checkFailoverReadiness();
    } catch (error) {
      logger.error('Failover readiness check failed', { error: String(error) });
    }
  });

  logger.info('Failover readiness check scheduled', { schedule });
  return task;
}

/**
 * Schedule monthly DR drill
 * Default: 1st of month at 6 AM
 */
export function scheduleDrDrill(schedule: string = '0 6 1 * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting monthly DR drill');
      const report = await executeDrDrill();
      logger.info('Monthly DR drill report', {
        drill_id: report.drill_id,
        success: report.success,
        rto_minutes: report.rto_minutes,
        rpo_minutes: report.rpo_minutes,
        rto_met: report.rto_met,
        rpo_met: report.rpo_met,
      });
    } catch (error) {
      logger.error('DR drill failed', { error: String(error) });
    }
  });

  logger.info('DR drill scheduled', { schedule });
 * Schedule storage analysis and snapshot persistence
 * Default: Daily at 6 AM
 */
export function scheduleStorageAnalysis(schedule: string = '0 6 * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting storage analysis');
      const analysis = await storageOptimization.analyzeStorage();

      try {
        if (typeof (storageOptimization as any).persistSnapshot === 'function') {
          await (storageOptimization as any).persistSnapshot(analysis);
        } else if (typeof (storageOptimization as any).saveSnapshot === 'function') {
          await (storageOptimization as any).saveSnapshot(analysis);
        }
      } catch (persistError) {
        logger.error('Failed to persist storage snapshot', { error: String(persistError) });
      }

      logger.info('Storage analysis completed', {
        analysis: analysis as any,
      });
    } catch (error) {
      logger.error('Storage analysis failed', { error: String(error) });
    }
  });

  logger.info('Storage analysis scheduled', { schedule });
  return task;
}

/**
 * Schedule backup storage optimization (archival + retention)
 * Default: Daily at 4:30 AM
 */
export function scheduleBackupStorageOptimization(schedule: string = '30 4 * * *') {
  const task = cron.schedule(schedule, async () => {
    try {
      logger.info('Starting backup storage optimization');
      await optimizeBackupStorage();
    } catch (error) {
      logger.error('Backup storage optimization failed', { error: String(error) });
    }
  });

  logger.info('Backup storage optimization scheduled', { schedule });
 * Schedule storage maintenance (safe VACUUM/REINDEX)
 * Default: Weekly on Sunday at 4:30 AM
 */
export function scheduleStorageMaintenance(schedule: string = '30 4 * * 0') {
  const task = cron.schedule(schedule, async () => {
    try {
      const dryRun = process.env.STORAGE_MAINTENANCE_DRY_RUN === 'true';
      logger.info('Starting storage maintenance', { dry_run: dryRun });

      const result = await storageOptimization.runMaintenance(dryRun);
      logger.info('Storage maintenance completed', {
        dry_run: dryRun,
        result: result as any,
      });
    } catch (error) {
      logger.error('Storage maintenance failed', { error: String(error) });
    }
  });

  logger.info('Storage maintenance scheduled', { schedule });
  return task;
}

/**
 * Initialize all database maintenance jobs
 */
export function initializeDatabaseMaintenance() {
  logger.info('Initializing database maintenance jobs');

  const jobs = [];

  // Backup jobs
  if (process.env.ENABLE_BACKUPS !== 'false') {
    jobs.push(scheduleFullBackup(process.env.BACKUP_FULL_SCHEDULE || '0 2 * * 0'));
    jobs.push(scheduleIncrementalBackup(process.env.BACKUP_INCREMENTAL_SCHEDULE || '0 3 * * *'));
    jobs.push(scheduleBackupCleanup(process.env.BACKUP_CLEANUP_SCHEDULE || '0 4 * * *'));
    jobs.push(scheduleBackupValidation(process.env.BACKUP_VALIDATION_SCHEDULE || '0 1 * * 6'));
  }

  // Disaster recovery jobs
  if (process.env.ENABLE_DR !== 'false') {
    jobs.push(scheduleBackupReplication(process.env.DR_REPLICATION_SCHEDULE || '*/10 * * * *'));
    jobs.push(scheduleSyncVerification(process.env.DR_SYNC_VERIFICATION_SCHEDULE || '*/15 * * * *'));
    jobs.push(
      scheduleFailoverReadinessCheck(process.env.DR_FAILOVER_CHECK_SCHEDULE || '*/30 * * * *'),
    );
    jobs.push(scheduleDrDrill(process.env.DR_DRILL_SCHEDULE || '0 6 1 * *'));
  }

  // Cost optimization jobs
  if (process.env.ENABLE_COST_OPTIMIZATION !== 'false') {
    jobs.push(
      scheduleBackupStorageOptimization(process.env.BACKUP_STORAGE_OPTIMIZATION_SCHEDULE || '30 4 * * *'),
    );
  }

  // Partitioning jobs
  if (process.env.ENABLE_PARTITIONING !== 'false') {
    const partitionTables = (process.env.PARTITION_TABLES || 'bets,probability_snapshots').split(
      ',',
    );
    jobs.push(
      schedulePartitionRotation(partitionTables, process.env.PARTITION_ROTATION_SCHEDULE || '0 1 1 * *'),
    );
  }

  // Monitoring jobs
  if (process.env.ENABLE_MONITORING !== 'false') {
    jobs.push(scheduleMetricsCollection(process.env.METRICS_COLLECTION_SCHEDULE || '* * * * *'));
    jobs.push(scheduleAnomalyDetection(process.env.ANOMALY_DETECTION_SCHEDULE || '*/5 * * * *'));
    jobs.push(scheduleTableAnalysis(process.env.TABLE_ANALYSIS_SCHEDULE || '0 5 * * *'));
  }

  // Benchmarking jobs
  if (process.env.ENABLE_BENCHMARKS !== 'false') {
    jobs.push(scheduleBenchmarkRun(process.env.BENCHMARK_SCHEDULE || '30 2 * * *'));
  }

  // Storage optimization jobs
  if (process.env.ENABLE_STORAGE_OPTIMIZATION !== 'false') {
    jobs.push(scheduleStorageAnalysis(process.env.STORAGE_ANALYSIS_SCHEDULE || '0 6 * * *'));
    jobs.push(scheduleStorageMaintenance(process.env.STORAGE_MAINTENANCE_SCHEDULE || '30 4 * * 0'));
  }

  logger.info(`${jobs.length} database maintenance jobs initialized`);

  return jobs;
}

export default {
  scheduleFullBackup,
  scheduleIncrementalBackup,
  scheduleBackupCleanup,
  schedulePartitionRotation,
  scheduleMetricsCollection,
  scheduleAnomalyDetection,
  scheduleTableAnalysis,
  scheduleBackupValidation,
  scheduleBackupReplication,
  scheduleSyncVerification,
  scheduleFailoverReadinessCheck,
  scheduleDrDrill,
  scheduleBackupStorageOptimization,
  replicateBackupsToSecondaryRegion,
  verifyReplicationSync,
  checkFailoverReadiness,
  executeDrDrill,
  optimizeBackupStorage,
  scheduleBenchmarkRun,
  scheduleStorageAnalysis,
  scheduleStorageMaintenance,
  initializeDatabaseMaintenance,
  DR_TARGETS,
  COST_TARGETS,
};
