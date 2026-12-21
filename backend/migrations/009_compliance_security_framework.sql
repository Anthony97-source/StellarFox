-- Migration 009: Compliance and Security Framework
-- Implements data model for GDPR (#540), PCI DSS (#541),
-- security testing/vulnerability scanning (#542), and secret management (#543).

BEGIN;

-- ============================================================================
-- GDPR: Consent Management
-- ============================================================================

CREATE TABLE IF NOT EXISTS gdpr_consent_records (
    id                  BIGSERIAL PRIMARY KEY,
    user_id             BIGINT NOT NULL,
    consent_type        VARCHAR(64) NOT NULL,          -- e.g. marketing, analytics, essential
    purpose             TEXT NOT NULL,
    legal_basis         VARCHAR(32) NOT NULL,          -- consent, contract, legal_obligation, vital_interest, public_task, legitimate_interest
    status              VARCHAR(16) NOT NULL DEFAULT 'granted', -- granted, withdrawn, expired
    granted_at          TIMESTAMPTZ,
    withdrawn_at        TIMESTAMPTZ,
    expires_at          TIMESTAMPTZ,
    source              VARCHAR(64),                   -- web, mobile, api, import
    ip_address          INET,
    user_agent          TEXT,
    policy_version      VARCHAR(32) NOT NULL,
    evidence            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT gdpr_consent_status_chk CHECK (status IN ('granted', 'withdrawn', 'expired'))
);

CREATE INDEX IF NOT EXISTS idx_gdpr_consent_user_id ON gdpr_consent_records (user_id);
CREATE INDEX IF NOT EXISTS idx_gdpr_consent_status ON gdpr_consent_records (status);
CREATE INDEX IF NOT EXISTS idx_gdpr_consent_type ON gdpr_consent_records (consent_type);
CREATE INDEX IF NOT EXISTS idx_gdpr_consent_expires_at ON gdpr_consent_records (expires_at);
CREATE INDEX IF NOT EXISTS idx_gdpr_consent_user_type ON gdpr_consent_records (user_id, consent_type);

-- ============================================================================
-- GDPR: Data Subject Requests (access/export, erasure, rectification, portability)
-- ============================================================================

CREATE TABLE IF NOT EXISTS data_subject_requests (
    id                  BIGSERIAL PRIMARY KEY,
    user_id             BIGINT NOT NULL,
    request_type        VARCHAR(32) NOT NULL,          -- access, export, erasure, rectification, portability, restriction, objection
    status              VARCHAR(24) NOT NULL DEFAULT 'pending', -- pending, in_progress, completed, rejected, cancelled
    description         TEXT,
    request_payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
    response_payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
    verification_method VARCHAR(64),
    verified_at         TIMESTAMPTZ,
    received_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    due_at              TIMESTAMPTZ NOT NULL,          -- statutory deadline (e.g. 30 days)
    sla_days            INTEGER NOT NULL DEFAULT 30,
    completed_at        TIMESTAMPTZ,
    rejection_reason    TEXT,
    handled_by          BIGINT,
    export_location     TEXT,                          -- object storage reference for export artifacts
    export_expires_at   TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT dsr_type_chk CHECK (request_type IN ('access', 'export', 'erasure', 'rectification', 'portability', 'restriction', 'objection')),
    CONSTRAINT dsr_status_chk CHECK (status IN ('pending', 'in_progress', 'completed', 'rejected', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS idx_dsr_user_id ON data_subject_requests (user_id);
CREATE INDEX IF NOT EXISTS idx_dsr_status ON data_subject_requests (status);
CREATE INDEX IF NOT EXISTS idx_dsr_type ON data_subject_requests (request_type);
CREATE INDEX IF NOT EXISTS idx_dsr_due_at ON data_subject_requests (due_at);
CREATE INDEX IF NOT EXISTS idx_dsr_user_status ON data_subject_requests (user_id, status);
CREATE INDEX IF NOT EXISTS idx_dsr_open_due ON data_subject_requests (due_at) WHERE status IN ('pending', 'in_progress');

-- ============================================================================
-- GDPR: Processing Agreements (DPAs / data processing records)
-- ============================================================================

CREATE TABLE IF NOT EXISTS processing_agreements (
    id                  BIGSERIAL PRIMARY KEY,
    counterparty_name   VARCHAR(255) NOT NULL,
    counterparty_role   VARCHAR(32) NOT NULL,          -- processor, controller, sub_processor, joint_controller
    agreement_type      VARCHAR(32) NOT NULL DEFAULT 'dpa', -- dpa, baa, scc, other
    status              VARCHAR(24) NOT NULL DEFAULT 'draft', -- draft, active, expired, terminated
    signed_at           TIMESTAMPTZ,
    effective_at        TIMESTAMPTZ,
    expires_at          TIMESTAMPTZ,
    processing_purposes TEXT,
    data_categories     JSONB NOT NULL DEFAULT '[]'::jsonb,
    sub_processors      JSONB NOT NULL DEFAULT '[]'::jsonb,
    transfer_mechanism  VARCHAR(64),                   -- scc, adequacy_decision, bcr
    document_location   TEXT,
    review_due_at       TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT processing_agreement_status_chk CHECK (status IN ('draft', 'active', 'expired', 'terminated'))
);

CREATE INDEX IF NOT EXISTS idx_processing_agreements_status ON processing_agreements (status);
CREATE INDEX IF NOT EXISTS idx_processing_agreements_expires_at ON processing_agreements (expires_at);
CREATE INDEX IF NOT EXISTS idx_processing_agreements_review_due ON processing_agreements (review_due_at);

-- ============================================================================
-- GDPR: Data Protection Impact Assessments (DPIA)
-- ============================================================================

CREATE TABLE IF NOT EXISTS dpia_assessments (
    id                  BIGSERIAL PRIMARY KEY,
    title               VARCHAR(255) NOT NULL,
    description         TEXT,
    status              VARCHAR(24) NOT NULL DEFAULT 'draft', -- draft, in_review, approved, rejected, archived
    risk_level          VARCHAR(16),                   -- low, medium, high, critical
    processing_activity TEXT,
    data_categories     JSONB NOT NULL DEFAULT '[]'::jsonb,
    risks_identified    JSONB NOT NULL DEFAULT '[]'::jsonb,
    mitigations         JSONB NOT NULL DEFAULT '[]'::jsonb,
    dpo_approved_by     BIGINT,
    dpo_approved_at     TIMESTAMPTZ,
    next_review_at      TIMESTAMPTZ,
    created_by          BIGINT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT dpia_status_chk CHECK (status IN ('draft', 'in_review', 'approved', 'rejected', 'archived')),
    CONSTRAINT dpia_risk_chk CHECK (risk_level IS NULL OR risk_level IN ('low', 'medium', 'high', 'critical'))
);

CREATE INDEX IF NOT EXISTS idx_dpia_status ON dpia_assessments (status);
CREATE INDEX IF NOT EXISTS idx_dpia_risk_level ON dpia_assessments (risk_level);
CREATE INDEX IF NOT EXISTS idx_dpia_next_review_at ON dpia_assessments (next_review_at);

-- ============================================================================
-- GDPR: Breach Incidents (breach notification)
-- ============================================================================

CREATE TABLE IF NOT EXISTS breach_incidents (
    id                  BIGSERIAL PRIMARY KEY,
    incident_ref        VARCHAR(64) NOT NULL UNIQUE,
    title               VARCHAR(255) NOT NULL,
    description         TEXT,
    severity            VARCHAR(16) NOT NULL DEFAULT 'medium', -- low, medium, high, critical
    status              VARCHAR(24) NOT NULL DEFAULT 'open',   -- open, contained, investigating, resolved, closed
    detected_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    occurred_at         TIMESTAMPTZ,
    contained_at        TIMESTAMPTZ,
    resolved_at         TIMESTAMPTZ,
    affected_users      INTEGER NOT NULL DEFAULT 0,
    data_categories     JSONB NOT NULL DEFAULT '[]'::jsonb,
    root_cause          TEXT,
    remediation         TEXT,
    notification_due_at TIMESTAMPTZ,                   -- 72h regulator notification deadline
    regulator_notified_at TIMESTAMPTZ,
    subjects_notified_at  TIMESTAMPTZ,
    notification_required BOOLEAN NOT NULL DEFAULT FALSE,
    reported_by         BIGINT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT breach_severity_chk CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    CONSTRAINT breach_status_chk CHECK (status IN ('open', 'contained', 'investigating', 'resolved', 'closed'))
);

CREATE INDEX IF NOT EXISTS idx_breach_incidents_status ON breach_incidents (status);
CREATE INDEX IF NOT EXISTS idx_breach_incidents_severity ON breach_incidents (severity);
CREATE INDEX IF NOT EXISTS idx_breach_incidents_detected_at ON breach_incidents (detected_at);
CREATE INDEX IF NOT EXISTS idx_breach_incidents_notification_due ON breach_incidents (notification_due_at);

-- ============================================================================
-- GDPR: Retention Policies
-- ============================================================================

CREATE TABLE IF NOT EXISTS retention_policies (
    id                  BIGSERIAL PRIMARY KEY,
    data_category       VARCHAR(128) NOT NULL,
    description         TEXT,
    retention_days      INTEGER NOT NULL,
    legal_basis         VARCHAR(64),
    action              VARCHAR(24) NOT NULL DEFAULT 'delete', -- delete, anonymize, archive
    status              VARCHAR(16) NOT NULL DEFAULT 'active', -- active, inactive
    last_run_at         TIMESTAMPTZ,
    next_run_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT retention_action_chk CHECK (action IN ('delete', 'anonymize', 'archive')),
    CONSTRAINT retention_status_chk CHECK (status IN ('active', 'inactive'))
);

CREATE INDEX IF NOT EXISTS idx_retention_policies_status ON retention_policies (status);
CREATE INDEX IF NOT EXISTS idx_retention_policies_next_run_at ON retention_policies (next_run_at);

-- ============================================================================
-- PCI DSS: Payment Tokens (no PAN / CVV stored)
-- ============================================================================

CREATE TABLE IF NOT EXISTS payment_tokens (
    id                  BIGSERIAL PRIMARY KEY,
    user_id             BIGINT NOT NULL,
    token               VARCHAR(128) NOT NULL UNIQUE,  -- opaque token from payment processor
    token_provider      VARCHAR(64) NOT NULL,          -- e.g. stripe, adyen
    card_brand          VARCHAR(32),                   -- visa, mastercard, amex
    last4               CHAR(4),                       -- last four digits only
    exp_month           SMALLINT,
    exp_year            SMALLINT,
    is_default          BOOLEAN NOT NULL DEFAULT FALSE,
    status              VARCHAR(16) NOT NULL DEFAULT 'active', -- active, revoked, expired
    fingerprint         VARCHAR(128),                  -- processor-provided card fingerprint
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at          TIMESTAMPTZ,
    CONSTRAINT payment_token_status_chk CHECK (status IN ('active', 'revoked', 'expired')),
    CONSTRAINT payment_token_last4_chk CHECK (last4 IS NULL OR last4 ~ '^[0-9]{4}$'),
    CONSTRAINT payment_token_exp_month_chk CHECK (exp_month IS NULL OR (exp_month BETWEEN 1 AND 12)),
    CONSTRAINT payment_token_exp_year_chk CHECK (exp_year IS NULL OR (exp_year BETWEEN 2000 AND 2100))
);

CREATE INDEX IF NOT EXISTS idx_payment_tokens_user_id ON payment_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_payment_tokens_status ON payment_tokens (status);
CREATE INDEX IF NOT EXISTS idx_payment_tokens_provider ON payment_tokens (token_provider);

-- ============================================================================
-- Security Testing: Vulnerability Findings
-- ============================================================================

CREATE TABLE IF NOT EXISTS vulnerability_findings (
    id                  BIGSERIAL PRIMARY KEY,
    finding_ref         VARCHAR(128) NOT NULL UNIQUE,
    title               VARCHAR(255) NOT NULL,
    description         TEXT,
    source              VARCHAR(32) NOT NULL,          -- sast, dast, sca, iac, container, pentest, bug_bounty
    severity            VARCHAR(16) NOT NULL,          -- critical, high, medium, low, info
    status              VARCHAR(24) NOT NULL DEFAULT 'open', -- open, triaged, in_progress, fixed, accepted_risk, false_positive
    component           VARCHAR(255),                  -- affected package / file / service
    cve_id              VARCHAR(64),
    cvss_score          NUMERIC(3,1),
    remediation_advice  TEXT,
    detected_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    due_at              TIMESTAMPTZ,                   -- remediation SLA deadline
    sla_hours           INTEGER,                       -- e.g. 48 for critical
    fixed_at            TIMESTAMPTZ,
    verified_at         TIMESTAMPTZ,
    assigned_to         BIGINT,
    ticket_url          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT vuln_source_chk CHECK (source IN ('sast', 'dast', 'sca', 'iac', 'container', 'pentest', 'bug_bounty')),
    CONSTRAINT vuln_severity_chk CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
    CONSTRAINT vuln_status_chk CHECK (status IN ('open', 'triaged', 'in_progress', 'fixed', 'accepted_risk', 'false_positive'))
);

CREATE INDEX IF NOT EXISTS idx_vuln_findings_severity ON vulnerability_findings (severity);
CREATE INDEX IF NOT EXISTS idx_vuln_findings_status ON vulnerability_findings (status);
CREATE INDEX IF NOT EXISTS idx_vuln_findings_source ON vulnerability_findings (source);
CREATE INDEX IF NOT EXISTS idx_vuln_findings_due_at ON vulnerability_findings (due_at);
CREATE INDEX IF NOT EXISTS idx_vuln_findings_cve_id ON vulnerability_findings (cve_id);
CREATE INDEX IF NOT EXISTS idx_vuln_findings_open_due ON vulnerability_findings (due_at) WHERE status IN ('open', 'triaged', 'in_progress');

-- ============================================================================
-- Secret Management: Secret Versions and Audit Metadata
-- ============================================================================

CREATE TABLE IF NOT EXISTS secret_versions (
    id                  BIGSERIAL PRIMARY KEY,
    secret_path         VARCHAR(255) NOT NULL,         -- logical path in secret manager
    version             INTEGER NOT NULL,
    status              VARCHAR(16) NOT NULL DEFAULT 'active', -- active, rotated, revoked, destroyed
    checksum            VARCHAR(128),                  -- hash of secret value (never the value itself)
    created_by          BIGINT,
    rotated_at          TIMESTAMPTZ,
    expires_at          TIMESTAMPTZ,
    rotation_due_at     TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT secret_version_status_chk CHECK (status IN ('active', 'rotated', 'revoked', 'destroyed')),
    CONSTRAINT secret_version_unique UNIQUE (secret_path, version)
);

CREATE INDEX IF NOT EXISTS idx_secret_versions_path ON secret_versions (secret_path);
CREATE INDEX IF NOT EXISTS idx_secret_versions_status ON secret_versions (status);
CREATE INDEX IF NOT EXISTS idx_secret_versions_rotation_due ON secret_versions (rotation_due_at);

CREATE TABLE IF NOT EXISTS secret_audit_log (
    id                  BIGSERIAL PRIMARY KEY,
    secret_path         VARCHAR(255) NOT NULL,
    secret_version      INTEGER,
    action              VARCHAR(32) NOT NULL,          -- read, write, rotate, revoke, rollback, access_denied
    actor_id            BIGINT,
    actor_role          VARCHAR(64),
    source_ip           INET,
    success             BOOLEAN NOT NULL DEFAULT TRUE,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT secret_audit_action_chk CHECK (action IN ('read', 'write', 'rotate', 'revoke', 'rollback', 'access_denied'))
);

CREATE INDEX IF NOT EXISTS idx_secret_audit_path ON secret_audit_log (secret_path);
CREATE INDEX IF NOT EXISTS idx_secret_audit_actor ON secret_audit_log (actor_id);
CREATE INDEX IF NOT EXISTS idx_secret_audit_action ON secret_audit_log (action);
CREATE INDEX IF NOT EXISTS idx_secret_audit_created_at ON secret_audit_log (created_at);

COMMIT;