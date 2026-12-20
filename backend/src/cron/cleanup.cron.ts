import cron from 'node-cron';
import { logger } from '../utils/logger';
import {
  deleteExpiredSessions,
  deleteExpiredResetTokens,
  deleteExpiredPredictions,
  softDeleteOldNotifications,
  archiveFailedDistributions,
  cleanupOldBlockchainEvents,
} from '../services/cron.service';
import { withDistributedLock } from '../utils/distributedLock';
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
    'Cleanup cron jobs scheduled (sessions/tokens: hourly, notifications: daily, distributions/blockchain-events: weekly/daily, gdpr-erasure/retention: daily)',
  );
}
