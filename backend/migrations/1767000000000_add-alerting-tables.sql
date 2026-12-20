-- Migration: Add observability tables for synthetic monitoring, RUM, SLO tracking, and cost monitoring
-- Issue #552: Synthetic monitoring and uptime tracking
-- Issue #553: Real user monitoring (RUM)
-- Issue #554: SLA/SLO tracking and reporting
-- Issue #555: Cost monitoring and optimization

-- ============================================================================
-- Issue #552: Synthetic Monitoring and Uptime Tracking
-- ============================================================================

CREATE TABLE IF NOT EXISTS synthetic_checks (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('api_health', 'user_flow', 'websocket', 'database', 'third_party')),
    target_url TEXT,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    regions TEXT[] NOT NULL DEFAULT ARRAY['us-east', 'us-west', 'eu-west']::TEXT[],
    interval_seconds INTEGER NOT NULL DEFAULT 60,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    timeout_ms INTEGER NOT NULL DEFAULT 10000,
    expected_status INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_synthetic_checks_enabled ON synthetic_checks (enabled) WHERE enabled = TRUE;
CREATE INDEX IF NOT EXISTS idx_synthetic_checks_type ON synthetic_checks (type);

CREATE TABLE IF NOT EXISTS synthetic_check_results (
    id BIGSERIAL PRIMARY KEY,
    check_id INTEGER NOT NULL REFERENCES synthetic_checks(id) ON DELETE CASCADE,
    region TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('success', 'failure')),
    latency_ms INTEGER,
    status_code INTEGER,
    error_message TEXT,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_synthetic_check_results_check_checked
    ON synthetic_check_results (check_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_synthetic_check_results_region_checked
    ON synthetic_check_results (region, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_synthetic_check_results_checked_at
    ON synthetic_check_results (checked_at DESC);

-- Aggregated daily uptime table for >99% accuracy reporting
CREATE TABLE IF NOT EXISTS uptime_daily (
    check_id INTEGER NOT NULL REFERENCES synthetic_checks(id) ON DELETE CASCADE,
    region TEXT NOT NULL,
    date DATE NOT NULL,
    total_checks INTEGER NOT NULL DEFAULT 0,
    successful_checks INTEGER NOT NULL DEFAULT 0,
    uptime_percent NUMERIC(6, 3) NOT NULL DEFAULT 0,
    PRIMARY KEY (check_id, region, date)
);

CREATE INDEX IF NOT EXISTS idx_uptime_daily_date ON uptime_daily (date DESC);
CREATE INDEX IF NOT EXISTS idx_uptime_daily_check_date ON uptime_daily (check_id, date DESC);

-- ============================================================================
-- Issue #553: Real User Monitoring (RUM)
-- ============================================================================

CREATE TABLE IF NOT EXISTS rum_events (
    id BIGSERIAL PRIMARY KEY,
    session_id TEXT,
    page_url TEXT,
    event_type TEXT NOT NULL CHECK (event_type IN ('page_load', 'api_request', 'js_error', 'resource', 'vital')),
    metric_name TEXT,
    metric_value NUMERIC,
    lcp_ms NUMERIC,
    fid_ms NUMERIC,
    cls NUMERIC,
    api_latency_ms NUMERIC,
    resource_url TEXT,
    resource_duration_ms NUMERIC,
    error_message TEXT,
    error_stack TEXT,
    country TEXT,
    region TEXT,
    device_type TEXT,
    browser TEXT,
    os TEXT,
    user_agent TEXT,
    sampled BOOLEAN NOT NULL DEFAULT TRUE,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rum_events_recorded_at ON rum_events (recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_rum_events_country_recorded ON rum_events (country, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_rum_events_device_recorded ON rum_events (device_type, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_rum_events_event_type_recorded ON rum_events (event_type, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_rum_events_session_id ON rum_events (session_id);

-- ============================================================================
-- Issue #554: SLA/SLO Tracking and Reporting
-- ============================================================================

CREATE TABLE IF NOT EXISTS slo_definitions (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    service TEXT NOT NULL,
    metric_type TEXT NOT NULL CHECK (metric_type IN ('availability', 'latency', 'error_rate')),
    target NUMERIC NOT NULL,
    window_days INTEGER NOT NULL DEFAULT 30,
    latency_percentile NUMERIC,
    threshold_ms NUMERIC,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_slo_definitions_service ON slo_definitions (service);
CREATE INDEX IF NOT EXISTS idx_slo_definitions_enabled ON slo_definitions (enabled) WHERE enabled = TRUE;

CREATE TABLE IF NOT EXISTS slo_measurements (
    id BIGSERIAL PRIMARY KEY,
    slo_id INTEGER NOT NULL REFERENCES slo_definitions(id) ON DELETE CASCADE,
    window_start TIMESTAMPTZ NOT NULL,
    window_end TIMESTAMPTZ NOT NULL,
    measured_value NUMERIC,
    target_value NUMERIC,
    compliance BOOLEAN,
    total_requests BIGINT,
    good_requests BIGINT,
    bad_requests BIGINT,
    p99_latency_ms NUMERIC,
    error_rate NUMERIC,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_slo_measurements_slo_window
    ON slo_measurements (slo_id, window_end DESC);

CREATE TABLE IF NOT EXISTS error_budgets (
    id BIGSERIAL PRIMARY KEY,
    slo_id INTEGER NOT NULL REFERENCES slo_definitions(id) ON DELETE CASCADE,
    period_start TIMESTAMPTZ NOT NULL,
    period_end TIMESTAMPTZ NOT NULL,
    budget_total NUMERIC NOT NULL DEFAULT 0,
    budget_consumed NUMERIC NOT NULL DEFAULT 0,
    budget_remaining NUMERIC NOT NULL DEFAULT 0,
    burn_rate NUMERIC,
    status TEXT NOT NULL DEFAULT 'healthy' CHECK (status IN ('healthy', 'warning', 'critical', 'exhausted')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_error_budgets_slo_period
    ON error_budgets (slo_id, period_start DESC);
CREATE INDEX IF NOT EXISTS idx_error_budgets_status ON error_budgets (status);

CREATE TABLE IF NOT EXISTS slo_reports (
    id BIGSERIAL PRIMARY KEY,
    slo_id INTEGER NOT NULL REFERENCES slo_definitions(id) ON DELETE CASCADE,
    month DATE NOT NULL,
    compliance_percent NUMERIC(6, 3),
    target_percent NUMERIC(6, 3),
    met BOOLEAN,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (slo_id, month)
);

CREATE INDEX IF NOT EXISTS idx_slo_reports_month ON slo_reports (month DESC);

-- ============================================================================
-- Issue #555: Cost Monitoring and Optimization
-- ============================================================================

CREATE TABLE IF NOT EXISTS cost_records (
    id BIGSERIAL PRIMARY KEY,
    provider TEXT NOT NULL,
    service TEXT NOT NULL,
    resource_id TEXT,
    resource_type TEXT,
    region TEXT,
    customer_id TEXT,
    amount NUMERIC(14, 4) NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    usage_quantity NUMERIC,
    usage_unit TEXT,
    period_start TIMESTAMPTZ NOT NULL,
    period_end TIMESTAMPTZ NOT NULL,
    tags JSONB NOT NULL DEFAULT '{}'::jsonb,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cost_records_period ON cost_records (period_start, period_end);
CREATE INDEX IF NOT EXISTS idx_cost_records_service ON cost_records (service);
CREATE INDEX IF NOT EXISTS idx_cost_records_customer ON cost_records (customer_id);
CREATE INDEX IF NOT EXISTS idx_cost_records_provider ON cost_records (provider);

CREATE TABLE IF NOT EXISTS cost_anomalies (
    id BIGSERIAL PRIMARY KEY,
    service TEXT NOT NULL,
    resource_id TEXT,
    expected_amount NUMERIC(14, 4),
    actual_amount NUMERIC(14, 4),
    deviation_percent NUMERIC(8, 2),
    severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved', 'ignored')),
    notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_cost_anomalies_detected_at ON cost_anomalies (detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_cost_anomalies_status ON cost_anomalies (status);
CREATE INDEX IF NOT EXISTS idx_cost_anomalies_service ON cost_anomalies (service);

CREATE TABLE IF NOT EXISTS cost_recommendations (
    id BIGSERIAL PRIMARY KEY,
    service TEXT NOT NULL,
    resource_id TEXT,
    recommendation_type TEXT NOT NULL,
    description TEXT,
    estimated_monthly_savings NUMERIC(14, 4),
    priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'applied', 'dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    applied_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_cost_recommendations_status ON cost_recommendations (status);
CREATE INDEX IF NOT EXISTS idx_cost_recommendations_service ON cost_recommendations (service);

-- ============================================================================
-- Seed default SLO definitions
-- ============================================================================

INSERT INTO slo_definitions (name, service, metric_type, target, window_days, latency_percentile, threshold_ms, enabled)
VALUES
    ('API Availability 99.95%', 'api', 'availability', 99.95, 30, NULL, NULL, TRUE),
    ('API p99 Latency <200ms', 'api', 'latency', 99.0, 30, 99, 200, TRUE),
    ('API Error Rate <0.1%', 'api', 'error_rate', 0.1, 30, NULL, NULL, TRUE)
ON CONFLICT (name) DO NOTHING;

-- ============================================================================
-- Cleanup function for old observability data
-- ============================================================================

CREATE OR REPLACE FUNCTION cleanup_observability_data()
RETURNS TABLE (
    synthetic_results_deleted BIGINT,
    rum_events_deleted BIGINT,
    cost_records_deleted BIGINT
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_synthetic_deleted BIGINT;
    v_rum_deleted BIGINT;
    v_cost_deleted BIGINT;
BEGIN
    -- Delete synthetic check results older than 90 days
    DELETE FROM synthetic_check_results
    WHERE checked_at < NOW() - INTERVAL '90 days';
    GET DIAGNOSTICS v_synthetic_deleted = ROW_COUNT;

    -- Delete RUM events older than 90 days
    DELETE FROM rum_events
    WHERE recorded_at < NOW() - INTERVAL '90 days';
    GET DIAGNOSTICS v_rum_deleted = ROW_COUNT;

    -- Delete cost records older than 24 months
    DELETE FROM cost_records
    WHERE period_end < NOW() - INTERVAL '24 months';
    GET DIAGNOSTICS v_cost_deleted = ROW_COUNT;

    RETURN QUERY SELECT v_synthetic_deleted, v_rum_deleted, v_cost_deleted;
END;
$$;

COMMENT ON FUNCTION cleanup_observability_data() IS
    'Removes observability data past retention: synthetic results (>90 days), RUM events (>90 days), cost records (>24 months).';