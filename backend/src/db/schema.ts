import {
  pgTable,
  serial,
  text,
  numeric,
  bigserial,
  boolean,
  timestamp,
  integer,
  jsonb,
  date,
  uniqueIndex,
  index,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const markets = pgTable(
  'markets',
  {
    id: serial('id').primaryKey(),
    market_id: text('market_id').notNull().unique(),
    contract_address: text('contract_address').notNull(),
    match_id: text('match_id').notNull(),
    fighter_a: text('fighter_a').notNull(),
    fighter_b: text('fighter_b').notNull(),
    category: text('category').notNull().default('OTHER'),
    weight_class: text('weight_class').default(''),
    title_fight: boolean('title_fight').default(false),
    venue: text('venue').default(''),
    scheduled_at: timestamp('scheduled_at', { withTimezone: true }).defaultNow(),
    status: text('status').default('open'),
    outcome: text('outcome'),
    pool_a: numeric('pool_a').default('0'),
    pool_b: numeric('pool_b').default('0'),
    pool_draw: numeric('pool_draw').default('0'),
    total_pool: numeric('total_pool').default('0'),
    min_bet_amount: numeric('min_bet_amount').notNull().default('1000000'),
    fee_bps: integer('fee_bps').default(200),
    resolved_at: timestamp('resolved_at', { withTimezone: true }),
    oracle_used: text('oracle_used'),
    lock_before_secs: integer('lock_before_secs').default(3600),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    ledger_sequence: integer('ledger_sequence').default(0),
    deleted_at: timestamp('deleted_at', { withTimezone: true }),
    deleted_by: text('deleted_by'),
  },
  (table) => ({
    market_id_idx: uniqueIndex('markets_market_id_idx').on(table.market_id),
    status_idx: index('markets_status_idx').on(table.status),
    category_idx: index('markets_category_idx').on(table.category),
    scheduled_at_idx: index('markets_scheduled_at_idx').on(table.scheduled_at),
    category_idx: index('markets_category_idx').on(sql`LOWER(${table.weight_class})`),
    search_idx: index('markets_search_idx').using(
      'gin',
      sql`to_tsvector('simple', concat_ws(' ', ${table.fighter_a}, ${table.fighter_b}, ${table.weight_class}, ${table.venue}))`,
    ),
  }),
);

export const probability_snapshots = pgTable(
  'probability_snapshots',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    market_id: text('market_id').notNull(),
    sampled_at: timestamp('sampled_at', { withTimezone: true }).notNull().defaultNow(),
    source: text('source').notNull(),
    probability_a: numeric('probability_a', { precision: 12, scale: 10 }).notNull(),
    probability_b: numeric('probability_b', { precision: 12, scale: 10 }).notNull(),
    probability_draw: numeric('probability_draw', { precision: 12, scale: 10 }).notNull(),
    pool_a: numeric('pool_a').notNull(),
    pool_b: numeric('pool_b').notNull(),
    pool_draw: numeric('pool_draw').notNull(),
    total_pool: numeric('total_pool').notNull(),
  },
  (table) => ({
    market_sample_unique_idx: uniqueIndex('probability_snapshots_market_sample_unique').on(
      table.market_id,
      table.sampled_at,
      table.source,
    ),
    market_sample_idx: index('probability_snapshots_market_sample_idx').on(
      table.market_id,
      table.sampled_at,
    ),
  }),
);

// ── Capacity Planning Tables ──────────────────────────────────────────────────

/** Resource metrics - current metric readings */
export const resourceMetrics = pgTable(
  'resource_metrics',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
    resourceType: text('resource_type').notNull(), // cpu, memory, disk, connections, etc.
    metricName: text('metric_name').notNull(), // specific metric name
    value: numeric('value').notNull(),
    unit: text('unit').notNull(), // percentage, bytes, count, etc.
    hostId: text('host_id'), // server/container identifier
    serviceName: text('service_name'), // service generating metric
    metadata: jsonb('metadata'), // additional context
  },
  (table) => ({
    timestamp_idx: index('idx_resource_metrics_timestamp').on(table.timestamp),
    type_name_idx: index('idx_resource_metrics_type_name').on(table.resourceType, table.metricName),
  }),
);

/** Capacity trends - aggregated metrics over time periods */
export const capacityTrends = pgTable(
  'capacity_trends',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    resourceType: text('resource_type').notNull(),
    metricName: text('metric_name').notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    periodType: text('period_type').notNull(), // 'hourly', 'daily', 'weekly', 'monthly'
    avgValue: numeric('avg_value').notNull(),
    minValue: numeric('min_value').notNull(),
    maxValue: numeric('max_value').notNull(),
    p95Value: numeric('p95_value'),
    p99Value: numeric('p99_value'),
    sampleCount: integer('sample_count').notNull().default(1),
    trendDirection: text('trend_direction'), // 'increasing', 'decreasing', 'stable'
    trendRate: numeric('trend_rate'), // rate of change per day
    volatility: numeric('volatility'), // standard deviation as percent of mean
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    resource_period_idx: index('idx_capacity_trends_resource_period').on(
      table.resourceType,
      table.metricName,
      table.periodType,
      table.periodStart,
    ),
  }),
);

/** Capacity forecasts - predicted future values */
export const capacityForecasts = pgTable(
  'capacity_forecasts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    resourceType: text('resource_type').notNull(),
    metricName: text('metric_name').notNull(),
    forecastDate: date('forecast_date').notNull(),
    forecastTimestamp: timestamp('forecast_timestamp', { withTimezone: true }).notNull().defaultNow(),
    forecastMethod: text('forecast_method').notNull(), // 'linear_regression', 'exponential_smoothing', 'arima'
    forecastValue: numeric('forecast_value').notNull(),
    confidenceIntervalLower: numeric('confidence_interval_lower'),
    confidenceIntervalUpper: numeric('confidence_interval_upper'),
    confidenceLevel: numeric('confidence_level'), // 0-1
    modelRSquared: numeric('model_r_squared'), // R² fit value
    mape: numeric('mape'), // Mean Absolute Percentage Error
    actualValue: numeric('actual_value'), // actual value when known
    predictionError: numeric('prediction_error'), // error when actual is known
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    resource_date_idx: index('idx_capacity_forecasts_resource_date').on(
      table.resourceType,
      table.metricName,
      table.forecastDate,
    ),
  }),
);

/** Capacity thresholds - alert thresholds */
export const capacityThresholds = pgTable(
  'capacity_thresholds',
  {
    id: serial('id').primaryKey(),
    resourceType: text('resource_type').notNull(),
    metricName: text('metric_name').notNull(),
    warningThreshold: numeric('warning_threshold').notNull(),
    criticalThreshold: numeric('critical_threshold').notNull(),
    forecastWarningDays: integer('forecast_warning_days').notNull().default(7),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
);

/** Capacity alerts - alert history */
export const capacityAlerts = pgTable(
  'capacity_alerts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    thresholdId: integer('threshold_id'),
    resourceType: text('resource_type').notNull(),
    metricName: text('metric_name').notNull(),
    alertLevel: text('alert_level').notNull(), // 'warning', 'critical'
    currentValue: numeric('current_value').notNull(),
    thresholdValue: numeric('threshold_value').notNull(),
    alertType: text('alert_type'), // 'current_value', 'forecast_based'
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    resolved_idx: index('idx_capacity_alerts_resolved').on(table.resolvedAt),
  }),
);

/** Capacity recommendations - actionable recommendations */
export const capacityRecommendations = pgTable(
  'capacity_recommendations',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    resourceType: text('resource_type').notNull(),
    metricName: text('metric_name').notNull(),
    recommendation: text('recommendation').notNull(),
    urgency: text('urgency').notNull(), // 'low', 'medium', 'high'
    recommendedAction: text('recommended_action'),
    estimatedImpact: text('estimated_impact'),
    implementationEffort: text('implementation_effort'), // 'easy', 'moderate', 'difficult'
    forecastDate: date('forecast_date'),
    implemented: boolean('implemented').default(false),
    implementedAt: timestamp('implemented_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    urgency_idx: index('idx_capacity_recommendations_urgency').on(table.urgency),
  }),
);

export const bets = pgTable(
  'bets',
  {
    id: serial('id').primaryKey(),
    market_id: text('market_id').notNull().references(() => markets.market_id),
    bettor_address: text('bettor_address').notNull(),
    side: text('side').notNull(),
    amount: numeric('amount').notNull(),
    amount_xlm: numeric('amount_xlm').default('0'),
    placed_at: timestamp('placed_at', { withTimezone: true }).defaultNow(),
    expires_at: timestamp('expires_at', { withTimezone: true }),
    claimed: boolean('claimed').default(false),
    claimed_at: timestamp('claimed_at', { withTimezone: true }),
    payout: numeric('payout'),
    tx_hash: text('tx_hash').notNull().unique(),
    ledger_sequence: integer('ledger_sequence').default(0),
  },
  (table) => ({
    market_id_idx: index('bets_market_id_idx').on(table.market_id),
    bettor_address_idx: index('bets_bettor_address_idx').on(table.bettor_address),
    expires_at_idx: index('bets_expires_at_idx').on(table.expires_at),
    market_id_claimed_idx: index('bets_market_id_claimed_idx').on(table.market_id, table.claimed),
    tx_hash_idx: uniqueIndex('bets_tx_hash_idx').on(table.tx_hash),
  }),
);

export const blockchain_events = pgTable(
  'blockchain_events',
  {
    id: serial('id').primaryKey(),
    contract_address: text('contract_address').notNull(),
    event_type: text('event_type').notNull(),
    payload: jsonb('payload').default('{}'),
    ledger_sequence: integer('ledger_sequence').notNull(),
    ledger_close_time: timestamp('ledger_close_time', { withTimezone: true }).defaultNow(),
    tx_hash: text('tx_hash').notNull().unique(),
    processed: boolean('processed').default(false),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    tx_hash_idx: uniqueIndex('blockchain_events_tx_hash_idx').on(table.tx_hash),
    processed_idx: index('blockchain_events_processed_idx').on(table.processed),
  }),
);

