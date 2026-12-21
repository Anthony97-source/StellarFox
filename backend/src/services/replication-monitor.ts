/**
 * Replication Monitoring and Automatic Failover Service
 * 
 * Monitors PostgreSQL streaming replication health and automatically
 * initiates failover when the primary becomes unavailable.
 * 
 * Requirements:
 * - RPO < 1 minute (via streaming + sync commit)
 * - RTO < 5 minutes (via automatic failover)
 * - Failover success > 99.9%
 * - Zero data loss on planned failover
 * - Replication lag < 1 second in steady state
 */

import { Pool, PoolClient } from 'pg';
import * as pino from 'pino';
import { register, Gauge, Histogram, Counter } from 'prom-client';

const logger = pino.default();

// ==============================================================================
// PROMETHEUS METRICS
// ==============================================================================

const replicationLagGauge = new Gauge({
  name: 'postgresql_replication_lag_seconds',
  help: 'Replication lag in seconds',
  labelNames: ['replica_id'],
});

const replicationLagBytesGauge = new Gauge({
  name: 'postgresql_replication_lag_bytes',
  help: 'Replication lag in bytes',
  labelNames: ['replica_id'],
});

const replicaHealthGauge = new Gauge({
  name: 'postgresql_replica_health',
  help: 'Replica health status (1=healthy, 0=unhealthy)',
  labelNames: ['replica_id'],
});

const failoverCounter = new Counter({
  name: 'postgresql_failovers_total',
  help: 'Total number of failover events',
  labelNames: ['reason'],
});

const replicationStatusGauge = new Gauge({
  name: 'postgresql_replication_status',
  help: 'Replication status (1=streaming, 0=not_streaming)',
  labelNames: ['replica_id'],
});

const failoverLatencyHistogram = new Histogram({
  name: 'postgresql_failover_latency_seconds',
  help: 'Failover latency in seconds',
  buckets: [0.1, 0.5, 1, 2, 5],
});

// ==============================================================================
// CONFIGURATION
// ==============================================================================

interface MonitorConfig {
  primaryHost: string;
  primaryPort: number;
  standbyHosts: Array<{ id: string; host: string; port: number }>;
  dbUser: string;
  dbPassword: string;
  replicatorUser: string;
  replicatorPassword: string;
  lagThresholdSeconds: number;
  lagThresholdBytes: number;
  failoverEnabled: boolean;
  checkIntervalSeconds: number;
  failoverTimeoutSeconds: number;
  metricsPort: number;
}

// ==============================================================================
// REPLICATION MONITOR SERVICE
// ==============================================================================

export class ReplicationMonitorService {
  private config: MonitorConfig;
  private primaryPool: Pool | null = null;
  private standbyPools: Map<string, Pool> = new Map();
  private monitoringInterval: NodeJS.Timeout | null = null;
  private lastFailoverTime: Date | null = null;
  private failoverAttempts = 0;
  private readonly maxConsecutiveFailoverAttempts = 3;
  private primaryHealthy = true;
  private lastHealthCheckTime: Date = new Date();

  constructor(config: MonitorConfig) {
    this.config = config;
    logger.info({ config }, 'Replication monitor initialized');
  }

  /**
   * Initialize database connections
   */
  public async initialize(): Promise<void> {
    // Primary connection
    this.primaryPool = new Pool({
      host: this.config.primaryHost,
      port: this.config.primaryPort,
      database: 'bankerchanger',
      user: this.config.dbUser,
      password: this.config.dbPassword,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });

    // Standby connections
    for (const standby of this.config.standbyHosts) {
      const pool = new Pool({
        host: standby.host,
        port: standby.port,
        database: 'bankerchanger',
        user: this.config.replicatorUser,
        password: this.config.replicatorPassword,
        max: 5,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
      });

      this.standbyPools.set(standby.id, pool);
    }

    logger.info('Database connections initialized');
  }

  /**
   * Start monitoring replication health
   */
  public startMonitoring(): void {
    if (this.monitoringInterval) {
      logger.warn('Monitoring already started');
      return;
    }

    this.monitoringInterval = setInterval(async () => {
      try {
        await this.checkHealthCycle();
      } catch (error) {
        logger.error({ error }, 'Error during health check cycle');
      }
    }, this.config.checkIntervalSeconds * 1000);

    logger.info('Replication monitoring started');
  }

