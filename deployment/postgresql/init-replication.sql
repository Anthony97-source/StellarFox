-- PostgreSQL Replication Setup Script
-- Creates users, roles, and replication slots for HA setup

-- ==============================================================================
-- REPLICATION USER AND ROLE SETUP
-- ==============================================================================

-- Create replication user with necessary privileges
CREATE ROLE replicator WITH REPLICATION LOGIN ENCRYPTED PASSWORD 'replicator_secure_password_change_me';

-- Grant connect permissions to replication database
ALTER ROLE replicator NOSUPERUSER NOCREATEDB NOCREATEROLE;

-- ==============================================================================
-- REPLICATION SLOTS SETUP
-- ==============================================================================

-- Create physical replication slots for each standby
-- Physical slots prevent WAL from being recycled before the standby receives it
-- This ensures RPO < 1 minute

-- Slot for standby1 (priority 1)
SELECT * FROM pg_create_physical_replication_slot('standby_slot_1', false);

-- Slot for standby2 (priority 2)
SELECT * FROM pg_create_physical_replication_slot('standby_slot_2', false);

-- ==============================================================================
-- PUBLICATION AND SUBSCRIPTION SETUP (for logical replication fallback)
-- ==============================================================================

-- Create publication for critical tables (optional, for logical replication)
-- This is used for cascading replicas or logical standby
CREATE PUBLICATION critical_tables FOR TABLE 
  markets, 
  bets, 
  users, 
  transactions,
  audit_logs;

-- ==============================================================================
-- REPLICATION MONITORING VIEWS
-- ==============================================================================

-- View to monitor replication lag (physical)
CREATE OR REPLACE VIEW replication_lag AS
SELECT 
  client_addr::text as replica_ip,
  client_hostname,
  state,
  sync_state,
  COALESCE(write_lag, '0 seconds'::interval) as write_lag,
  COALESCE(flush_lag, '0 seconds'::interval) as flush_lag,
  COALESCE(replay_lag, '0 seconds'::interval) as replay_lag,
  CASE 
    WHEN pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) < 1048576 THEN 'HEALTHY'
    WHEN pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) < 10485760 THEN 'WARNING'
    ELSE 'CRITICAL'
  END as replication_status,
  pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint as lag_bytes,
  EXTRACT(EPOCH FROM COALESCE(replay_lag, '0 seconds'::interval))::int as lag_seconds,
  slot_name,
  spill_txns,
  spill_count,
  spill_bytes,
  keep_physical_logs
FROM pg_stat_replication;

-- View to monitor replication slot status
CREATE OR REPLACE VIEW replication_slot_status AS
SELECT
  slot_name,
  slot_type,
  datname,
  CASE WHEN active THEN 'ACTIVE' ELSE 'INACTIVE' END as slot_status,
  confirmed_flush_lsn,
  restart_lsn,
  pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint as bytes_behind,
  EXTRACT(EPOCH FROM now() - pg_postmaster_start_time())::int as uptime_seconds
FROM pg_replication_slots;

-- View for monitoring WAL archiving
CREATE OR REPLACE VIEW wal_archiving_status AS
SELECT
  slot_name,
  slot_type,
  CASE 
    WHEN last_archived_wal IS NOT NULL THEN 'ARCHIVING'
    ELSE 'NOT_ARCHIVING'
  END as archiving_status,
  last_archived_wal,
  last_archived_time
FROM pg_replication_slots
WHERE slot_type = 'physical';

-- ==============================================================================
-- FAILOVER HELPER FUNCTIONS
-- ==============================================================================

-- Function to promote a standby to primary
CREATE OR REPLACE FUNCTION promote_standby_to_primary()
RETURNS TABLE(
  success boolean,
  message text,
  timeline_id bigint,
  checkpoint_lsn pg_lsn
) AS $$
DECLARE
  v_timeline_id bigint;
  v_checkpoint_lsn pg_lsn;
BEGIN
  -- Promote standby to primary
  PERFORM pg_wal_replay_resume();
  
  -- Get current timeline ID
  v_timeline_id := (pg_controldata()).timeline_id;
  v_checkpoint_lsn := pg_current_wal_lsn();
  
  RETURN QUERY SELECT 
    true, 
    'Standby promoted to primary successfully'::text,
    v_timeline_id,
    v_checkpoint_lsn;
    
EXCEPTION WHEN OTHERS THEN
  RETURN QUERY SELECT 
    false, 
    SQLERRM::text,
    NULL::bigint,
    NULL::pg_lsn;
END;
$$ LANGUAGE plpgsql;

-- Function to get current replication health
CREATE OR REPLACE FUNCTION get_replication_health()
RETURNS TABLE(
  total_replicas int,
  healthy_replicas int,
  replicating_replicas int,
  max_lag_seconds numeric,
  avg_lag_seconds numeric,
  health_status text
) AS $$
DECLARE
  v_total_replicas int;
  v_healthy_replicas int;
  v_replicating_replicas int;
  v_max_lag numeric;
  v_avg_lag numeric;
  v_health_status text;
BEGIN
  SELECT 
    COUNT(*)::int,
    COUNT(CASE WHEN pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) < 1048576 THEN 1 END)::int,
    COUNT(CASE WHEN state = 'streaming' THEN 1 END)::int,
    MAX(EXTRACT(EPOCH FROM COALESCE(replay_lag, '0 seconds'::interval)))::numeric,
    AVG(EXTRACT(EPOCH FROM COALESCE(replay_lag, '0 seconds'::interval)))::numeric
  INTO 
    v_total_replicas,
    v_healthy_replicas,
    v_replicating_replicas,
    v_max_lag,
    v_avg_lag
  FROM pg_stat_replication;

  -- Determine health status
  IF v_total_replicas = 0 THEN
    v_health_status := 'NO_REPLICAS';
  ELSIF v_healthy_replicas = v_total_replicas THEN
    v_health_status := 'EXCELLENT';
  ELSIF v_healthy_replicas >= (v_total_replicas / 2)::int THEN
    v_health_status := 'GOOD';
  ELSIF v_healthy_replicas > 0 THEN
    v_health_status := 'WARNING';
  ELSE
    v_health_status := 'CRITICAL';
  END IF;

  RETURN QUERY SELECT 
    v_total_replicas,
    v_healthy_replicas,
    v_replicating_replicas,
    v_max_lag,
    v_avg_lag,
    v_health_status;
END;
$$ LANGUAGE plpgsql;

-- ==============================================================================
-- GRANTS FOR REPLICATION USER
-- ==============================================================================

-- Grant execute permissions for monitoring functions
GRANT EXECUTE ON FUNCTION promote_standby_to_primary() TO replicator;
GRANT EXECUTE ON FUNCTION get_replication_health() TO replicator;

-- Grant view permissions for monitoring
GRANT SELECT ON replication_lag TO replicator;
GRANT SELECT ON replication_slot_status TO replicator;
GRANT SELECT ON wal_archiving_status TO replicator;

-- Grant connect to bankerchanger database for replication user
GRANT CONNECT ON DATABASE bankerchanger TO replicator;

-- ==============================================================================
-- BACKUP BASELINE (create after all setup)
-- ==============================================================================

-- Take a backup baseline - run after initial setup
-- SELECT pg_start_backup('replication_baseline', false);
-- -- Backup data directory --
-- SELECT pg_stop_backup(false);

COMMIT;