export const indexer_checkpoints = pgTable('indexer_checkpoints', {
  id: serial('id').primaryKey(),
  last_processed_ledger: integer('last_processed_ledger').notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const indexer_ledger_ranges = pgTable(
  'indexer_ledger_ranges',
  {
    id: serial('id').primaryKey(),
    start_ledger: integer('start_ledger').notNull(),
    end_ledger: integer('end_ledger').notNull(),
    processed_at: timestamp('processed_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    rangeUnique: uniqueIndex('indexer_ledger_ranges_range_unique').on(
      table.start_ledger,
      table.end_ledger,
    ),
    startIdx: index('indexer_ledger_ranges_start_idx').on(table.start_ledger),
  }),
);

export const oracle_reports = pgTable(
  'oracle_reports',
  {
    id: serial('id').primaryKey(),
    match_id: text('match_id').notNull(),
    oracle_address: text('oracle_address').notNull(),
    outcome: text('outcome').notNull(),
    reported_at: timestamp('reported_at', { withTimezone: true }).notNull(),
    signature: text('signature').notNull(),
    accepted: boolean('accepted').default(false),
    tx_hash: text('tx_hash'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    match_id_idx: index('oracle_reports_match_id_idx').on(table.match_id),
    oracle_address_idx: index('oracle_reports_oracle_address_idx').on(table.oracle_address),
  }),
);

export const notification_jobs = pgTable(
  'notification_jobs',
  {
    id: serial('id').primaryKey(),
    bettor_address: text('bettor_address').notNull(),
    market_id: text('market_id').notNull().references(() => markets.market_id),
    job_type: text('job_type').notNull(),
    status: text('status').default('pending'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    processed_at: timestamp('processed_at', { withTimezone: true }),
    deleted_at: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    market_id_idx: index('notification_jobs_market_id_idx').on(table.market_id),
    status_idx: index('notification_jobs_status_idx').on(table.status),
  }),
);

export const disputes = pgTable(
  'disputes',
  {
    id: serial('id').primaryKey(),
    market_id: text('market_id').notNull().references(() => markets.market_id),
    user_id: text('user_id'),
    reason: text('reason').notNull(),
    evidence_url: text('evidence_url'),
    status: text('status').default('open'),
    admin_notes: text('admin_notes'),
    final_outcome: text('final_outcome'),
    raised_at: timestamp('raised_at', { withTimezone: true }).defaultNow(),
    reviewed_at: timestamp('reviewed_at', { withTimezone: true }),
    resolved_at: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => ({
    market_id_idx: index('disputes_market_id_idx').on(table.market_id),
    status_idx: index('disputes_status_idx').on(table.status),
    user_id_idx: index('disputes_user_id_idx').on(table.user_id),
  }),
);

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    password_hash: text('password_hash').notNull(),
    stellar_address: text('stellar_address'),
    email_verified: boolean('email_verified').default(false),
    two_factor_enabled: boolean('two_factor_enabled').default(false),
    two_factor_secret: text('two_factor_secret'), // AES-GCM encrypted
    role: text('role').default('user'), // 'user' | 'admin'
    session_version: integer('session_version').default(0),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    email_idx: uniqueIndex('users_email_idx').on(table.email),
  }),
);

export const user_sessions = pgTable(
  'user_sessions',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    session_token: text('session_token').notNull().unique(),
    expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('user_sessions_user_id_idx').on(table.user_id),
    expires_at_idx: index('user_sessions_expires_at_idx').on(table.expires_at),
  }),
);

export const password_reset_tokens = pgTable(
  'password_reset_tokens',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull(),
    token_hash: text('token_hash').notNull().unique(),
    expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('password_reset_tokens_user_id_idx').on(table.user_id),
    expires_at_idx: index('password_reset_tokens_expires_at_idx').on(table.expires_at),
  }),
);

export const distributions = pgTable(
  'distributions',
  {
    id: serial('id').primaryKey(),
    market_id: text('market_id').notNull().references(() => markets.market_id),
    bettor_address: text('bettor_address').notNull(),
    amount: numeric('amount').notNull(),
    status: text('status').default('pending'),
    tx_hash: text('tx_hash'),
    archived_at: timestamp('archived_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    market_id_idx: index('distributions_market_id_idx').on(table.market_id),
    status_idx: index('distributions_status_idx').on(table.status),
    created_at_idx: index('distributions_created_at_idx').on(table.created_at),
  }),
);

export const shares = pgTable(
  'shares',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull(),
    market_id: text('market_id').notNull().references(() => markets.market_id),
    outcome_id: integer('outcome_id').notNull(),
    quantity: numeric('quantity').notNull(),
    cost_basis: numeric('cost_basis').notNull(),
    realized_pnl: numeric('realized_pnl').default('0'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('shares_user_id_idx').on(table.user_id),
    market_id_idx: index('shares_market_id_idx').on(table.market_id),
    user_market_outcome_idx: uniqueIndex('shares_user_market_outcome_idx').on(
      table.user_id,
      table.market_id,
      table.outcome_id
    ),
  }),
);

export const proposals = pgTable(
  'proposals',
  {
    id: serial('id').primaryKey(),
    proposal_id: text('proposal_id').notNull().unique(),
    type: text('type').notNull(), // 'fee_rate' | 'add_token' | 'remove_token' | 'max_discount_rate'
    value: text('value').notNull(), // Stored as string; numeric or address depending on type
    description: text('description').notNull(),
    status: text('status').default('active'), // 'active' | 'passed' | 'failed' | 'executed'
    proposer: text('proposer').notNull(),
    votes_for: numeric('votes_for').default('0'),
    votes_against: numeric('votes_against').default('0'),
    votes_abstain: numeric('votes_abstain').default('0'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
    executed_at: timestamp('executed_at', { withTimezone: true }),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    proposal_id_idx: uniqueIndex('proposals_proposal_id_idx').on(table.proposal_id),
    status_idx: index('proposals_status_idx').on(table.status),
    created_at_idx: index('proposals_created_at_idx').on(table.created_at),
  }),
);

export const user_streaks = pgTable(
  'user_streaks',
  {
    id: serial('id').primaryKey(),
    address: text('address').notNull(),
    current_streak: integer('current_streak').notNull().default(0),
    best_streak: integer('best_streak').notNull().default(0),
    total_predictions: integer('total_predictions').notNull().default(0),
    last_prediction_date: date('last_prediction_date'),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    address_idx: uniqueIndex('user_streaks_address_idx').on(table.address),
  }),
);

export const achievements = pgTable(
  'achievements',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    category: text('category').notNull().default('general'), // 'streak' | 'volume' | 'referral' | 'general'
    threshold: integer('threshold').notNull().default(0),
    reward_label: text('reward_label').notNull().default(''),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    code_idx: uniqueIndex('achievements_code_idx').on(table.code),
  }),
);

export const user_achievements = pgTable(
  'user_achievements',
  {
    id: serial('id').primaryKey(),
    address: text('address').notNull(),
    achievement_id: integer('achievement_id')
      .notNull()
      .references(() => achievements.id, { onDelete: 'cascade' }),
    earned_at: timestamp('earned_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    address_idx: index('user_achievements_address_idx').on(table.address),
    address_achievement_unique: uniqueIndex('user_achievements_address_achievement_idx').on(
      table.address,
      table.achievement_id,
    ),
  }),
);

export const referrals = pgTable(
  'referrals',
  {
    id: serial('id').primaryKey(),
    referrer_address: text('referrer_address').notNull(),
    referred_address: text('referred_address').notNull(),
    referral_code: text('referral_code').notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'converted'
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    converted_at: timestamp('converted_at', { withTimezone: true }),
  },
  (table) => ({
    referred_address_idx: uniqueIndex('referrals_referred_address_idx').on(table.referred_address),
    referrer_address_idx: index('referrals_referrer_address_idx').on(table.referrer_address),
  }),
);

export const referral_payouts = pgTable(
  'referral_payouts',
  {
    id: serial('id').primaryKey(),
    referrer_address: text('referrer_address').notNull(),
    referred_address: text('referred_address').notNull(),
    level: integer('level').notNull().default(1),
    amount: numeric('amount').notNull().default('0'),
    source_amount: numeric('source_amount').notNull().default('0'),
    rate_bps: integer('rate_bps').notNull().default(0),
    status: text('status').notNull().default('pending'), // 'pending' | 'paid'
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    referrer_address_idx: index('referral_payouts_referrer_address_idx').on(table.referrer_address),
  }),
);

export const user_notifications = pgTable(
  'user_notifications',
  {
    id: serial('id').primaryKey(),
    address: text('address').notNull(),
    type: text('type').notNull(), // 'streak' | 'achievement' | 'referral' | 'leaderboard'
    title: text('title').notNull(),
    body: text('body').notNull(),
    payload: jsonb('payload').default('{}'),
    read: boolean('read').default(false),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    address_idx: index('user_notifications_address_idx').on(table.address),
    read_idx: index('user_notifications_read_idx').on(table.read),
  }),
);

// ============================================================================
// Security Features: MFA, Secrets, ABAC, Scanning
// ============================================================================

// MFA Credentials table
export const mfaCredentials = pgTable(
  'mfa_credentials',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // 'totp' | 'sms' | 'email' | 'biometric'
    credential: text('credential').notNull(), // encrypted secret
    backupCodes: text('backup_codes'), // encrypted JSON array
    isEnabled: boolean('is_enabled').default(false),
    isVerified: boolean('is_verified').default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    metadata: jsonb('metadata'),
  },
  (table) => ({
    userId_idx: index('mfa_credentials_user_id_idx').on(table.userId),
    type_idx: index('mfa_credentials_type_idx').on(table.type),
  }),
);