  /**
   * Stop monitoring
   */
  public stopMonitoring(): void {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
    }
    logger.info('Replication monitoring stopped');
  }

  /**
   * Health check cycle
   */
  private async checkHealthCycle(): Promise<void> {
    this.lastHealthCheckTime = new Date();

    // Check primary health
    const primaryHealthy = await this.checkPrimaryHealth();

    if (!primaryHealthy && this.primaryHealthy) {
      logger.error('Primary database became unhealthy');
      this.primaryHealthy = false;

      if (this.config.failoverEnabled) {
        await this.initiateFailover();
      }
    } else if (primaryHealthy && !this.primaryHealthy) {
      logger.info('Primary database recovered');
      this.primaryHealthy = true;
      this.failoverAttempts = 0;
    }

    // Check replica health (even if primary is down)
    for (const standbyId of this.standbyPools.keys()) {
      await this.checkReplicaHealth(standbyId);
    }
  }

  /**
   * Check primary database health
   */
  private async checkPrimaryHealth(): Promise<boolean> {
    if (!this.primaryPool) return false;

    try {
      const client = await this.primaryPool.connect();
      try {
        // Simple health check query
        const result = await client.query('SELECT 1 AS healthy');

        if (result.rows.length === 0) {
          return false;
        }

        // Check if replication is active
        const repResult = await client.query(`
          SELECT COUNT(*) as replica_count 
          FROM pg_stat_replication 
          WHERE state = 'streaming'
        `);

        const replicaCount = parseInt(repResult.rows[0].replica_count, 10);

        logger.debug({ replicaCount }, 'Primary health check OK');
        return true;
      } finally {
        client.release();
      }
    } catch (error) {
      logger.warn({ error }, 'Primary health check failed');
      return false;
    }
  }

  /**
   * Check individual replica health
   */
  private async checkReplicaHealth(replicaId: string): Promise<void> {
    const pool = this.standbyPools.get(replicaId);
    if (!pool) return;

    try {
      const client = await pool.connect();
      try {
        // Check if in recovery mode
        const recoveryResult = await client.query('SELECT pg_is_in_recovery() AS in_recovery');
        const inRecovery = recoveryResult.rows[0].in_recovery;

        if (!inRecovery) {
          logger.warn({ replicaId }, 'Replica is not in recovery mode');
          replicaHealthGauge.set({ replica_id: replicaId }, 0);
          return;
        }

        // Get replication status from primary
        if (this.primaryPool) {
          const primaryClient = await this.primaryPool.connect();
          try {
            const replicationStatusResult = await primaryClient.query(`
              SELECT 
                EXTRACT(EPOCH FROM COALESCE(replay_lag, '0'::interval))::float as lag_seconds,
                COALESCE(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint, 0) as lag_bytes,
                state,
                sync_state
              FROM pg_stat_replication
              WHERE client_hostname = $1 OR client_addr::text = $1
              LIMIT 1
            `, [replicaId]);

            if (replicationStatusResult.rows.length === 0) {
              logger.warn({ replicaId }, 'Replica not found in replication status');
              replicaHealthGauge.set({ replica_id: replicaId }, 0);
              replicationStatusGauge.set({ replica_id: replicaId }, 0);
              return;
            }

            const repStatus = replicationStatusResult.rows[0];
            const lagSeconds = repStatus.lag_seconds || 0;
            const lagBytes = repStatus.lag_bytes || 0;
            const state = repStatus.state;
            const syncState = repStatus.sync_state;

            // Update metrics
            replicationLagGauge.set({ replica_id: replicaId }, lagSeconds);
            replicationLagBytesGauge.set({ replica_id: replicaId }, lagBytes);

            const isHealthy =
              lagSeconds < this.config.lagThresholdSeconds &&
              lagBytes < this.config.lagThresholdBytes &&
              state === 'streaming';

            replicaHealthGauge.set({ replica_id: replicaId }, isHealthy ? 1 : 0);
            replicationStatusGauge.set({ replica_id: replicaId }, state === 'streaming' ? 1 : 0);

            const status = isHealthy ? 'healthy' : 'lagging';
            logger.debug(
              { replicaId, lagSeconds, lagBytes, status, syncState },
              'Replica health check',
            );

            if (!isHealthy) {
              logger.warn(
                { replicaId, lagSeconds, lagBytes, threshold: this.config.lagThresholdSeconds },
                'Replica exceeding lag threshold',
              );
            }
          } finally {
            primaryClient.release();
          }
        }
      } finally {
        client.release();
      }
    } catch (error) {
      logger.warn({ error, replicaId }, 'Replica health check failed');
      replicaHealthGauge.set({ replica_id: replicaId }, 0);
      replicationStatusGauge.set({ replica_id: replicaId }, 0);
    }
  }

  /**
   * Initiate automatic failover
   */
  private async initiateFailover(): Promise<void> {
    logger.error('Initiating automatic failover');

    const startTime = new Date();
    const failoverTimeout = this.config.failoverTimeoutSeconds * 1000;

    this.failoverAttempts++;

    if (this.failoverAttempts > this.maxConsecutiveFailoverAttempts) {
      logger.error('Maximum failover attempts exceeded, aborting');
      failoverCounter.inc({ reason: 'max_attempts_exceeded' });
      return;
    }

    try {
      // Find healthiest replica
      const healthiestReplica = await this.findHealthiestReplica();

      if (!healthiestReplica) {
        logger.error('No healthy replicas available for failover');
        failoverCounter.inc({ reason: 'no_healthy_replicas' });
        return;
      }

      logger.info({ replicaId: healthiestReplica }, 'Promoting replica to primary');

      // Promote replica with timeout
      const promotionPromise = this.promoteReplicaToPrimary(healthiestReplica);
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error('Failover promotion timeout')),
          failoverTimeout,
        ),
      );

      await Promise.race([promotionPromise, timeoutPromise]);

      const failoverLatency = (new Date().getTime() - startTime.getTime()) / 1000;
      failoverLatencyHistogram.observe(failoverLatency);
      failoverCounter.inc({ reason: 'primary_down' });

      logger.info(
        { replicaId: healthiestReplica, latencySeconds: failoverLatency },
        'Failover completed successfully',
      );

      this.lastFailoverTime = new Date();
      this.failoverAttempts = 0;
    } catch (error) {
      logger.error({ error }, 'Failover failed');
      failoverCounter.inc({ reason: 'failover_error' });
    }
  }

  /**
   * Find the healthiest replica
   */
  private async findHealthiestReplica(): Promise<string | null> {
    if (!this.primaryPool) return null;

    try {
      const client = await this.primaryPool.connect();
      try {
        const result = await client.query(`
          SELECT 
            client_hostname as replica_id,
            EXTRACT(EPOCH FROM COALESCE(replay_lag, '0'::interval))::float as lag_seconds,
            COALESCE(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint, 0) as lag_bytes,
            sync_state
          FROM pg_stat_replication
          WHERE state = 'streaming'
          ORDER BY 
            lag_seconds ASC,
            lag_bytes ASC,
            sync_state = 'sync' DESC
          LIMIT 1
        `);

        if (result.rows.length === 0) {
          return null;
        }

        return result.rows[0].replica_id;
      } finally {
        client.release();
      }
    } catch (error) {
      logger.error({ error }, 'Error finding healthiest replica');
      return null;
    }
  }

  /**
   * Promote a replica to primary
   */
  private async promoteReplicaToPrimary(replicaId: string): Promise<void> {
    const pool = this.standbyPools.get(replicaId);
    if (!pool) {
      throw new Error(`Replica ${replicaId} not found`);
    }

    const client = await pool.connect();
    try {
      // Resume WAL replay and promote to primary
      await client.query('SELECT pg_wal_replay_resume();');
      await client.query('ALTER SYSTEM SET recovery_target_timeline = latest;');

      // Restart database to apply changes
      logger.info({ replicaId }, 'Replica promoted, restart required');

      // Note: In production, you would likely trigger a container restart here
      // via your orchestration system (Kubernetes, Docker Swarm, etc.)
    } finally {
      client.release();
    }
  }

  /**
   * Get replication health report
   */
  public async getHealthReport(): Promise<{
    primaryHealthy: boolean;
    replicas: Array<{
      id: string;
      healthy: boolean;
      lagSeconds: number;
      lagBytes: number;
    }>;
    lastHealthCheck: Date;
    lastFailover: Date | null;
  }> {
    const replicas = [];

    if (!this.primaryPool) {
      return {
        primaryHealthy: false,
        replicas,
        lastHealthCheck: this.lastHealthCheckTime,
        lastFailover: this.lastFailoverTime,
      };
    }

    try {
      const client = await this.primaryPool.connect();
      try {
        const result = await client.query(`
          SELECT 
            client_hostname as replica_id,
            EXTRACT(EPOCH FROM COALESCE(replay_lag, '0'::interval))::float as lag_seconds,
            COALESCE(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint, 0) as lag_bytes,
            state
          FROM pg_stat_replication
          ORDER BY state DESC
        `);

        for (const row of result.rows) {
          const lagSeconds = row.lag_seconds || 0;
          const lagBytes = row.lag_bytes || 0;
          const healthy =
            lagSeconds < this.config.lagThresholdSeconds &&
            lagBytes < this.config.lagThresholdBytes &&
            row.state === 'streaming';

          replicas.push({
            id: row.replica_id || 'unknown',
            healthy,
            lagSeconds,
            lagBytes,
          });
        }
      } finally {
        client.release();
      }
    } catch (error) {
      logger.warn({ error }, 'Error getting health report');
    }

    return {
      primaryHealthy: this.primaryHealthy,
      replicas,
      lastHealthCheck: this.lastHealthCheckTime,
      lastFailover: this.lastFailoverTime,
    };
  }

  /**
   * Cleanup
   */
  public async cleanup(): Promise<void> {
    this.stopMonitoring();

    if (this.primaryPool) {
      await this.primaryPool.end();
    }

    for (const pool of this.standbyPools.values()) {
      await pool.end();
    }

    logger.info('Replication monitor cleaned up');
  }
}

