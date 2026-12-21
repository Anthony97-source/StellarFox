import cron from 'node-cron';
import { logger } from '../utils/logger';
import {
  deleteExpiredSessions,
  deleteExpiredResetTokens,
  deleteExpiredPredictions,
  softDeleteOldNotifications,
  archiveFailedDistributions,
  cleanupOldBlockchainEvents,
  pruneExpiredAnomalyDetections,
  pruneExpiredLogInsights,
  pruneExpiredTraceSamplingStats,
} from '../services/cron.service';
import { withDistributedLock } from '../utils/distributedLock';
import {
  runSyntheticMonitoring,
  evaluateSlos,
  generateMonthlySloReports,
  ingestCostData,
  purgeSyntheticCheckResults,
  purgeRumEvents,
  purgeCostRecords,
} from '../services/observability.cron.service';
import { runLogAnalysis } from '../services/logAnalysis.service';
import { refreshBaselines, detectAnomalies } from '../services/anomalyDetection.service';
import { processDueErasureRequests, enforceRetentionPolicies } from '../services/gdpr.service';
import { gdprErasureProcessedTotal, gdprRetentionEnforcedTotal } from '../utils/metrics';

export function startCleanupCron(): void {
  if (process.env.CLEANUP_CRON_DISABLED === 'true') {
    logger.info('Cleanup cron jobs disabled via CLEANUP_CRON_DISABLED');
    return;
  }

  // Hourly — expired sessions
  // Lock TTL: 90 minutes (longer than cron interval)
  const cleanupSessionsWithLock = withDistributedLock('cleanupSessions', 90 * 60, async () => {
    const count = await deleteExpiredSessions();
    logger.info({ count }, 'cleanupSessions: completed');
  });

  cron.schedule('0 * * * *', cleanupSessionsWithLock);

  // Hourly — expired password-reset tokens
  // Lock TTL: 90 minutes (longer than cron interval)
  const cleanupResetTokensWithLock = withDistributedLock('cleanupResetTokens', 90 * 60, async () => {
    const count = await deleteExpiredResetTokens();
    logger.info({ count }, 'cleanupResetTokens: completed');
  });

  cron.schedule('0 * * * *', cleanupResetTokensWithLock);

  // Hourly — expired predictions
  const cleanupPredictionsWithLock = withDistributedLock('cleanupPredictions', 90 * 60, async () => {
    const count = await deleteExpiredPredictions();
    logger.info({ count }, 'cleanupPredictions: completed');
  });

  cron.schedule('0 * * * *', cleanupPredictionsWithLock);

  // Daily at 02:00 — soft-delete old notifications
  // Lock TTL: 2 hours (longer than daily interval margin)
  const cleanupNotificationsWithLock = withDistributedLock('cleanupNotifications', 2 * 60 * 60, async () => {
    const count = await softDeleteOldNotifications();
    logger.info({ count }, 'cleanupNotifications: completed');
  });

  cron.schedule('0 2 * * *', cleanupNotificationsWithLock);

  // Weekly on Sunday at 03:00 — archive failed distributions
  // Lock TTL: 3 hours (longer than weekly interval margin)
  const cleanupDistributionsWithLock = withDistributedLock('cleanupDistributions', 3 * 60 * 60, async () => {
    const count = await archiveFailedDistributions();
    logger.info({ count }, 'cleanupDistributions: completed');
  });

  cron.schedule('0 3 * * 0', cleanupDistributionsWithLock);

  // Daily at 04:00 — delete processed blockchain_events past retention
  // Set DRY_RUN=true to log counts without deleting anything.
  // Lock TTL: 2 hours (longer than daily interval margin)
  const cleanupBlockchainEventsWithLock = withDistributedLock('cleanupBlockchainEvents', 2 * 60 * 60, async () => {
    const count = await cleanupOldBlockchainEvents();
    logger.info({ count, dryRun: process.env.DRY_RUN === 'true' }, 'cleanupBlockchainEvents: completed');
  });

  cron.schedule('0 4 * * *', cleanupBlockchainEventsWithLock);

  // Every 15 minutes — log analysis and insights generation
  // Lock TTL: 20 minutes (longer than cron interval)
  const logAnalysisWithLock = withDistributedLock('logAnalysis', 20 * 60, async () => {
    const result = await runLogAnalysis();
    logger.info({ result }, 'logAnalysis: completed');
  });

  cron.schedule('*/15 * * * *', logAnalysisWithLock);

  // Every 5 minutes — anomaly baseline refresh and detection
  // Lock TTL: 10 minutes (longer than cron interval)
  const anomalyDetectionWithLock = withDistributedLock('anomalyDetection', 10 * 60, async () => {
    const baselines = await refreshBaselines();
    const detections = await detectAnomalies();
    logger.info({ baselines, detections }, 'anomalyDetection: completed');
  });

  cron.schedule('*/5 * * * *', anomalyDetectionWithLock);

  // Daily at 05:00 — prune expired anomaly detections, log insights and trace sampling stats
  // Lock TTL: 2 hours (longer than daily interval margin)
  const pruneObservabilityDataWithLock = withDistributedLock('pruneObservabilityData', 2 * 60 * 60, async () => {
    const anomalyDetections = await pruneExpiredAnomalyDetections();
    const logInsights = await pruneExpiredLogInsights();
    const traceSamplingStats = await pruneExpiredTraceSamplingStats();
    logger.info(
      { anomalyDetections, logInsights, traceSamplingStats },
      'pruneObservabilityData: completed',
    );
  });

  cron.schedule('0 5 * * *', pruneObservabilityDataWithLock);

  // Daily at 05:00 — purge observability data past retention
  // synthetic_check_results and rum_events: 90 days; cost_records: 24 months
  // Lock TTL: 2 hours (longer than daily interval margin)
  const cleanupObservabilityWithLock = withDistributedLock('cleanupObservability', 2 * 60 * 60, async () => {
    const syntheticCheckResults = await purgeSyntheticCheckResults(90);
    const rumEvents = await purgeRumEvents(90);
    const costRecords = await purgeCostRecords(24);
    logger.info(
      { syntheticCheckResults, rumEvents, costRecords },
      'cleanupObservability: completed',
    );
  });

  cron.schedule('0 5 * * *', cleanupObservabilityWithLock);

  // Every minute — synthetic monitoring across configured regions
  // Lock TTL: 90 seconds (longer than the 1 minute interval)
  if (process.env.SYNTHETIC_MONITORING_ENABLED !== 'false') {
    const syntheticMonitoringWithLock = withDistributedLock('syntheticMonitoring', 90, async () => {
      const summary = await runSyntheticMonitoring();
      logger.info(summary, 'syntheticMonitoring: completed');
    });

    cron.schedule('* * * * *', syntheticMonitoringWithLock);
  } else {
    logger.info('Synthetic monitoring disabled via SYNTHETIC_MONITORING_ENABLED');
  }

  // SLO evaluation — default every 5 minutes
  // Lock TTL: 10 minutes (longer than the default interval)
  if (process.env.SLO_TRACKING_ENABLED !== 'false') {
    const sloEvaluationWithLock = withDistributedLock('sloEvaluation', 10 * 60, async () => {
      const summary = await evaluateSlos();
      logger.info(summary, 'sloEvaluation: completed');
    });

    cron.schedule(process.env.SLO_EVALUATION_CRON || '*/5 * * * *', sloEvaluationWithLock);
  } else {
    logger.info('SLO tracking disabled via SLO_TRACKING_ENABLED');
  }

  // Monthly SLO compliance reports — default 1st of month at 06:00
  // Lock TTL: 6 hours (longer than the monthly interval margin)
  if (process.env.SLO_TRACKING_ENABLED !== 'false') {
    const sloMonthlyReportWithLock = withDistributedLock('sloMonthlyReport', 6 * 60 * 60, async () => {
      const summary = await generateMonthlySloReports();
      logger.info(summary, 'sloMonthlyReport: completed');
    });

    cron.schedule(process.env.SLO_MONTHLY_REPORT_CRON || '0 6 1 * *', sloMonthlyReportWithLock);
  }

  // Daily cost ingestion — default 06:30
  // Lock TTL: 2 hours (longer than the daily interval margin)
  if (process.env.COST_MONITORING_ENABLED !== 'false') {
    const costIngestionWithLock = withDistributedLock('costIngestion', 2 * 60 * 60, async () => {
      const summary = await ingestCostData();
      logger.info(summary, 'costIngestion: completed');
    });

    cron.schedule(process.env.COST_INGESTION_CRON || '30 6 * * *', costIngestionWithLock);
  } else {
    logger.info('Cost monitoring disabled via COST_MONITORING_ENABLED');
  }

  logger.info(
    'Cleanup cron jobs scheduled (sessions/tokens: hourly, notifications: daily, distributions/blockchain-events: weekly/daily, log-analysis: 15m, anomaly-detection: 5m, observability-prune: daily)',
  // Daily at 05:00 — process due GDPR erasure requests (30-day SLA)
  // Lock TTL: 2 hours (longer than daily interval margin)
  const processErasureRequestsWithLock = withDistributedLock('processErasureRequests', 2 * 60 * 60, async () => {
    const result = await processDueErasureRequests();
    gdprErasureProcessedTotal.inc({ status: 'completed' }, result.completed);
    gdprErasureProcessedTotal.inc({ status: 'failed' }, result.failed);
    logger.info(
      { completed: result.completed, failed: result.failed, overdue: result.overdue },
      'processErasureRequests: completed',
    );
  });

  cron.schedule('0 5 * * *', processErasureRequestsWithLock);

  // Daily at 05:30 — enforce configured GDPR retention policies
  // Lock TTL: 2 hours (longer than daily interval margin)
  const enforceRetentionPoliciesWithLock = withDistributedLock('enforceRetentionPolicies', 2 * 60 * 60, async () => {
    const result = await enforceRetentionPolicies();
    gdprRetentionEnforcedTotal.inc({ status: 'purged' }, result.purged);
    gdprRetentionEnforcedTotal.inc({ status: 'anonymized' }, result.anonymized);
    logger.info(
      { purged: result.purged, anonymized: result.anonymized, policies: result.policies },
      'enforceRetentionPolicies: completed',
    );
  });

  cron.schedule('30 5 * * *', enforceRetentionPoliciesWithLock);

  logger.info(
    'Cleanup cron jobs scheduled (sessions/tokens: hourly, notifications: daily, distributions/blockchain-events: weekly/daily, gdpr-erasure/retention: daily, observability purge: daily, synthetic monitoring: every minute, SLO evaluation: every 5 minutes, SLO reports: monthly, cost ingestion: daily)',
  );
}