// MFA Audit Log table
export const mfaAuditLog = pgTable(
  'mfa_audit_log',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    action: text('action').notNull(), // 'mfa_registered', 'mfa_enabled', 'mfa_disabled', etc.
    mfaType: text('mfa_type'),
    success: boolean('success').default(true),
    timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    userId_idx: index('mfa_audit_log_user_id_idx').on(table.userId),
    action_idx: index('mfa_audit_log_action_idx').on(table.action),
    timestamp_idx: index('mfa_audit_log_timestamp_idx').on(table.timestamp),
  }),
);

// Encrypted Secrets table
export const encryptedSecrets = pgTable(
  'encrypted_secrets',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull().unique(),
    type: text('type').notNull(), // 'api_key' | 'database_url' | 'token' | 'custom'
    encryptedValue: text('encrypted_value').notNull(),
    iv: text('iv').notNull(), // initialization vector
    authTag: text('auth_tag').notNull(), // authentication tag for GCM
    isRotated: boolean('is_rotated').default(false),
    rotationInterval: integer('rotation_interval'), // days
    nextRotationAt: timestamp('next_rotation_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedBy: text('deleted_by'),
  },
  (table) => ({
    name_idx: uniqueIndex('encrypted_secrets_name_idx').on(table.name),
    type_idx: index('encrypted_secrets_type_idx').on(table.type),
    nextRotationAt_idx: index('encrypted_secrets_next_rotation_idx').on(table.nextRotationAt),
  }),
);

// Secret Rotation Log table
export const secretRotationLog = pgTable(
  'secret_rotation_log',
  {
    id: text('id').primaryKey(),
    secretId: text('secret_id').notNull().references(() => encryptedSecrets.id, { onDelete: 'cascade' }),
    oldEncryptedValue: text('old_encrypted_value').notNull(),
    newEncryptedValue: text('new_encrypted_value').notNull(),
    oldIv: text('old_iv').notNull(),
    newIv: text('new_iv').notNull(),
    oldAuthTag: text('old_auth_tag').notNull(),
    newAuthTag: text('new_auth_tag').notNull(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }).defaultNow(),
    rotatedBy: text('rotated_by').notNull(),
    reason: text('reason').default('scheduled'),
    status: text('status').notNull(), // 'pending' | 'completed' | 'failed'
  },
  (table) => ({
    secretId_idx: index('secret_rotation_log_secret_id_idx').on(table.secretId),
    rotatedAt_idx: index('secret_rotation_log_rotated_at_idx').on(table.rotatedAt),
  }),
);

// Secret Audit Log table
export const secretAuditLog = pgTable(
  'secret_audit_log',
  {
    id: text('id').primaryKey(),
    secretId: text('secret_id').notNull(),
    action: text('action').notNull(), // 'secret_created', 'secret_accessed', 'secret_rotated', etc.
    userId: text('user_id').notNull(),
    success: boolean('success').default(true),
    details: text('details'),
    timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    secretId_idx: index('secret_audit_log_secret_id_idx').on(table.secretId),
    userId_idx: index('secret_audit_log_user_id_idx').on(table.userId),
    action_idx: index('secret_audit_log_action_idx').on(table.action),
    timestamp_idx: index('secret_audit_log_timestamp_idx').on(table.timestamp),
  }),
);

// ABAC Policies table
export const abacPolicies = pgTable(
  'abac_policies',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    effect: text('effect').notNull(), // 'allow' | 'deny'
    subjectPolicy: text('subject_policy').notNull(), // JSON-serialized condition
    actionPolicy: text('action_policy').notNull(), // JSON-serialized condition
    resourcePolicy: text('resource_policy').notNull(), // JSON-serialized condition
    conditionPolicy: text('condition_policy'), // JSON-serialized condition (optional)
    priority: integer('priority').default(0),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    isEnabled: boolean('is_enabled').default(true),
  },
  (table) => ({
    name_idx: index('abac_policies_name_idx').on(table.name),
    effect_idx: index('abac_policies_effect_idx').on(table.effect),
    priority_idx: index('abac_policies_priority_idx').on(table.priority),
  }),
);

// ABAC Audit Log table
export const abacAuditLog = pgTable(
  'abac_audit_log',
  {
    id: text('id').primaryKey(),
    action: text('action').notNull(), // 'access_granted', 'access_denied', 'policy_created', etc.
    resourceId: text('resource_id').notNull(),
    userId: text('user_id').notNull(),
    success: boolean('success').default(true),
    timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    resourceId_idx: index('abac_audit_log_resource_id_idx').on(table.resourceId),
    userId_idx: index('abac_audit_log_user_id_idx').on(table.userId),
    action_idx: index('abac_audit_log_action_idx').on(table.action),
    timestamp_idx: index('abac_audit_log_timestamp_idx').on(table.timestamp),
  }),
);

// Security Scan Results table
export const securityScanResults = pgTable(
  'security_scan_results',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(), // 'sast' | 'dast' | 'dependency' | 'container'
    status: text('status').notNull(), // 'pending' | 'running' | 'completed' | 'failed'
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    resultsPath: text('results_path'),
    totalIssues: integer('total_issues').default(0),
    criticalIssues: integer('critical_issues').default(0),
    highIssues: integer('high_issues').default(0),
    mediumIssues: integer('medium_issues').default(0),
    lowIssues: integer('low_issues').default(0),
    logs: text('logs'),
  },
  (table) => ({
    type_idx: index('security_scan_results_type_idx').on(table.type),
    status_idx: index('security_scan_results_status_idx').on(table.status),
    startedAt_idx: index('security_scan_results_started_at_idx').on(table.startedAt),
  }),
);

// Security Vulnerabilities table
export const securityVulnerabilities = pgTable(
  'security_vulnerabilities',
  {
    id: text('id').primaryKey(),
    scanId: text('scan_id').notNull().references(() => securityScanResults.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // 'CVE', 'secret_leak', 'code_injection', etc.
    severity: text('severity').notNull(), // 'critical' | 'high' | 'medium' | 'low' | 'info'
    title: text('title').notNull(),
    description: text('description'),
    affectedComponent: text('affected_component').notNull(),
    affectedVersion: text('affected_version'),
    remediationAdvice: text('remediation_advice'),
    cvssScore: numeric('cvss_score', { precision: 4, scale: 1 }),
    cweId: text('cwe_id'),
    detectedAt: timestamp('detected_at', { withTimezone: true }).defaultNow(),
    status: text('status').notNull(), // 'open' | 'acknowledged' | 'remediated' | 'false_positive'
  },
  (table) => ({
    scanId_idx: index('security_vulnerabilities_scan_id_idx').on(table.scanId),
    severity_idx: index('security_vulnerabilities_severity_idx').on(table.severity),
    status_idx: index('security_vulnerabilities_status_idx').on(table.status),
// Analytics tables
export const analyticsUserSessions = pgTable(
  'user_sessions',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    session_id: text('session_id').notNull().unique(),
    device_info: jsonb('device_info'),
    browser: text('browser'),
    os: text('os'),
    ip_address: text('ip_address'),
    started_at: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    ended_at: timestamp('ended_at', { withTimezone: true }),
    duration_seconds: integer('duration_seconds'),
    page_views: integer('page_views').default(0),
    events_count: integer('events_count').default(0),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('user_sessions_user_id_idx').on(table.user_id),
    session_id_idx: index('user_sessions_session_id_idx').on(table.session_id),
    started_at_idx: index('user_sessions_started_at_idx').on(table.started_at),
  }),
);

export const analyticsUserEvents = pgTable(
  'user_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    session_id: text('session_id').notNull().references(() => analyticsUserSessions.session_id, { onDelete: 'cascade' }),
    event_type: text('event_type').notNull(),
    event_name: text('event_name').notNull(),
    page_url: text('page_url'),
    referrer_url: text('referrer_url'),
    event_data: jsonb('event_data'),
    duration_ms: integer('duration_ms'),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('user_events_user_id_idx').on(table.user_id),
    session_id_idx: index('user_events_session_id_idx').on(table.session_id),
    event_type_idx: index('user_events_event_type_idx').on(table.event_type),
    event_name_idx: index('user_events_event_name_idx').on(table.event_name),
    timestamp_idx: index('user_events_timestamp_idx').on(table.timestamp),
  }),
);

export const pageAnalytics = pgTable(
  'page_analytics',
  {
    id: serial('id').primaryKey(),
    page_url: text('page_url').notNull(),
    page_name: text('page_name').notNull(),
    date: date('date').notNull(),
    unique_visitors: integer('unique_visitors').default(0),
    page_views: integer('page_views').default(0),
    avg_time_on_page_seconds: numeric('avg_time_on_page_seconds').default('0'),
    bounce_rate: numeric('bounce_rate', { precision: 5, scale: 2 }).default('0'),
    scroll_depth_avg: numeric('scroll_depth_avg', { precision: 5, scale: 2 }).default('0'),
    ctr: numeric('ctr', { precision: 5, scale: 2 }).default('0'),
    conversion_rate: numeric('conversion_rate', { precision: 5, scale: 2 }).default('0'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    page_url_date_idx: index('page_analytics_page_url_date_idx').on(table.page_url, table.date),
    date_idx: index('page_analytics_date_idx').on(table.date),
  }),
);

export const heatmapData = pgTable(
  'heatmap_data',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    session_id: text('session_id').notNull().references(() => analyticsUserSessions.session_id, { onDelete: 'cascade' }),
    page_url: text('page_url').notNull(),
    interaction_type: text('interaction_type').notNull(),
    x_coordinate: integer('x_coordinate').notNull(),
    y_coordinate: integer('y_coordinate').notNull(),
    element_id: text('element_id'),
    element_class: text('element_class'),
    element_text: text('element_text'),
    viewport_width: integer('viewport_width'),
    viewport_height: integer('viewport_height'),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('heatmap_data_user_id_idx').on(table.user_id),
    session_id_idx: index('heatmap_data_session_id_idx').on(table.session_id),
    page_url_idx: index('heatmap_data_page_url_idx').on(table.page_url),
    interaction_type_idx: index('heatmap_data_interaction_type_idx').on(table.interaction_type),
  }),
);

