-- Migration: Data Retention, Full-Text Search, and High Availability
-- Version: 008
-- Description: Add tables and indexes for data retention policies, compliance reporting,
--              full-text search optimization, and high availability replication

BEGIN;

-- =====================================================================
-- 1. DATA RETENTION TABLES
-- =====================================================================

CREATE TABLE IF NOT EXISTS retention_policies (
  id SERIAL PRIMARY KEY,
  entity_type VARCHAR(100) NOT NULL UNIQUE,
  retention_days INTEGER NOT NULL DEFAULT 365,
  archive_days INTEGER NOT NULL DEFAULT 180,
  enabled BOOLEAN NOT NULL DEFAULT true,
  description TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS archived_records (
  id BIGSERIAL PRIMARY KEY,
  entity_type VARCHAR(100) NOT NULL,
  entity_id TEXT NOT NULL,
  original_table VARCHAR(100) NOT NULL,
  archived_data JSONB NOT NULL,
  archived_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  archived_by VARCHAR(255),
  retention_policy_id INTEGER REFERENCES retention_policies(id),
  UNIQUE(entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS compliance_reports (
  id BIGSERIAL PRIMARY KEY,
  policy_id INTEGER REFERENCES retention_policies(id),
  report_date TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  records_processed INTEGER DEFAULT 0,
  records_archived INTEGER DEFAULT 0,
  records_deleted INTEGER DEFAULT 0,
  storage_freed_bytes BIGINT DEFAULT 0,
  status VARCHAR(50) DEFAULT 'pending',
  error_message TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  completed_at TIMESTAMP WITH TIME ZONE
);

-- Retention policy indexes
CREATE INDEX IF NOT EXISTS idx_retention_policies_entity_type 
  ON retention_policies(entity_type);
CREATE INDEX IF NOT EXISTS idx_retention_policies_enabled 
  ON retention_policies(enabled);

-- Archived records indexes
CREATE INDEX IF NOT EXISTS idx_archived_records_entity_type 
  ON archived_records(entity_type);
CREATE INDEX IF NOT EXISTS idx_archived_records_archived_at 
  ON archived_records(archived_at);
CREATE INDEX IF NOT EXISTS idx_archived_records_retention_policy 
  ON archived_records(retention_policy_id);

-- Compliance reports indexes
CREATE INDEX IF NOT EXISTS idx_compliance_reports_policy_id 
  ON compliance_reports(policy_id);
CREATE INDEX IF NOT EXISTS idx_compliance_reports_status 
  ON compliance_reports(status);
CREATE INDEX IF NOT EXISTS idx_compliance_reports_report_date 
  ON compliance_reports(report_date);

-- =====================================================================
-- 2. FULL-TEXT SEARCH INDEXES AND ENHANCEMENTS
-- =====================================================================

-- Enable extensions
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- Create GIN indexes for full-text search on markets
CREATE INDEX IF NOT EXISTS idx_markets_fts ON markets 
  USING gin(to_tsvector('english', 
    coalesce(fighter_a, '') || ' ' ||
    coalesce(fighter_b, '') || ' ' ||
    coalesce(weight_class, '') || ' ' ||
    coalesce(venue, '')
  ));

-- Create trigram indexes for fuzzy search
CREATE INDEX IF NOT EXISTS idx_markets_fighter_a_trgm ON markets 
  USING gin (fighter_a gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_markets_fighter_b_trgm ON markets 
  USING gin (fighter_b gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_markets_venue_trgm ON markets 
  USING gin (venue gin_trgm_ops);

-- Full-text indexes on disputes
CREATE INDEX IF NOT EXISTS idx_disputes_fts ON disputes
  USING gin(to_tsvector('english', 
    coalesce(reason, '') || ' ' ||
    coalesce(admin_notes, '')
  ));

-- Indexes for blockchain events
CREATE INDEX IF NOT EXISTS idx_blockchain_events_fts ON blockchain_events
  USING gin(to_tsvector('english', 
    coalesce(event_type, '')
  ));

-- =====================================================================
-- 3. CONNECTION POOL MONITORING TABLE
-- =====================================================================

CREATE TABLE IF NOT EXISTS pool_metrics_history (
  id BIGSERIAL PRIMARY KEY,
  timestamp TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  total_connections INTEGER NOT NULL,
  active_connections INTEGER NOT NULL,
  idle_connections INTEGER NOT NULL,
  waiting_requests INTEGER NOT NULL,
  connection_utilization DECIMAL(5,2) NOT NULL,
  avg_query_time INTEGER NOT NULL,
  connection_errors INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pool_metrics_timestamp 
  ON pool_metrics_history(timestamp DESC);

-- =====================================================================
-- 4. HIGH AVAILABILITY AND REPLICATION TABLES
-- =====================================================================

CREATE TABLE IF NOT EXISTS replication_status (
  id SERIAL PRIMARY KEY,
  replica_id VARCHAR(100) NOT NULL UNIQUE,
  is_connected BOOLEAN DEFAULT false,
  replica_lag_bytes BIGINT DEFAULT 0,
  replica_lag_seconds INTEGER DEFAULT 0,
  last_sync TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  is_up_to_date BOOLEAN DEFAULT false,
  sync_percentage DECIMAL(5,2) DEFAULT 0,
  status VARCHAR(50) DEFAULT 'unknown',
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS failover_events (
  id VARCHAR(100) PRIMARY KEY,
  event_timestamp TIMESTAMP WITH TIME ZONE NOT NULL,
  previous_primary VARCHAR(255) NOT NULL,
  new_primary VARCHAR(255) NOT NULL,
  reason TEXT NOT NULL,
  success BOOLEAN NOT NULL DEFAULT false,
  error_messages TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS consistency_checks (
  id BIGSERIAL PRIMARY KEY,
  replica_id VARCHAR(100) NOT NULL,
  table_name VARCHAR(100) NOT NULL,
  primary_checksum TEXT NOT NULL,
  replica_checksum TEXT NOT NULL,
  is_consistent BOOLEAN NOT NULL,
  checked_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Replication status indexes
CREATE INDEX IF NOT EXISTS idx_replication_status_replica_id 
  ON replication_status(replica_id);
CREATE INDEX IF NOT EXISTS idx_replication_status_is_connected 
  ON replication_status(is_connected);
CREATE INDEX IF NOT EXISTS idx_replication_status_status 
  ON replication_status(status);

-- Failover events indexes
CREATE INDEX IF NOT EXISTS idx_failover_events_timestamp 
  ON failover_events(event_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_failover_events_success 
  ON failover_events(success);

-- Consistency checks indexes
CREATE INDEX IF NOT EXISTS idx_consistency_checks_replica_id 
  ON consistency_checks(replica_id);
CREATE INDEX IF NOT EXISTS idx_consistency_checks_checked_at 
  ON consistency_checks(checked_at DESC);

-- =====================================================================
-- 5. INSERT DEFAULT RETENTION POLICIES
-- =====================================================================

INSERT INTO retention_policies (entity_type, retention_days, archive_days, enabled, description)
VALUES 
  ('bet', 730, 365, true, 'Keep bets for 2 years, archive after 1 year'),
  ('dispute', 1095, 365, true, 'Keep disputes for 3 years for legal compliance'),
  ('user_session', 90, 30, true, 'Keep sessions for 90 days, archive after 30'),
  ('notification_job', 365, 90, true, 'Keep notifications for 1 year, archive after 3 months'),
  ('blockchain_event', 730, 180, true, 'Keep blockchain events for 2 years')
ON CONFLICT (entity_type) DO NOTHING;

-- =====================================================================
-- 6. DISASTER RECOVERY AUTOMATION TABLES
-- =====================================================================

CREATE TABLE IF NOT EXISTS dr_drill_runs (
  id BIGSERIAL PRIMARY KEY,
  drill_id VARCHAR(100) NOT NULL UNIQUE,
  drill_type VARCHAR(50) NOT NULL,
  scenario VARCHAR(100) NOT NULL,
  primary_region VARCHAR(50) NOT NULL,
  secondary_region VARCHAR(50) NOT NULL,
  status VARCHAR(50) NOT NULL DEFAULT 'pending',
  started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  completed_at TIMESTAMP WITH TIME ZONE,
  rto_target_seconds INTEGER NOT NULL DEFAULT 3600,
  rpo_target_seconds INTEGER NOT NULL DEFAULT 900,
  actual_rto_seconds INTEGER,
  actual_rpo_seconds INTEGER,
  rto_met BOOLEAN,
  rpo_met BOOLEAN,
  success BOOLEAN NOT NULL DEFAULT false,
  steps_executed INTEGER DEFAULT 0,
  steps_failed INTEGER DEFAULT 0,
  error_messages TEXT,
  report JSONB,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS failover_orchestration_state (
  id SERIAL PRIMARY KEY,
  orchestration_id VARCHAR(100) NOT NULL UNIQUE,
  component VARCHAR(100) NOT NULL,
  current_state VARCHAR(50) NOT NULL DEFAULT 'idle',
  previous_state VARCHAR(50),
  active_region VARCHAR(50),
  target_region VARCHAR(50),
  trigger_type VARCHAR(50),
  trigger_reason TEXT,
  is_automated BOOLEAN NOT NULL DEFAULT true,
  started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  completed_at TIMESTAMP WITH TIME ZONE,
  last_heartbeat TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  metadata JSONB,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cross_region_backups (
  id BIGSERIAL PRIMARY KEY,
  backup_id VARCHAR(100) NOT NULL UNIQUE,
  source_region VARCHAR(50) NOT NULL,
  target_region VARCHAR(50) NOT NULL,
  resource_type VARCHAR(50) NOT NULL,
  resource_id VARCHAR(255) NOT NULL,
  backup_type VARCHAR(50) NOT NULL DEFAULT 'incremental',
  size_bytes BIGINT DEFAULT 0,
  checksum TEXT,
  status VARCHAR(50) NOT NULL DEFAULT 'pending',
  started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  completed_at TIMESTAMP WITH TIME ZONE,
  duration_seconds INTEGER,
  retention_until TIMESTAMP WITH TIME ZONE,
  verified BOOLEAN NOT NULL DEFAULT false,
  error_message TEXT,
  metadata JSONB
);

CREATE TABLE IF NOT EXISTS sync_verification_results (
  id BIGSERIAL PRIMARY KEY,
  verification_id VARCHAR(100) NOT NULL,
  source_region VARCHAR(50) NOT NULL,
  target_region VARCHAR(50) NOT NULL,
  resource_type VARCHAR(50) NOT NULL,
  resource_id VARCHAR(255) NOT NULL,
  source_checksum TEXT,
  target_checksum TEXT,
  is_in_sync BOOLEAN NOT NULL DEFAULT false,
  lag_seconds INTEGER DEFAULT 0,
  records_compared BIGINT DEFAULT 0,
  records_mismatched BIGINT DEFAULT 0,
  verified_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  details JSONB
);

-- DR drill reporting indexes
CREATE INDEX IF NOT EXISTS idx_dr_drill_runs_drill_type
  ON dr_drill_runs(drill_type);
CREATE INDEX IF NOT EXISTS idx_dr_drill_runs_status
  ON dr_drill_runs(status);
CREATE INDEX IF NOT EXISTS idx_dr_drill_runs_started_at
  ON dr_drill_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_dr_drill_runs_success
  ON dr_drill_runs(success);

-- Failover orchestration indexes
CREATE INDEX IF NOT EXISTS idx_failover_orchestration_component
  ON failover_orchestration_state(component);
CREATE INDEX IF NOT EXISTS idx_failover_orchestration_state
  ON failover_orchestration_state(current_state);
CREATE INDEX IF NOT EXISTS idx_failover_orchestration_updated_at
  ON failover_orchestration_state(updated_at DESC);

-- Cross-region backup indexes
CREATE INDEX IF NOT EXISTS idx_cross_region_backups_target_region
  ON cross_region_backups(target_region);
CREATE INDEX IF NOT EXISTS idx_cross_region_backups_resource
  ON cross_region_backups(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_cross_region_backups_status
  ON cross_region_backups(status);
CREATE INDEX IF NOT EXISTS idx_cross_region_backups_started_at
  ON cross_region_backups(started_at DESC);

-- Sync verification indexes
CREATE INDEX IF NOT EXISTS idx_sync_verification_resource
  ON sync_verification_results(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_sync_verification_in_sync
  ON sync_verification_results(is_in_sync);
CREATE INDEX IF NOT EXISTS idx_sync_verification_verified_at
  ON sync_verification_results(verified_at DESC);

-- =====================================================================
-- 7. INFRASTRUCTURE COST OPTIMIZATION TABLES
-- =====================================================================

CREATE TABLE IF NOT EXISTS cost_optimization_recommendations (
  id BIGSERIAL PRIMARY KEY,
  recommendation_id VARCHAR(100) NOT NULL UNIQUE,
  category VARCHAR(50) NOT NULL,
  resource_type VARCHAR(50) NOT NULL,
  resource_id VARCHAR(255) NOT NULL,
  region VARCHAR(50),
  current_config JSONB,
  recommended_config JSONB,
  estimated_monthly_savings DECIMAL(12,2) DEFAULT 0,
  estimated_annual_savings DECIMAL(12,2) DEFAULT 0,
  confidence_score DECIMAL(5,2) DEFAULT 0,
  risk_level VARCHAR(20) DEFAULT 'low',
  status VARCHAR(50) NOT NULL DEFAULT 'open',
  applied_at TIMESTAMP WITH TIME ZONE,
  dismissed_at TIMESTAMP WITH TIME ZONE,
  dismissed_reason TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rightsizing_history (
  id BIGSERIAL PRIMARY KEY,
  resource_type VARCHAR(50) NOT NULL,
  resource_id VARCHAR(255) NOT NULL,
  region VARCHAR(50),
  previous_instance_type VARCHAR(100),
  new_instance_type VARCHAR(100),
  cpu_utilization_avg DECIMAL(5,2),
  cpu_utilization_p95 DECIMAL(5,2),
  memory_utilization_avg DECIMAL(5,2),
  memory_utilization_p95 DECIMAL(5,2),
  monthly_cost_before DECIMAL(12,2),
  monthly_cost_after DECIMAL(12,2),
  monthly_savings DECIMAL(12,2),
  performance_impact VARCHAR(50) DEFAULT 'none',
  applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  applied_by VARCHAR(255),
  metadata JSONB
);

CREATE TABLE IF NOT EXISTS reserved_instance_coverage (
  id BIGSERIAL PRIMARY KEY,
  reservation_id VARCHAR(100) NOT NULL UNIQUE,
  resource_type VARCHAR(50) NOT NULL,
  instance_family VARCHAR(50),
  region VARCHAR(50) NOT NULL,
  term_months INTEGER NOT NULL DEFAULT 12,
  payment_option VARCHAR(50) NOT NULL DEFAULT 'no_upfront',
  quantity INTEGER NOT NULL DEFAULT 1,
  hourly_cost DECIMAL(12,4),
  on_demand_hourly_cost DECIMAL(12,4),
  utilization_percentage DECIMAL(5,2) DEFAULT 0,
  expires_at TIMESTAMP WITH TIME ZONE,
  status VARCHAR(50) NOT NULL DEFAULT 'active',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS spot_instance_usage (
  id BIGSERIAL PRIMARY KEY,
  instance_id VARCHAR(255) NOT NULL,
  instance_type VARCHAR(100) NOT NULL,
  region VARCHAR(50) NOT NULL,
  workload_type VARCHAR(100),
  interruption_count INTEGER DEFAULT 0,
  running_hours DECIMAL(12,2) DEFAULT 0,
  spot_cost DECIMAL(12,2) DEFAULT 0,
  on_demand_cost DECIMAL(12,2) DEFAULT 0,
  savings DECIMAL(12,2) DEFAULT 0,
  status VARCHAR(50) NOT NULL DEFAULT 'running',
  started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  terminated_at TIMESTAMP WITH TIME ZONE,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS storage_tier_policies (
  id SERIAL PRIMARY KEY,
  policy_name VARCHAR(100) NOT NULL UNIQUE,
  resource_type VARCHAR(50) NOT NULL,
  current_tier VARCHAR(50) NOT NULL,
  target_tier VARCHAR(50) NOT NULL,
  transition_after_days INTEGER NOT NULL DEFAULT 30,
  expiration_after_days INTEGER,
  enabled BOOLEAN NOT NULL DEFAULT true,
  estimated_monthly_savings DECIMAL(12,2) DEFAULT 0,
  last_applied_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS network_cost_metrics (
  id BIGSERIAL PRIMARY KEY,
  metric_timestamp TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  region VARCHAR(50) NOT NULL,
  source_zone VARCHAR(50),
  destination_zone VARCHAR(50),
  traffic_type VARCHAR(50) NOT NULL,
  bytes_transferred BIGINT DEFAULT 0,
  cost DECIMAL(12,4) DEFAULT 0,
  request_count BIGINT DEFAULT 0,
  nat_gateway_hours DECIMAL(12,2) DEFAULT 0,
  metadata JSONB
);

-- Cost dashboard indexes
CREATE INDEX IF NOT EXISTS idx_cost_recommendations_category
  ON cost_optimization_recommendations(category);
CREATE INDEX IF NOT EXISTS idx_cost_recommendations_status
  ON cost_optimization_recommendations(status);
CREATE INDEX IF NOT EXISTS idx_cost_recommendations_resource
  ON cost_optimization_recommendations(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_cost_recommendations_savings
  ON cost_optimization_recommendations(estimated_monthly_savings DESC);

CREATE INDEX IF NOT EXISTS idx_rightsizing_history_resource
  ON rightsizing_history(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_rightsizing_history_applied_at
  ON rightsizing_history(applied_at DESC);

CREATE INDEX IF NOT EXISTS idx_reserved_instance_region
  ON reserved_instance_coverage(region);
CREATE INDEX IF NOT EXISTS idx_reserved_instance_status
  ON reserved_instance_coverage(status);
CREATE INDEX IF NOT EXISTS idx_reserved_instance_expires_at
  ON reserved_instance_coverage(expires_at);

CREATE INDEX IF NOT EXISTS idx_spot_instance_region
  ON spot_instance_usage(region);
CREATE INDEX IF NOT EXISTS idx_spot_instance_status
  ON spot_instance_usage(status);
CREATE INDEX IF NOT EXISTS idx_spot_instance_started_at
  ON spot_instance_usage(started_at DESC);

CREATE INDEX IF NOT EXISTS idx_storage_tier_policies_enabled
  ON storage_tier_policies(enabled);
CREATE INDEX IF NOT EXISTS idx_storage_tier_policies_resource_type
  ON storage_tier_policies(resource_type);

CREATE INDEX IF NOT EXISTS idx_network_cost_metrics_timestamp
  ON network_cost_metrics(metric_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_network_cost_metrics_region
  ON network_cost_metrics(region);
CREATE INDEX IF NOT EXISTS idx_network_cost_metrics_traffic_type
  ON network_cost_metrics(traffic_type);

COMMIT;