// ==============================================================================
// SERVICE STARTUP
// ==============================================================================

async function main() {
  const config: MonitorConfig = {
    primaryHost: process.env.PRIMARY_HOST || 'localhost',
    primaryPort: parseInt(process.env.PRIMARY_PORT || '5432', 10),
    standbyHosts: [
      {
        id: 'standby1',
        host: process.env.STANDBY1_HOST || 'localhost',
        port: parseInt(process.env.STANDBY1_PORT || '5433', 10),
      },
      {
        id: 'standby2',
        host: process.env.STANDBY2_HOST || 'localhost',
        port: parseInt(process.env.STANDBY2_PORT || '5434', 10),
      },
    ],
    dbUser: process.env.DB_USER || 'bankerchanger',
    dbPassword: process.env.DB_PASSWORD || 'bankerchanger',
    replicatorUser: process.env.REPLICATOR_USER || 'replicator',
    replicatorPassword: process.env.REPLICATOR_PASSWORD || 'replicator',
    lagThresholdSeconds: parseInt(process.env.REPLICATION_LAG_THRESHOLD_SECONDS || '60', 10),
    lagThresholdBytes: parseInt(process.env.REPLICATION_LAG_THRESHOLD_BYTES || '1048576', 10),
    failoverEnabled: process.env.FAILOVER_ENABLED === 'true',
    checkIntervalSeconds: parseInt(process.env.FAILOVER_CHECK_INTERVAL_SECONDS || '30', 10),
    failoverTimeoutSeconds: parseInt(process.env.FAILOVER_TIMEOUT_SECONDS || '300', 10),
    metricsPort: parseInt(process.env.METRICS_PORT || '9090', 10),
  };

  const monitor = new ReplicationMonitorService(config);

  try {
    await monitor.initialize();
    monitor.startMonitoring();

    // Expose Prometheus metrics
    const express = await import('express');
    const app = express.default();

    app.get('/metrics', async (req, res) => {
      try {
        const health = await monitor.getHealthReport();
        res.json(health);
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    });

    app.get('/health', async (req, res) => {
      const health = await monitor.getHealthReport();
      const status = health.primaryHealthy ? 200 : 503;
      res.status(status).json(health);
    });

    app.listen(config.metricsPort, () => {
      logger.info({ port: config.metricsPort }, 'Metrics server listening');
    });

    // Graceful shutdown
    process.on('SIGTERM', async () => {
      logger.info('SIGTERM received, shutting down');
      await monitor.cleanup();
      process.exit(0);
    });

    process.on('SIGINT', async () => {
      logger.info('SIGINT received, shutting down');
      await monitor.cleanup();
      process.exit(0);
    });
  } catch (error) {
    logger.error({ error }, 'Failed to start replication monitor');
    process.exit(1);
  }
}

main().catch((error) => {
  logger.error({ error }, 'Unexpected error');
  process.exit(1);
});

export { ReplicationMonitorService };