export const sessionRecordings = pgTable(
  'session_recordings',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    session_id: text('session_id').notNull().references(() => analyticsUserSessions.session_id, { onDelete: 'cascade' }),
    recording_url: text('recording_url'),
    storage_key: text('storage_key'),
    duration_seconds: integer('duration_seconds'),
    event_count: integer('event_count').default(0),
    file_size_bytes: bigserial('file_size_bytes'),
    status: text('status').default('processing'),
    started_at: timestamp('started_at', { withTimezone: true }).notNull(),
    ended_at: timestamp('ended_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('session_recordings_user_id_idx').on(table.user_id),
    session_id_idx: index('session_recordings_session_id_idx').on(table.session_id),
    status_idx: index('session_recordings_status_idx').on(table.status),
  }),
);

export const heatmapAggregates = pgTable(
  'heatmap_aggregates',
  {
    id: serial('id').primaryKey(),
    page_url: text('page_url').notNull(),
    date: date('date').notNull(),
    interaction_type: text('interaction_type').notNull(),
    heatmap_json: jsonb('heatmap_json').notNull(),
    sample_count: integer('sample_count').default(0),
    grid_size: integer('grid_size').default(50),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    page_url_date_interaction_idx: index('heatmap_aggregates_page_url_date_interaction_idx').on(
      table.page_url,
      table.date,
      table.interaction_type,
    ),
    page_url_interaction_idx: index('heatmap_aggregates_page_url_interaction_idx').on(
      table.page_url,
      table.interaction_type,
    ),
  }),
);

export const userAnalyticsSummary = pgTable(
  'user_analytics_summary',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    date: date('date').notNull(),
    sessions_count: integer('sessions_count').default(0),
    page_views: integer('page_views').default(0),
    events_count: integer('events_count').default(0),
    total_time_seconds: integer('total_time_seconds').default(0),
    unique_pages_visited: integer('unique_pages_visited').default(0),
    conversions: integer('conversions').default(0),
    conversion_value: numeric('conversion_value', { precision: 15, scale: 2 }).default('0'),
    goals_completed: jsonb('goals_completed'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_date_idx: index('user_analytics_summary_user_id_date_idx').on(table.user_id, table.date),
    date_idx: index('user_analytics_summary_date_idx').on(table.date),
  }),
);

export const analyticsCustomEvents = pgTable(
  'analytics_custom_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    user_id: text('user_id'),
    event_category: text('event_category').notNull(),
    event_label: text('event_label').notNull(),
    event_value: integer('event_value'),
    event_metadata: jsonb('event_metadata'),
    page_url: text('page_url'),
    session_id: text('session_id'),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('analytics_custom_events_user_id_idx').on(table.user_id),
    event_category_idx: index('analytics_custom_events_event_category_idx').on(table.event_category),
    event_category_timestamp_idx: index('analytics_custom_events_event_category_timestamp_idx').on(
      table.event_category,
      table.timestamp,
    ),
    timestamp_idx: index('analytics_custom_events_timestamp_idx').on(table.timestamp),
  }),
);

export type Market = typeof markets.$inferSelect;
export type NewMarket = typeof markets.$inferInsert;
export type Bet = typeof bets.$inferSelect;
export type NewBet = typeof bets.$inferInsert;
export type BlockchainEvent = typeof blockchain_events.$inferSelect;
export type OracleReport = typeof oracle_reports.$inferSelect;
export type NotificationJob = typeof notification_jobs.$inferSelect;
export type Dispute = typeof disputes.$inferSelect;
export type NewDispute = typeof disputes.$inferInsert;
export type User = typeof users.$inferSelect;
export type MFACredential = typeof mfaCredentials.$inferSelect;
export type EncryptedSecret = typeof encryptedSecrets.$inferSelect;
export type ABACPolicy = typeof abacPolicies.$inferSelect;
export type SecurityScanResult = typeof securityScanResults.$inferSelect;
export type SecurityVulnerability = typeof securityVulnerabilities.$inferSelect;
export type AnalyticsUserSession = typeof analyticsUserSessions.$inferSelect;
export type NewAnalyticsUserSession = typeof analyticsUserSessions.$inferInsert;
export type AnalyticsUserEvent = typeof analyticsUserEvents.$inferSelect;
export type NewAnalyticsUserEvent = typeof analyticsUserEvents.$inferInsert;
export type PageAnalytics = typeof pageAnalytics.$inferSelect;
export type HeatmapData = typeof heatmapData.$inferSelect;
export type NewHeatmapData = typeof heatmapData.$inferInsert;
export type SessionRecording = typeof sessionRecordings.$inferSelect;
export type HeatmapAggregate = typeof heatmapAggregates.$inferSelect;
export type UserAnalyticsSummary = typeof userAnalyticsSummary.$inferSelect;
export type AnalyticsCustomEvent = typeof analyticsCustomEvents.$inferSelect;
export type NewAnalyticsCustomEvent = typeof analyticsCustomEvents.$inferInsert;
export type NewUser = typeof users.$inferInsert;
export type UserSession = typeof user_sessions.$inferSelect;
export type PasswordResetToken = typeof password_reset_tokens.$inferSelect;
export type Distribution = typeof distributions.$inferSelect;
export type NewDistribution = typeof distributions.$inferInsert;
export type Share = typeof shares.$inferSelect;
export type NewShare = typeof shares.$inferInsert;
export type Proposal = typeof proposals.$inferSelect;
export type NewProposal = typeof proposals.$inferInsert;

export const user_streaks = pgTable(
  'user_streaks',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id),
    current_streak: integer('current_streak').default(0),
    longest_streak: integer('longest_streak').default(0),
    total_wins: integer('total_wins').default(0),
    total_losses: integer('total_losses').default(0),
    last_result: text('last_result'), // 'win' | 'loss'
    last_resolved_at: timestamp('last_resolved_at', { withTimezone: true }),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: uniqueIndex('user_streaks_user_id_idx').on(table.user_id),
  }),
);

export const achievements = pgTable(
  'achievements',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    criteria: jsonb('criteria').default('{}'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    code_idx: uniqueIndex('achievements_code_idx').on(table.code),
  }),
);

export const user_achievements = pgTable(
  'user_achievements',
  {
    id: serial('id').primaryKey(),
    user_id: text('user_id').notNull().references(() => users.id),
    achievement_code: text('achievement_code').notNull().references(() => achievements.code),
    awarded_at: timestamp('awarded_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('user_achievements_user_id_idx').on(table.user_id),
    user_achievement_idx: uniqueIndex('user_achievements_user_achievement_idx').on(
      table.user_id,
      table.achievement_code,
    ),
  }),
);

export const referrals = pgTable(
  'referrals',
  {
    id: serial('id').primaryKey(),
    referrer_id: text('referrer_id').notNull().references(() => users.id),
    referred_id: text('referred_id').notNull().references(() => users.id),
    status: text('status').default('pending'), // 'pending' | 'active'
    bonus_rate_bps: integer('bonus_rate_bps').default(500),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    referrer_id_idx: index('referrals_referrer_id_idx').on(table.referrer_id),
    referred_id_idx: uniqueIndex('referrals_referred_id_idx').on(table.referred_id),
  }),
);

export const referral_payouts = pgTable(
  'referral_payouts',
  {
    id: serial('id').primaryKey(),
    referrer_id: text('referrer_id').notNull().references(() => users.id),
    referred_id: text('referred_id').notNull().references(() => users.id),
    tier: integer('tier').notNull().default(1),
    source_amount: numeric('source_amount').notNull(),
    payout_amount: numeric('payout_amount').notNull(),
    status: text('status').default('pending'), // 'pending' | 'paid'
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    paid_at: timestamp('paid_at', { withTimezone: true }),
  },
  (table) => ({
    referrer_id_idx: index('referral_payouts_referrer_id_idx').on(table.referrer_id),
    referred_id_idx: index('referral_payouts_referred_id_idx').on(table.referred_id),
    status_idx: index('referral_payouts_status_idx').on(table.status),
  }),
);

export type UserStreak = typeof user_streaks.$inferSelect;
export type NewUserStreak = typeof user_streaks.$inferInsert;
export type Achievement = typeof achievements.$inferSelect;
export type NewAchievement = typeof achievements.$inferInsert;
export type UserAchievement = typeof user_achievements.$inferSelect;
export type NewUserAchievement = typeof user_achievements.$inferInsert;
export type Referral = typeof referrals.$inferSelect;
export type NewReferral = typeof referrals.$inferInsert;
export type ReferralPayout = typeof referral_payouts.$inferSelect;
export type NewReferralPayout = typeof referral_payouts.$inferInsert;
export type UserNotification = typeof user_notifications.$inferSelect;
export type NewUserNotification = typeof user_notifications.$inferInsert;

// ---------------------------------------------------------------------------
// Webhook system
// ---------------------------------------------------------------------------

export const webhookSubscriptions = pgTable(
  'webhook_subscriptions',
  {
    id: text('id').primaryKey(),
    user_id: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    /** SHA-256 of the caller-supplied secret. Never store plaintext. */
    secret_hash: text('secret_hash').notNull(),
    /** JSONB array of topic strings, e.g. ["market.resolved", "bet.placed"] */
    topics: jsonb('topics').notNull().default([]),
    description: text('description'),
    status: text('status').notNull().default('active'), // 'active' | 'paused' | 'disabled'
    failure_count: integer('failure_count').notNull().default(0),
    last_delivery_at: timestamp('last_delivery_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    user_id_idx: index('webhook_subscriptions_user_id_idx').on(table.user_id),
    status_idx: index('webhook_subscriptions_status_idx').on(table.status),
    topics_gin_idx: index('webhook_subscriptions_topics_gin_idx').using('gin', table.topics),
  }),
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    webhook_id: text('webhook_id')
      .notNull()
      .references(() => webhookSubscriptions.id, { onDelete: 'cascade' }),
    event_id: text('event_id').notNull(),
    event_type: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    /** pending → retrying → success | exhausted */
    status: text('status').notNull().default('pending'),
    attempt_count: integer('attempt_count').notNull().default(0),
    last_http_status: integer('last_http_status'),
    last_error: text('last_error'),
    next_retry_at: timestamp('next_retry_at', { withTimezone: true }),
    delivered_at: timestamp('delivered_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    webhook_id_idx: index('webhook_deliveries_webhook_id_idx').on(table.webhook_id),
    event_id_idx: index('webhook_deliveries_event_id_idx').on(table.event_id),
    status_idx: index('webhook_deliveries_status_idx').on(table.status),
    retry_idx: index('webhook_deliveries_retry_idx').on(table.status, table.next_retry_at),
  }),
);

export type WebhookSubscription = typeof webhookSubscriptions.$inferSelect;
export type NewWebhookSubscription = typeof webhookSubscriptions.$inferInsert;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;

// ---------------------------------------------------------------------------
// Observability: anomaly detection, log insights, trace sampling
// ---------------------------------------------------------------------------

/** Learned baselines for anomaly detection (traffic, latency, error rate, ...) */
export const anomalyBaselines = pgTable(
  'anomaly_baselines',
  {
    id: serial('id').primaryKey(),
    metric_name: text('metric_name').notNull(),
    service_name: text('service_name').notNull().default('default'),
    /** 'traffic' | 'latency' | 'error_rate' | 'custom' */
    metric_type: text('metric_type').notNull().default('custom'),
    /** 'hourly' | 'daily' | 'weekly' */
    window: text('window').notNull().default('hourly'),
    mean: numeric('mean').notNull().default('0'),
    std_dev: numeric('std_dev').notNull().default('0'),
    min_value: numeric('min_value').notNull().default('0'),
    max_value: numeric('max_value').notNull().default('0'),
    p50: numeric('p50').notNull().default('0'),
    p95: numeric('p95').notNull().default('0'),
    p99: numeric('p99').notNull().default('0'),
    sample_count: integer('sample_count').notNull().default(0),
    /** Number of observations used to (re)train the baseline */
    training_samples: integer('training_samples').notNull().default(0),
    /** Accuracy of the model on the training set (0-1) */
    accuracy: numeric('accuracy', { precision: 5, scale: 4 }),
    last_trained_at: timestamp('last_trained_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    metric_service_window_idx: uniqueIndex('anomaly_baselines_metric_service_window_idx').on(
      table.metric_name,
      table.service_name,
      table.window,
    ),
    metric_type_idx: index('anomaly_baselines_metric_type_idx').on(table.metricType),
  }),
);

/** Individual anomaly detections produced by the detector */
export const anomalyDetections = pgTable(
  'anomaly_detections',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    baseline_id: integer('baseline_id').references(() => anomalyBaselines.id, { onDelete: 'set null' }),
    metric_name: text('metric_name').notNull(),
    service_name: text('service_name').notNull().default('default'),
    metric_type: text('metric_type').notNull().default('custom'),
    observed_value: numeric('observed_value').notNull(),
    expected_value: numeric('expected_value').notNull(),
    /** Signed deviation in standard deviations from the baseline mean */
    z_score: numeric('z_score').notNull().default('0'),
    /** 'low' | 'medium' | 'high' | 'critical' */
    severity: text('severity').notNull().default('medium'),
    /** Confidence of the detection (0-1) */
    confidence: numeric('confidence', { precision: 5, scale: 4 }).notNull().default('0'),
    /** 'traffic_spike' | 'traffic_drop' | 'latency_spike' | 'error_rate_change' | 'custom' */
    anomaly_type: text('anomaly_type').notNull().default('custom'),
    description: text('description'),
    metadata: jsonb('metadata').default('{}'),
    detected_at: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    /** Whether the detection was suppressed by a suppression rule */
    suppressed: boolean('suppressed').notNull().default(false),
    suppression_rule_id: integer('suppression_rule_id'),
    acknowledged: boolean('acknowledged').notNull().default(false),
    acknowledged_by: text('acknowledged_by'),
    acknowledged_at: timestamp('acknowledged_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    metric_detected_idx: index('anomaly_detections_metric_detected_idx').on(
      table.metric_name,
      table.detected_at,
    ),
    severity_idx: index('anomaly_detections_severity_idx').on(table.severity),
    suppressed_idx: index('anomaly_detections_suppressed_idx').on(table.suppressed),
    detected_at_idx: index('anomaly_detections_detected_at_idx').on(table.detected_at),
  }),
);

/** Rules for suppressing alerts for known / expected patterns */
export const alertSuppressionRules = pgTable(
  'alert_suppression_rules',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    /** Optional metric filter; null means match any metric */
    metric_name: text('metric_name'),
    service_name: text('service_name'),
    /** Optional anomaly type filter */
    anomaly_type: text('anomaly_type'),
    /** Optional severity filter */
    severity: text('severity'),
    /** JSONB matcher for metadata fields, e.g. {"deploy": true} */
    pattern: jsonb('pattern').default('{}'),
    /** 'always' | 'time_window' | 'maintenance' */
    suppression_type: text('suppression_type').notNull().default('always'),
    starts_at: timestamp('starts_at', { withTimezone: true }),
    ends_at: timestamp('ends_at', { withTimezone: true }),
    /** Max number of suppressions allowed within the window (null = unlimited) */
    max_suppressions: integer('max_suppressions'),
    enabled: boolean('enabled').notNull().default(true),
    created_by: text('created_by'),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    name_idx: uniqueIndex('alert_suppression_rules_name_idx').on(table.name),
    enabled_idx: index('alert_suppression_rules_enabled_idx').on(table.enabled),
    metric_idx: index('alert_suppression_rules_metric_idx').on(table.metricName),
  }),
);

/** Insights extracted from log analysis */
export const logInsights = pgTable(
  'log_insights',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** 'error_pattern' | 'performance_bottleneck' | 'security_anomaly' | 'recommendation' */
    insight_type: text('insight_type').notNull(),
    /** 'low' | 'medium' | 'high' | 'critical' */
    severity: text('severity').notNull().default('medium'),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    /** Normalized signature used to group recurring log patterns */
    pattern_signature: text('pattern_signature'),
    /** Number of log entries matching the pattern */
    occurrence_count: integer('occurrence_count').notNull().default(1),
    service_name: text('service_name'),
    /** Suggested root cause */
    root_cause: text('root_cause'),
    /** Actionable recommendation for remediation */
    recommendation: text('recommendation'),
    /** Confidence of the insight (0-1) */
    confidence: numeric('confidence', { precision: 5, scale: 4 }).notNull().default('0'),
    /** Sample log entries supporting the insight */
    sample_logs: jsonb('sample_logs').default('[]'),
    metadata: jsonb('metadata').default('{}'),
    first_seen_at: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    last_seen_at: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    resolved: boolean('resolved').notNull().default(false),
    resolved_at: timestamp('resolved_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    insight_type_idx: index('log_insights_insight_type_idx').on(table.insightType),
    severity_idx: index('log_insights_severity_idx').on(table.severity),
    signature_idx: index('log_insights_pattern_signature_idx').on(table.patternSignature),
    last_seen_idx: index('log_insights_last_seen_idx').on(table.lastSeenAt),
  }),
);

/** Per-trace sampling decisions (head-based and tail-based) */
export const traceSamplingDecisions = pgTable(
  'trace_sampling_decisions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    trace_id: text('trace_id').notNull(),
    /** 'head' | 'tail' */
    sampling_stage: text('sampling_stage').notNull().default('head'),
    /** 'sampled' | 'dropped' */
    decision: text('decision').notNull(),
    /** 'error' | 'slow' | 'important' | 'random' | 'adaptive' */
    reason: text('reason').notNull().default('random'),
    /** Effective sampling rate applied (0-1) */
    sample_rate: numeric('sample_rate', { precision: 5, scale: 4 }).notNull().default('1'),
    service_name: text('service_name'),
    operation_name: text('operation_name'),
    duration_ms: numeric('duration_ms'),
    has_error: boolean('has_error').notNull().default(false),
    /** Priority score used by tail-based sampling */
    priority: integer('priority').notNull().default(0),
    decided_at: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    trace_id_idx: uniqueIndex('trace_sampling_decisions_trace_id_idx').on(table.traceId),
    decision_idx: index('trace_sampling_decisions_decision_idx').on(table.decision),
    reason_idx: index('trace_sampling_decisions_reason_idx').on(table.reason),
    decided_at_idx: index('trace_sampling_decisions_decided_at_idx').on(table.decidedAt),
  }),
);

/** Aggregated trace sampling statistics per service / time bucket */
export const traceSamplingStats = pgTable(
  'trace_sampling_stats',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    service_name: text('service_name').notNull().default('default'),
    operation_name: text('operation_name').notNull().default('*'),
    bucket_start: timestamp('bucket_start', { withTimezone: true }).notNull(),
    bucket_end: timestamp('bucket_end', { withTimezone: true }).notNull(),
    total_traces: integer('total_traces').notNull().default(0),
    sampled_traces: integer('sampled_traces').notNull().default(0),
    dropped_traces: integer('dropped_traces').notNull().default(0),
    error_traces: integer('error_traces').notNull().default(0),
    slow_traces: integer('slow_traces').notNull().default(0),
    /** Fraction of important traces that were retained (0-1) */
    important_retention_rate: numeric('important_retention_rate', { precision: 5, scale: 4 }),
    /** Effective sampling rate for the bucket (0-1) */
    effective_sample_rate: numeric('effective_sample_rate', { precision: 5, scale: 4 }).notNull().default('0'),
    avg_latency_ms: numeric('avg_latency_ms'),
    p95_latency_ms: numeric('p95_latency_ms'),
    error_rate: numeric('error_rate', { precision: 5, scale: 4 }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    service_bucket_idx: uniqueIndex('trace_sampling_stats_service_bucket_idx').on(
      table.serviceName,
      table.operationName,
      table.bucketStart,
    ),
    bucket_start_idx: index('trace_sampling_stats_bucket_start_idx').on(table.bucketStart),
  }),
);

export type AnomalyBaseline = typeof anomalyBaselines.$inferSelect;
export type NewAnomalyBaseline = typeof anomalyBaselines.$inferInsert;
export type AnomalyDetection = typeof anomalyDetections.$inferSelect;
export type NewAnomalyDetection = typeof anomalyDetections.$inferInsert;
export type AlertSuppressionRule = typeof alertSuppressionRules.$inferSelect;
export type NewAlertSuppressionRule = typeof alertSuppressionRules.$inferInsert;
export type LogInsight = typeof logInsights.$inferSelect;
export type NewLogInsight = typeof logInsights.$inferInsert;
export type TraceSamplingDecision = typeof traceSamplingDecisions.$inferSelect;
export type NewTraceSamplingDecision = typeof traceSamplingDecisions.$inferInsert;
export type TraceSamplingStat = typeof traceSamplingStats.$inferSelect;
export type NewTraceSamplingStat = typeof traceSamplingStats.$inferInsert;
// Database performance benchmarking & storage optimization
// ---------------------------------------------------------------------------

/** A single benchmarking run (one per deployment / scheduled execution). */
export const dbBenchmarkRuns = pgTable(
  'db_benchmark_runs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    run_id: text('run_id').notNull().unique(),
    git_sha: text('git_sha'),
    environment: text('environment').notNull().default('development'),
    started_at: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completed_at: timestamp('completed_at', { withTimezone: true }),
    status: text('status').notNull().default('running'), // 'running' | 'completed' | 'failed'
    metadata: jsonb('metadata').default('{}'),
  },
  (table) => ({
    run_id_idx: uniqueIndex('db_benchmark_runs_run_id_idx').on(table.run_id),
    status_idx: index('db_benchmark_runs_status_idx').on(table.status),
    started_at_idx: index('db_benchmark_runs_started_at_idx').on(table.started_at),
  }),
);

/** Individual benchmark measurements belonging to a run. */
export const dbBenchmarkResults = pgTable(
  'db_benchmark_results',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    run_id: text('run_id')
      .notNull()
      .references(() => dbBenchmarkRuns.run_id, { onDelete: 'cascade' }),
    benchmark_name: text('benchmark_name').notNull(),
    category: text('category').notNull(), // 'query' | 'index' | 'schema'
    query_hash: text('query_hash'),
    latency_ms: numeric('latency_ms').notNull(),
    p50_ms: numeric('p50_ms'),
    p95_ms: numeric('p95_ms'),
    p99_ms: numeric('p99_ms'),
    rows_returned: integer('rows_returned'),
    plan_summary: jsonb('plan_summary'),
    baseline_latency_ms: numeric('baseline_latency_ms'),
    regression_pct: numeric('regression_pct'),
    is_regression: boolean('is_regression').notNull().default(false),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    benchmark_created_idx: index('db_benchmark_results_benchmark_created_idx').on(
      table.benchmark_name,
      table.created_at,
    ),
    run_id_idx: index('db_benchmark_results_run_id_idx').on(table.run_id),
    category_idx: index('db_benchmark_results_category_idx').on(table.category),
  }),
);

/** Point-in-time storage statistics per table for trend / capacity planning. */
export const dbStorageSnapshots = pgTable(
  'db_storage_snapshots',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    captured_at: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    table_name: text('table_name').notNull(),
    total_bytes: numeric('total_bytes').notNull().default('0'),
    table_bytes: numeric('table_bytes').notNull().default('0'),
    index_bytes: numeric('index_bytes').notNull().default('0'),
    toast_bytes: numeric('toast_bytes').notNull().default('0'),
    dead_tuple_count: integer('dead_tuple_count').notNull().default(0),
    live_tuple_count: integer('live_tuple_count').notNull().default(0),
    dead_tuple_ratio: numeric('dead_tuple_ratio').notNull().default('0'),
    bloat_bytes: numeric('bloat_bytes').notNull().default('0'),
    bloat_ratio: numeric('bloat_ratio').notNull().default('0'),
    last_vacuum: timestamp('last_vacuum', { withTimezone: true }),
    last_autovacuum: timestamp('last_autovacuum', { withTimezone: true }),
    last_analyze: timestamp('last_analyze', { withTimezone: true }),
    metadata: jsonb('metadata').default('{}'),
  },
  (table) => ({
    table_captured_idx: index('db_storage_snapshots_table_captured_idx').on(
      table.table_name,
      table.captured_at,
    ),
    captured_at_idx: index('db_storage_snapshots_captured_at_idx').on(table.captured_at),
  }),
);

export type DbBenchmarkRun = typeof dbBenchmarkRuns.$inferSelect;
export type NewDbBenchmarkRun = typeof dbBenchmarkRuns.$inferInsert;
export type DbBenchmarkResult = typeof dbBenchmarkResults.$inferSelect;
export type NewDbBenchmarkResult = typeof dbBenchmarkResults.$inferInsert;
export type DbStorageSnapshot = typeof dbStorageSnapshots.$inferSelect;
export type NewDbStorageSnapshot = typeof dbStorageSnapshots.$inferInsert;
// Compliance: GDPR, PCI DSS, vulnerability management, secret versioning
// ---------------------------------------------------------------------------

/** GDPR consent records — immutable append-only log of consent decisions. */
export const consentRecords = pgTable(
  'consent_records',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    purpose: text('purpose').notNull(), // 'marketing' | 'analytics' | 'essential' | 'profiling'
    status: text('status').notNull(), // 'granted' | 'withdrawn' | 'expired'
    lawfulBasis: text('lawful_basis').notNull().default('consent'),
    policyVersion: text('policy_version').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    metadata: jsonb('metadata').default('{}'),
  },
  (table) => ({
    userId_idx: index('consent_records_user_id_idx').on(table.userId),
    purpose_idx: index('consent_records_purpose_idx').on(table.purpose),
    status_idx: index('consent_records_status_idx').on(table.status),
    user_purpose_idx: index('consent_records_user_purpose_idx').on(table.userId, table.purpose),
  }),
);

/** GDPR data subject requests (access, erasure, rectification, portability). */
export const dataSubjectRequests = pgTable(
  'data_subject_requests',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    requestType: text('request_type').notNull(), // 'access' | 'erasure' | 'rectification' | 'portability' | 'restriction'
    status: text('status').notNull().default('pending'), // 'pending' | 'in_progress' | 'completed' | 'rejected'
    subjectEmail: text('subject_email'),
    details: jsonb('details').default('{}'),
    responsePayload: jsonb('response_payload'),
    rejectionReason: text('rejection_reason'),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    handledBy: text('handled_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    userId_idx: index('data_subject_requests_user_id_idx').on(table.userId),
    type_idx: index('data_subject_requests_type_idx').on(table.requestType),
    status_idx: index('data_subject_requests_status_idx').on(table.status),
    dueAt_idx: index('data_subject_requests_due_at_idx').on(table.dueAt),
  }),
);

/** GDPR data processing agreements with third-party processors. */
export const processingAgreements = pgTable(
  'processing_agreements',
  {
    id: text('id').primaryKey(),
    processorName: text('processor_name').notNull(),
    processorContact: text('processor_contact'),
    purpose: text('purpose').notNull(),
    dataCategories: jsonb('data_categories').notNull().default([]),
    subProcessors: jsonb('sub_processors').default([]),
    transferMechanism: text('transfer_mechanism'), // 'sccs' | 'adequacy' | 'bcr'
    signedAt: timestamp('signed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    status: text('status').notNull().default('draft'), // 'draft' | 'active' | 'expired' | 'terminated'
    documentUrl: text('document_url'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    processor_idx: index('processing_agreements_processor_idx').on(table.processorName),
    status_idx: index('processing_agreements_status_idx').on(table.status),
  }),
);

/** GDPR data protection impact assessments. */
export const dpiaRecords = pgTable(
  'dpia_records',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    processingActivity: text('processing_activity').notNull(),
    riskLevel: text('risk_level').notNull().default('medium'), // 'low' | 'medium' | 'high'
    necessityAssessment: text('necessity_assessment'),
    mitigationMeasures: jsonb('mitigation_measures').default([]),
    residualRisk: text('residual_risk'),
    status: text('status').notNull().default('draft'), // 'draft' | 'approved' | 'rejected' | 'review_due'
    reviewer: text('reviewer'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    nextReviewAt: timestamp('next_review_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    status_idx: index('dpia_records_status_idx').on(table.status),
    nextReviewAt_idx: index('dpia_records_next_review_idx').on(table.nextReviewAt),
  }),
);

/** GDPR personal data breach incidents and notification tracking. */
export const breachIncidents = pgTable(
  'breach_incidents',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    severity: text('severity').notNull(), // 'low' | 'medium' | 'high' | 'critical'
    status: text('status').notNull().default('open'), // 'open' | 'contained' | 'resolved'
    affectedRecords: integer('affected_records').default(0),
    affectedDataCategories: jsonb('affected_data_categories').default([]),
    discoveredAt: timestamp('discovered_at', { withTimezone: true }).notNull().defaultNow(),
    containedAt: timestamp('contained_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    authorityNotifiedAt: timestamp('authority_notified_at', { withTimezone: true }),
    subjectsNotifiedAt: timestamp('subjects_notified_at', { withTimezone: true }),
    notificationDeadline: timestamp('notification_deadline', { withTimezone: true }),
    rootCause: text('root_cause'),
    remediationActions: jsonb('remediation_actions').default([]),
    reportedBy: text('reported_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    status_idx: index('breach_incidents_status_idx').on(table.status),
    severity_idx: index('breach_incidents_severity_idx').on(table.severity),
    discoveredAt_idx: index('breach_incidents_discovered_at_idx').on(table.discoveredAt),
  }),
);

/**
 * PCI DSS payment tokens — only opaque token references are stored.
 * Full card data (PAN, CVV, expiry) is never persisted internally.
 */
export const paymentTokens = pgTable(
  'payment_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    tokenReference: text('token_reference').notNull().unique(),
    provider: text('provider').notNull(), // 'stripe' | 'adyen' | 'internal_vault'
    cardBrand: text('card_brand'),
    last4: text('last4'),
    expiryMonth: integer('expiry_month'),
    expiryYear: integer('expiry_year'),
    fingerprint: text('fingerprint'),
    isDefault: boolean('is_default').default(false),
    status: text('status').notNull().default('active'), // 'active' | 'revoked' | 'expired'
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    userId_idx: index('payment_tokens_user_id_idx').on(table.userId),
    tokenReference_idx: uniqueIndex('payment_tokens_token_reference_idx').on(table.tokenReference),
    status_idx: index('payment_tokens_status_idx').on(table.status),
  }),
);

/** Vulnerability findings with remediation tracking and SLA deadlines. */
export const vulnerabilityFindings = pgTable(
  'vulnerability_findings',
  {
    id: text('id').primaryKey(),
    scanId: text('scan_id'),
    source: text('source').notNull(), // 'sast' | 'dast' | 'sca' | 'iac' | 'container' | 'pentest'
    severity: text('severity').notNull(), // 'critical' | 'high' | 'medium' | 'low' | 'info'
    title: text('title').notNull(),
    description: text('description'),
    affectedComponent: text('affected_component').notNull(),
    affectedVersion: text('affected_version'),
    cveId: text('cve_id'),
    cweId: text('cwe_id'),
    cvssScore: numeric('cvss_score', { precision: 4, scale: 1 }),
    remediationAdvice: text('remediation_advice'),
    status: text('status').notNull().default('open'), // 'open' | 'in_progress' | 'remediated' | 'accepted_risk' | 'false_positive'
    slaDueAt: timestamp('sla_due_at', { withTimezone: true }),
    remediatedAt: timestamp('remediated_at', { withTimezone: true }),
    remediatedBy: text('remediated_by'),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    source_idx: index('vulnerability_findings_source_idx').on(table.source),
    severity_idx: index('vulnerability_findings_severity_idx').on(table.severity),
    status_idx: index('vulnerability_findings_status_idx').on(table.status),
    slaDueAt_idx: index('vulnerability_findings_sla_due_at_idx').on(table.slaDueAt),
    cveId_idx: index('vulnerability_findings_cve_id_idx').on(table.cveId),
  }),
);

/** Versioned secret material supporting rotation and rollback. */
export const secretVersions = pgTable(
  'secret_versions',
  {
    id: text('id').primaryKey(),
    secretId: text('secret_id').notNull().references(() => encryptedSecrets.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    encryptedValue: text('encrypted_value').notNull(),
    iv: text('iv').notNull(),
    authTag: text('auth_tag').notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'previous' | 'revoked'
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
  },
  (table) => ({
    secretId_idx: index('secret_versions_secret_id_idx').on(table.secretId),
    secret_version_unique_idx: uniqueIndex('secret_versions_secret_version_unique').on(
      table.secretId,
      table.version,
    ),
    status_idx: index('secret_versions_status_idx').on(table.status),
  }),
);

export type ConsentRecord = typeof consentRecords.$inferSelect;
export type NewConsentRecord = typeof consentRecords.$inferInsert;
export type DataSubjectRequest = typeof dataSubjectRequests.$inferSelect;
export type NewDataSubjectRequest = typeof dataSubjectRequests.$inferInsert;
export type ProcessingAgreement = typeof processingAgreements.$inferSelect;
export type NewProcessingAgreement = typeof processingAgreements.$inferInsert;
export type DpiaRecord = typeof dpiaRecords.$inferSelect;
export type NewDpiaRecord = typeof dpiaRecords.$inferInsert;
export type BreachIncident = typeof breachIncidents.$inferSelect;
export type NewBreachIncident = typeof breachIncidents.$inferInsert;
export type PaymentToken = typeof paymentTokens.$inferSelect;
export type NewPaymentToken = typeof paymentTokens.$inferInsert;
export type VulnerabilityFinding = typeof vulnerabilityFindings.$inferSelect;
export type NewVulnerabilityFinding = typeof vulnerabilityFindings.$inferInsert;
export type SecretVersion = typeof secretVersions.$inferSelect;
export type NewSecretVersion = typeof secretVersions.$inferInsert;
export type SecretAuditLog = typeof secretAuditLog.$inferSelect;
export type NewSecretAuditLog = typeof secretAuditLog.$inferInsert;

// ---------------------------------------------------------------------------
// Observability: synthetic monitoring, RUM, SLO tracking, cost monitoring
// ---------------------------------------------------------------------------

export const syntheticChecks = pgTable(
  'synthetic_checks',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    /** 'api_health' | 'user_flow' | 'websocket' | 'database' | 'third_party' */
    check_type: text('check_type').notNull(),
    target: text('target').notNull(),
    /** JSONB array of geographic location codes, e.g. ["us-east", "eu-west"] */
    locations: jsonb('locations').notNull().default([]),
    interval_seconds: integer('interval_seconds').notNull().default(60),
    timeout_ms: integer('timeout_ms').notNull().default(10000),
    /** JSONB check-specific configuration (expected status, steps, assertions) */
    config: jsonb('config').notNull().default({}),
    enabled: boolean('enabled').notNull().default(true),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    name_idx: uniqueIndex('synthetic_checks_name_idx').on(table.name),
    type_idx: index('synthetic_checks_type_idx').on(table.check_type),
    enabled_idx: index('synthetic_checks_enabled_idx').on(table.enabled),
  }),
);

export const syntheticCheckResults = pgTable(
  'synthetic_check_results',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    check_id: integer('check_id')
      .notNull()
      .references(() => syntheticChecks.id, { onDelete: 'cascade' }),
    location: text('location').notNull(),
    success: boolean('success').notNull(),
    status_code: integer('status_code'),
    latency_ms: integer('latency_ms'),
    error_message: text('error_message'),
    /** JSONB per-step results for multi-step user flow simulations */
    details: jsonb('details'),
    checked_at: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    check_time_idx: index('synthetic_check_results_check_time_idx').on(table.check_id, table.checked_at),
    location_time_idx: index('synthetic_check_results_location_time_idx').on(table.location, table.checked_at),
    success_idx: index('synthetic_check_results_success_idx').on(table.success),
  }),
);

export const uptimeDaily = pgTable(
  'uptime_daily',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    check_id: integer('check_id')
      .notNull()
      .references(() => syntheticChecks.id, { onDelete: 'cascade' }),
    location: text('location').notNull(),
    day: date('day').notNull(),
    total_checks: integer('total_checks').notNull().default(0),
    successful_checks: integer('successful_checks').notNull().default(0),
    uptime_percent: numeric('uptime_percent', { precision: 7, scale: 4 }).notNull().default('0'),
    avg_latency_ms: numeric('avg_latency_ms', { precision: 12, scale: 2 }),
    p95_latency_ms: numeric('p95_latency_ms', { precision: 12, scale: 2 }),
    p99_latency_ms: numeric('p99_latency_ms', { precision: 12, scale: 2 }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    check_location_day_idx: uniqueIndex('uptime_daily_check_location_day_idx').on(
      table.check_id,
      table.location,
      table.day,
    ),
    day_idx: index('uptime_daily_day_idx').on(table.day),
  }),
);

export const rumEvents = pgTable(
  'rum_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    session_id: text('session_id').notNull(),
    user_id: text('user_id'),
    /** 'page_load' | 'api_request' | 'js_error' | 'resource' | 'web_vital' */
    event_type: text('event_type').notNull(),
    page_url: text('page_url'),
    /** 'LCP' | 'FID' | 'CLS' | 'INP' | 'TTFB' */
    metric_name: text('metric_name'),
    metric_value: numeric('metric_value', { precision: 14, scale: 4 }),
    duration_ms: integer('duration_ms'),
    status_code: integer('status_code'),
    error_message: text('error_message'),
    /** JSONB error stack / resource details */
    details: jsonb('details'),
    country: text('country'),
    region: text('region'),
    city: text('city'),
    device_type: text('device_type'),
    browser: text('browser'),
    os: text('os'),
    user_agent: text('user_agent'),
    recorded_at: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    session_idx: index('rum_events_session_idx').on(table.session_id),
    type_time_idx: index('rum_events_type_time_idx').on(table.event_type, table.recorded_at),
    metric_time_idx: index('rum_events_metric_time_idx').on(table.metric_name, table.recorded_at),
    country_idx: index('rum_events_country_idx').on(table.country),
    device_idx: index('rum_events_device_idx').on(table.device_type),
    page_url_idx: index('rum_events_page_url_idx').on(table.page_url),
  }),
);

export const sloDefinitions = pgTable(
  'slo_definitions',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    /** 'availability' | 'latency' | 'error_rate' */
    slo_type: text('slo_type').notNull(),
    service: text('service').notNull(),
    /** Target as a percentage, e.g. 99.95 for availability */
    target_percent: numeric('target_percent', { precision: 7, scale: 4 }).notNull(),
    /** Optional latency threshold in ms (for latency SLOs) */
    threshold_ms: integer('threshold_ms'),
    /** Rolling window in days used for compliance calculation */
    window_days: integer('window_days').notNull().default(30),
    /** Error budget percentage, e.g. 0.05 for a 99.95% target */
    error_budget_percent: numeric('error_budget_percent', { precision: 7, scale: 4 }).notNull(),
    enabled: boolean('enabled').notNull().default(true),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    name_idx: uniqueIndex('slo_definitions_name_idx').on(table.name),
    service_idx: index('slo_definitions_service_idx').on(table.service),
    type_idx: index('slo_definitions_type_idx').on(table.slo_type),
  }),
);

export const sloMeasurements = pgTable(
  'slo_measurements',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    slo_id: integer('slo_id')
      .notNull()
      .references(() => sloDefinitions.id, { onDelete: 'cascade' }),
    window_start: timestamp('window_start', { withTimezone: true }).notNull(),
    window_end: timestamp('window_end', { withTimezone: true }).notNull(),
    total_events: bigserial('total_events', { mode: 'number' }).notNull().default(0),
    good_events: bigserial('good_events', { mode: 'number' }).notNull().default(0),
    bad_events: bigserial('bad_events', { mode: 'number' }).notNull().default(0),
    /** Measured compliance percentage for the window */
    compliance_percent: numeric('compliance_percent', { precision: 7, scale: 4 }).notNull(),
    /** Percentage of error budget consumed in the window */
    error_budget_consumed_percent: numeric('error_budget_consumed_percent', {
      precision: 7,
      scale: 4,
    }),
    /** Burn rate relative to the target error budget */
    burn_rate: numeric('burn_rate', { precision: 10, scale: 4 }),
    met: boolean('met').notNull().default(true),
    measured_at: timestamp('measured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    slo_window_idx: uniqueIndex('slo_measurements_slo_window_idx').on(
      table.slo_id,
      table.window_start,
      table.window_end,
    ),
    slo_measured_idx: index('slo_measurements_slo_measured_idx').on(table.slo_id, table.measured_at),
  }),
);

export const errorBudgets = pgTable(
  'error_budgets',
  {
    id: serial('id').primaryKey(),
    slo_id: integer('slo_id')
      .notNull()
      .references(() => sloDefinitions.id, { onDelete: 'cascade' }),
    period_start: timestamp('period_start', { withTimezone: true }).notNull(),
    period_end: timestamp('period_end', { withTimezone: true }).notNull(),
    /** Total allowed bad events for the period */
    budget_total: numeric('budget_total', { precision: 18, scale: 4 }).notNull(),
    budget_consumed: numeric('budget_consumed', { precision: 18, scale: 4 }).notNull().default('0'),
    budget_remaining: numeric('budget_remaining', { precision: 18, scale: 4 }).notNull(),
    /** Current burn rate; >1 means burning faster than sustainable */
    burn_rate: numeric('burn_rate', { precision: 10, scale: 4 }).notNull().default('0'),
    /** 'healthy' | 'warning' | 'critical' | 'exhausted' */
    status: text('status').notNull().default('healthy'),
    alert_sent_at: timestamp('alert_sent_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    slo_period_idx: uniqueIndex('error_budgets_slo_period_idx').on(
      table.slo_id,
      table.period_start,
      table.period_end,
    ),
    status_idx: index('error_budgets_status_idx').on(table.status),
  }),
);

export const sloReports = pgTable(
  'slo_reports',
  {
    id: serial('id').primaryKey(),
    slo_id: integer('slo_id')
      .notNull()
      .references(() => sloDefinitions.id, { onDelete: 'cascade' }),
    /** Reporting period in YYYY-MM format */
    period: text('period').notNull(),
    period_start: timestamp('period_start', { withTimezone: true }).notNull(),
    period_end: timestamp('period_end', { withTimezone: true }).notNull(),
    target_percent: numeric('target_percent', { precision: 7, scale: 4 }).notNull(),
    actual_percent: numeric('actual_percent', { precision: 7, scale: 4 }).notNull(),
    compliant: boolean('compliant').notNull().default(true),
    total_events: bigserial('total_events', { mode: 'number' }).notNull().default(0),
    bad_events: bigserial('bad_events', { mode: 'number' }).notNull().default(0),
    downtime_minutes: numeric('downtime_minutes', { precision: 12, scale: 2 }),
    /** JSONB breakdown (per-day, per-region, incident list) */
    details: jsonb('details'),
    generated_at: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    slo_period_idx: uniqueIndex('slo_reports_slo_period_idx').on(table.slo_id, table.period),
    period_idx: index('slo_reports_period_idx').on(table.period),
  }),
);

export const costRecords = pgTable(
  'cost_records',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** Cloud provider, e.g. 'aws' | 'gcp' | 'azure' | 'stellar' */
    provider: text('provider').notNull(),
    /** Service name, e.g. 'ec2' | 'rds' | 's3' | 'lambda' */
    service: text('service').notNull(),
    resource_id: text('resource_id'),
    resource_type: text('resource_type'),
    /** Optional customer attribution for per-customer cost allocation */
    customer_id: text('customer_id'),
    region: text('region'),
    /** Cost amount in USD */
    amount: numeric('amount', { precision: 14, scale: 4 }).notNull(),
    currency: text('currency').notNull().default('USD'),
    /** Usage quantity and unit, e.g. 120.5 'GB' */
    usage_quantity: numeric('usage_quantity', { precision: 18, scale: 4 }),
    usage_unit: text('usage_unit'),
    /** JSONB tags/labels from the cloud provider */
    tags: jsonb('tags'),
    period_start: timestamp('period_start', { withTimezone: true }).notNull(),
    period_end: timestamp('period_end', { withTimezone: true }).notNull(),
    recorded_at: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    provider_service_idx: index('cost_records_provider_service_idx').on(table.provider, table.service),
    customer_idx: index('cost_records_customer_idx').on(table.customer_id),
    period_idx: index('cost_records_period_idx').on(table.period_start, table.period_end),
    resource_idx: index('cost_records_resource_idx').on(table.resource_id),
  }),
);

export const costAnomalies = pgTable(
  'cost_anomalies',
  {
    id: serial('id').primaryKey(),
    provider: text('provider').notNull(),
    service: text('service').notNull(),
    customer_id: text('customer_id'),
    resource_id: text('resource_id'),
    /** 'spike' | 'trend' | 'unusual_pattern' */
    anomaly_type: text('anomaly_type').notNull(),
    /** 'low' | 'medium' | 'high' | 'critical' */
    severity: text('severity').notNull().default('medium'),
    expected_amount: numeric('expected_amount', { precision: 14, scale: 4 }).notNull(),
    actual_amount: numeric('actual_amount', { precision: 14, scale: 4 }).notNull(),
    deviation_percent: numeric('deviation_percent', { precision: 10, scale: 4 }).notNull(),
    detected_at: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    period_start: timestamp('period_start', { withTimezone: true }),
    period_end: timestamp('period_end', { withTimezone: true }),
    description: text('description'),
    acknowledged: boolean('acknowledged').notNull().default(false),
    acknowledged_by: text('acknowledged_by'),
    acknowledged_at: timestamp('acknowledged_at', { withTimezone: true }),
    resolved: boolean('resolved').notNull().default(false),
    resolved_at: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => ({
    provider_service_idx: index('cost_anomalies_provider_service_idx').on(table.provider, table.service),
    severity_idx: index('cost_anomalies_severity_idx').on(table.severity),
    detected_idx: index('cost_anomalies_detected_idx').on(table.detected_at),
    resolved_idx: index('cost_anomalies_resolved_idx').on(table.resolved),
  }),
);

export const costRecommendations = pgTable(
  'cost_recommendations',
  {
    id: serial('id').primaryKey(),
    provider: text('provider').notNull(),
    service: text('service').notNull(),
    resource_id: text('resource_id'),
    /** 'rightsizing' | 'reserved_instances' | 'spot' | 'idle_resource' | 'storage_tier' | 'other' */
    recommendation_type: text('recommendation_type').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    estimated_monthly_savings: numeric('estimated_monthly_savings', { precision: 14, scale: 4 }).notNull(),
    /** 'low' | 'medium' | 'high' */
    priority: text('priority').notNull().default('medium'),
    /** 'easy' | 'moderate' | 'difficult' */
    implementation_effort: text('implementation_effort'),
    /** 'open' | 'in_progress' | 'implemented' | 'dismissed' */
    status: text('status').notNull().default('open'),
    implemented_at: timestamp('implemented_at', { withTimezone: true }),
    actual_savings: numeric('actual_savings', { precision: 14, scale: 4 }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    provider_service_idx: index('cost_recommendations_provider_service_idx').on(
      table.provider,
      table.service,
    ),
    status_idx: index('cost_recommendations_status_idx').on(table.status),
    priority_idx: index('cost_recommendations_priority_idx').on(table.priority),
  }),
);

export type SyntheticCheck = typeof syntheticChecks.$inferSelect;
export type NewSyntheticCheck = typeof syntheticChecks.$inferInsert;
export type SyntheticCheckResult = typeof syntheticCheckResults.$inferSelect;
export type NewSyntheticCheckResult = typeof syntheticCheckResults.$inferInsert;
export type UptimeDaily = typeof uptimeDaily.$inferSelect;
export type NewUptimeDaily = typeof uptimeDaily.$inferInsert;
export type RumEvent = typeof rumEvents.$inferSelect;
export type NewRumEvent = typeof rumEvents.$inferInsert;
export type SloDefinition = typeof sloDefinitions.$inferSelect;
export type NewSloDefinition = typeof sloDefinitions.$inferInsert;
export type SloMeasurement = typeof sloMeasurements.$inferSelect;
export type NewSloMeasurement = typeof sloMeasurements.$inferInsert;
export type ErrorBudget = typeof errorBudgets.$inferSelect;
export type NewErrorBudget = typeof errorBudgets.$inferInsert;
export type SloReport = typeof sloReports.$inferSelect;
export type NewSloReport = typeof sloReports.$inferInsert;
export type CostRecord = typeof costRecords.$inferSelect;
export type NewCostRecord = typeof costRecords.$inferInsert;
export type CostAnomaly = typeof costAnomalies.$inferSelect;
export type NewCostAnomaly = typeof costAnomalies.$inferInsert;
export type CostRecommendation = typeof costRecommendations.$inferSelect;
export type NewCostRecommendation = typeof costRecommendations.$inferInsert;
