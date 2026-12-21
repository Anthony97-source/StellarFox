// ============================================================
// BANKERCHANGER — API Service
// Typed wrappers around the backend REST endpoints.
// Base URL is set from NEXT_PUBLIC_API_URL env variable.
// Contributors: implement every function marked TODO.
// ============================================================

import type {
  Bet,
  Market,
  MarketStats,
  Portfolio,
  UserStreak,
  Achievement,
  UserAchievement,
  Leaderboard,
  ReferralSummary,
  ReferralPayoutResult,
  UserNotification,
  WatchlistMarket,
  RetentionConfig,
} from '../types';

import { trackApiRequest, trackError } from './rum';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export class NotFoundError extends Error {
  constructor(message = 'Not found') { super(message); this.name = 'NotFoundError'; }
}

export class NetworkError extends Error {
  constructor(message = 'Network error') { super(message); this.name = 'NetworkError'; }
}

export class TimeoutError extends Error {
  constructor(message = 'Request timeout (10s)') { super(message); this.name = 'TimeoutError'; }
}

const TIMEOUT_MS = 10000; // 10 seconds

type ApiOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Bearer token — adds Authorization header when provided */
  token?: string;
  /** Optional AbortSignal to cancel the request externally */
  signal?: AbortSignal;
};

async function apiFetch<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

  // Forward external cancellation to the internal controller.
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const method = options.method ?? 'GET';
  const init: RequestInit = { method, signal: controller.signal };

  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (Object.keys(headers).length > 0) {
    init.headers = headers;
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const elapsed = () =>
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch (e) {
    const durationMs = elapsed();
    if ((e as Error).name === 'AbortError') {
      trackApiRequest(path, method, durationMs, 0);
      trackError(e as Error, { source: 'api', path, method, kind: 'timeout' });
      throw new TimeoutError();
    }
    trackApiRequest(path, method, durationMs, 0);
    trackError(e as Error, { source: 'api', path, method, kind: 'network' });
    throw new NetworkError((e as Error).message);
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
  trackApiRequest(path, method, elapsed(), res.status);
  if (res.status === 404) throw new NotFoundError();
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new NetworkError(`Unexpected response: ${res.status} ${detail}`);
  }
  return res.json() as Promise<T>;
}

export const MARKET_CATEGORY_FILTERS = [
  'BOXING',
  'MMA',
  'KICKBOXING',
  'OTHER',
  'COMBAT_SPORTS',
] as const;

export type MarketCategoryFilter = (typeof MARKET_CATEGORY_FILTERS)[number];

export interface MarketFilters {
  status?: string;
  category?: MarketCategoryFilter;
  weight_class?: string;
  search?: string;
  fighter?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: 'date_asc' | 'date_desc' | 'pool_desc';
}

export interface PaginationParams {
  page?: number;
  limit?: number;
}

export interface MarketListResponse {
  markets: Market[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Calls GET /api/markets with optional filters and pagination.
 * Returns typed MarketListResponse.
 * Throws NetworkError if the request fails.
 */
export async function fetchMarkets(
  filters?: MarketFilters,
  pagination?: PaginationParams,
): Promise<MarketListResponse> {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.category) params.set('category', filters.category);
  if (filters?.weight_class) params.set('weight_class', filters.weight_class);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.fighter) params.set('fighter', filters.fighter);
  if (filters?.dateFrom) params.set('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.set('dateTo', filters.dateTo);
  if (filters?.sort) params.set('sort', filters.sort);
  if (pagination?.page) params.set('page', pagination.page.toString());
  if (pagination?.limit) params.set('limit', pagination.limit.toString());
  const qs = params.toString();
  return apiFetch<MarketListResponse>(`/api/markets${qs ? `?${qs}` : ''}`);
}

export interface MarketSuggestion {
  /** Fighter name */
  name: string;
  /** Market this fighter appears in */
  market_id: string;
  /** Which fighter slot: 'a' or 'b' */
  side: 'a' | 'b';
}

export interface MarketSuggestionsResponse {
  suggestions: MarketSuggestion[];
}

/**
 * Calls GET /api/markets/search/suggestions?q=<query>&limit=<limit>.
 * Returns up to `limit` fighter name suggestions matching the query.
 * Throws NetworkError if the request fails.
 */
export async function fetchMarketSuggestions(
  query: string,
  limit = 8,
): Promise<MarketSuggestionsResponse> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return apiFetch<MarketSuggestionsResponse>(
    `/api/markets/search/suggestions?${params.toString()}`,
  );
}

/**
 * Calls GET /api/markets/:market_id.
 * Returns the Market including live odds.
 * Throws NotFoundError on 404.
 */
export async function fetchMarketById(market_id: string): Promise<Market> {
  return apiFetch<Market>(`/api/markets/${market_id}`);
}

/**
 * Calls GET /api/markets/:market_id/bets.
 * Returns all bets for the market.
 */
export async function fetchBetsByMarket(market_id: string): Promise<Bet[]> {
  return apiFetch<Bet[]>(`/api/markets/${market_id}/bets`);
}

/**
 * Calls GET /api/portfolio/:address.
 * Returns the full Portfolio object.
 */
export async function fetchPortfolio(address: string): Promise<Portfolio> {
  return apiFetch<Portfolio>(`/api/portfolio/${address}`);
}

/**
 * Calls GET /api/markets/:market_id/stats.
 * Returns aggregate MarketStats.
 */
export async function fetchMarketStats(market_id: string): Promise<MarketStats> {
  return apiFetch<MarketStats>(`/api/markets/${market_id}/stats`);
}

// ---------------------------------------------------------------------------
// Engagement — User Experience & Social
// ---------------------------------------------------------------------------

/**
 * Calls GET /api/engagement/streak/:address.
 * Returns a user's prediction streak.
 */
export async function fetchUserStreak(address: string): Promise<UserStreak> {
  return apiFetch<UserStreak>(`/api/engagement/streak/${address}`);
}

/**
 * Calls POST /api/engagement/predictions.
 * Records a prediction and returns the updated streak + earned achievements.
 */
export async function recordPrediction(address: string): Promise<{
  streak: UserStreak;
  earnedAchievements: string[];
}> {
  return apiFetch<{ streak: UserStreak; earnedAchievements: string[] }>(
    '/api/engagement/predictions',
    { method: 'POST', body: { address } },
  );
}

/**
 * Calls GET /api/engagement/achievements.
 * Returns the achievement badge catalogue.
 */
export async function fetchAchievements(): Promise<Achievement[]> {
  return apiFetch<Achievement[]>('/api/engagement/achievements');
}

/**
 * Calls GET /api/engagement/achievements/:address.
 * Returns the badges a user has earned.
 */
export async function fetchUserAchievements(address: string): Promise<UserAchievement[]> {
  return apiFetch<UserAchievement[]>(`/api/engagement/achievements/${address}`);
}

/**
 * Calls GET /api/engagement/leaderboard.
 * Returns the global engagement leaderboard.
 */
export async function fetchLeaderboard(limit = 50): Promise<Leaderboard> {
  return apiFetch<Leaderboard>(`/api/engagement/leaderboard?limit=${limit}`);
}

/**
 * Calls GET /api/engagement/referrals/:address.
 * Returns a referral summary for the address.
 */
export async function fetchReferralSummary(address: string): Promise<ReferralSummary> {
  return apiFetch<ReferralSummary>(`/api/engagement/referrals/${address}`);
}

/**
 * Calls POST /api/engagement/referrals/payout.
 * Calculates expected referral payouts for an amount.
 */
export async function calculateReferralPayout(
  address: string,
  amount: number,
): Promise<ReferralPayoutResult> {
  return apiFetch<ReferralPayoutResult>('/api/engagement/referrals/payout', {
    method: 'POST',
    body: { address, amount },
  });
}

/**
 * Calls GET /api/engagement/notifications/:address.
 * Returns the user's notifications.
 */
export async function fetchNotifications(address: string, limit = 50): Promise<UserNotification[]> {
  return apiFetch<UserNotification[]>(
    `/api/engagement/notifications/${address}?limit=${limit}`,
  );
}

// ---------------------------------------------------------------------------
// Watchlist
// ---------------------------------------------------------------------------

/**
 * Calls GET /api/watchlist.
 * Returns the authenticated user's watchlisted markets.
 */
export async function fetchWatchlist(token: string): Promise<WatchlistMarket[]> {
  return apiFetch<{ success: boolean; data: WatchlistMarket[] }>('/api/watchlist', {
    method: 'GET',
    token,
  }).then((r) => r.data);
}

/**
 * Calls POST /api/watchlist/:marketId.
 * Adds a market to the user's watchlist.
 */
export async function addToWatchlist(marketId: string, token: string): Promise<void> {
  await apiFetch(`/api/watchlist/${marketId}`, { method: 'POST', token });
}

/**
 * Calls DELETE /api/watchlist/:marketId.
 * Removes a market from the user's watchlist.
 */
export async function removeFromWatchlist(marketId: string, token: string): Promise<void> {
  await apiFetch(`/api/watchlist/${marketId}`, { method: 'DELETE', token });
}

/**
 * Calls GET /api/watchlist/:marketId/status.
 * Returns whether the given market is on the user's watchlist.
 */
export async function checkWatchlistStatus(
  marketId: string,
  token: string,
): Promise<boolean> {
  const res = await apiFetch<{ success: boolean; data: { watchlisted: boolean } }>(
    `/api/watchlist/${marketId}/status`,
    { method: 'GET', token },
  );
  return res.data.watchlisted;
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

/**
 * Calls POST /api/feedback.
 * Submits user feedback. Auth is optional — anonymous submissions are accepted.
 * Auth is optional — pass a token for logged-in users.
 */
export async function submitFeedback(
  input: {
    category: string;
    rating?: number;
    message: string;
    pageUrl?: string;
  },
  token?: string,
): Promise<{ id: number }> {
  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  };
  if (token) (init.headers as Record<string, string>)['Authorization'] = `Bearer ${token}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);
  init.signal = controller.signal;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/feedback`, init);
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new TimeoutError();
    throw new NetworkError((e as Error).message);
  } finally {
    clearTimeout(timeoutId);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new NetworkError(`Unexpected response: ${res.status} ${detail}`);
  }
  const data = await res.json() as { success: boolean; data: { id: number } };
  return data.data;
  const res = await apiFetch<{ success: boolean; data: { id: number } }>(
    '/api/feedback',
    { method: 'POST', body: input, token },
  );
  return res.data;
}

// ---------------------------------------------------------------------------
// Bug Reports
// ---------------------------------------------------------------------------

/**
 * Calls POST /api/bug-reports.
 * Submits a bug report. Auth is optional — anonymous submissions are accepted.
 * Auth is optional — pass a token for logged-in users.
 */
export async function submitBugReport(
  input: {
    title: string;
    description: string;
    severity?: string;
    category?: string;
    stepsToReproduce?: string;
    expectedBehavior?: string;
    actualBehavior?: string;
    pageUrl?: string;
    browserInfo?: Record<string, unknown>;
  },
  token?: string,
): Promise<{ id: number }> {
  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  };
  if (token) (init.headers as Record<string, string>)['Authorization'] = `Bearer ${token}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);
  init.signal = controller.signal;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/bug-reports`, init);
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new TimeoutError();
    throw new NetworkError((e as Error).message);
  } finally {
    clearTimeout(timeoutId);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new NetworkError(`Unexpected response: ${res.status} ${detail}`);
  }
  const data = await res.json() as { success: boolean; data: { id: number } };
  return data.data;
  const res = await apiFetch<{ success: boolean; data: { id: number } }>(
    '/api/bug-reports',
    { method: 'POST', body: input, token },
  );
  return res.data;
}

// ---------------------------------------------------------------------------
// Market Watchlist
// ---------------------------------------------------------------------------

/**
 * Calls GET /api/watchlist.
 * Returns the authenticated user's watchlisted markets.
 */
export async function fetchWatchlist(token: string): Promise<WatchlistMarket[]> {
  const res = await apiFetch<{ success: boolean; data: WatchlistMarket[] }>(
    '/api/watchlist',
    { token },
  );
  return res.data;
}

/**
 * Calls POST /api/watchlist/:marketId.
 * Adds a market to the authenticated user's watchlist.
 */
export async function addToWatchlist(
  marketId: string,
  token: string,
): Promise<void> {
  await apiFetch(`/api/watchlist/${encodeURIComponent(marketId)}`, {
    method: 'POST',
    token,
  });
}

/**
 * Calls DELETE /api/watchlist/:marketId.
 * Removes a market from the authenticated user's watchlist.
 */
export async function removeFromWatchlist(
  marketId: string,
  token: string,
): Promise<void> {
  await apiFetch(`/api/watchlist/${encodeURIComponent(marketId)}`, {
    method: 'DELETE',
    token,
  });
}

/**
 * Calls GET /api/watchlist/:marketId/status.
 * Returns whether a specific market is in the user's watchlist.
 */
export async function checkWatchlistStatus(
  marketId: string,
  token: string,
): Promise<boolean> {
  const res = await apiFetch<{
    success: boolean;
    data: { watchlisted: boolean };
  }>(`/api/watchlist/${encodeURIComponent(marketId)}/status`, { token });
  return res.data.watchlisted;
}

// ---------------------------------------------------------------------------
// Retention Configuration (admin)
// ---------------------------------------------------------------------------

/**
 * Calls GET /api/admin/retention.
 * Returns all retention configuration entries. Admin only.
 */
export async function fetchRetentionConfigs(
  token: string,
): Promise<RetentionConfig[]> {
  const res = await apiFetch<{ success: boolean; data: RetentionConfig[] }>(
    '/api/admin/retention',
    { token },
  );
  return res.data;
}

/**
 * Calls PUT /api/admin/retention/:dataType.
 * Creates or updates a retention configuration. Admin only.
 */
export async function upsertRetentionConfig(
  dataType: string,
  updates: { retentionDays?: number; enabled?: boolean; description?: string },
  token: string,
): Promise<RetentionConfig> {
  const res = await apiFetch<{ success: boolean; data: RetentionConfig }>(
    `/api/admin/retention/${encodeURIComponent(dataType)}`,
    { method: 'PUT', body: updates, token },
  );
  return res.data;
}

// ---------------------------------------------------------------------------
// Observability — Dashboards, Anomalies, Log Insights, Trace Sampling
// ---------------------------------------------------------------------------

export type ObservabilityDashboardType =
  | 'operations'
  | 'performance'
  | 'business'
  | 'security'
  | 'slo'
  | 'cost';

export interface ObservabilityTimeRange {
  /** ISO-8601 start timestamp */
  from?: string;
  /** ISO-8601 end timestamp */
  to?: string;
  /** Relative window, e.g. '15m', '1h', '24h', '7d' */
  window?: string;
}

export interface ObservabilityMetricPoint {
  timestamp: string;
  value: number;
}

export interface ObservabilityPanel {
  id: string;
  title: string;
  type: 'line' | 'bar' | 'stat' | 'table' | 'gauge';
  unit?: string;
  series: Array<{
    name: string;
    points: ObservabilityMetricPoint[];
  }>;
}

export interface ObservabilityDashboard {
  type: ObservabilityDashboardType;
  title: string;
  generatedAt: string;
  /** Suggested refresh interval in milliseconds (target < 5000ms) */
  refreshIntervalMs: number;
  panels: ObservabilityPanel[];
}

export interface ObservabilityAnomaly {
  id: string;
  metric: string;
  detectedAt: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  /** Observed value that triggered detection */
  value: number;
  /** Learned baseline value */
  baseline: number;
  /** Confidence score in [0, 1] */
  confidence: number;
  description?: string;
}

export interface ObservabilityAnomalyListResponse {
  anomalies: ObservabilityAnomaly[];
  total: number;
}

export interface ObservabilitySuppression {
  id: string;
  pattern: string;
  reason?: string;
  createdAt: string;
  expiresAt?: string;
  active: boolean;
}

export interface ObservabilitySuppressionListResponse {
  suppressions: ObservabilitySuppression[];
  total: number;
}

export interface ObservabilityLogInsight {
  id: string;
  category: 'error_pattern' | 'performance_bottleneck' | 'security_anomaly';
  title: string;
  summary: string;
  occurrences: number;
  firstSeen: string;
  lastSeen: string;
  rootCauseSuggestion?: string;
  recommendations: string[];
}

export interface ObservabilityLogInsightsResponse {
  insights: ObservabilityLogInsight[];
  generatedAt: string;
}

export interface ObservabilityTraceSamplingStatus {
  /** Effective sampling rate in [0, 1] */
  samplingRate: number;
  headSamplingRate: number;
  tailSamplingRate: number;
  /** Estimated percentage of important traces retained */
  importantTraceRetentionPct: number;
  /** Estimated storage savings percentage */
  storageSavingsPct: number;
  updatedAt: string;
}

export interface ObservabilityRequestOptions {
  /** Admin bearer token — required for admin-only observability endpoints */
  token?: string;
  /** Optional AbortSignal to cancel the request */
  signal?: AbortSignal;
}

function buildTimeRangeQuery(range?: ObservabilityTimeRange): string {
  const params = new URLSearchParams();
  if (range?.from) params.set('from', range.from);
  if (range?.to) params.set('to', range.to);
  if (range?.window) params.set('window', range.window);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Calls GET /api/admin/observability/dashboards/:type.
 * Returns the dashboard payload for the requested dashboard type. Admin only.
 */
export async function fetchObservabilityDashboard(
  type: ObservabilityDashboardType,
  range?: ObservabilityTimeRange,
  options: ObservabilityRequestOptions = {},
): Promise<ObservabilityDashboard> {
  const res = await apiFetch<{ success: boolean; data: ObservabilityDashboard }>(
    `/api/admin/observability/dashboards/${encodeURIComponent(type)}${buildTimeRangeQuery(range)}`,
    { method: 'GET', token: options.token, signal: options.signal },
  );
  return res.data;
}

/**
 * Calls GET /api/admin/observability/anomalies.
 * Returns detected anomalies, optionally filtered by severity. Admin only.
 */
export async function fetchObservabilityAnomalies(
  params?: { severity?: ObservabilityAnomaly['severity']; window?: string; limit?: number },
  options: ObservabilityRequestOptions = {},
): Promise<ObservabilityAnomalyListResponse> {
  const search = new URLSearchParams();
  if (params?.severity) search.set('severity', params.severity);
  if (params?.window) search.set('window', params.window);
  if (params?.limit) search.set('limit', String(params.limit));
  const qs = search.toString();
  const res = await apiFetch<{ success: boolean; data: ObservabilityAnomalyListResponse }>(
    `/api/admin/observability/anomalies${qs ? `?${qs}` : ''}`,
    { method: 'GET', token: options.token, signal: options.signal },
  );
  return res.data;
}

/**
 * Calls GET /api/admin/observability/suppressions.
 * Returns alert suppression rules. Admin only.
 */
export async function fetchObservabilitySuppressions(
  options: ObservabilityRequestOptions = {},
): Promise<ObservabilitySuppressionListResponse> {
  const res = await apiFetch<{ success: boolean; data: ObservabilitySuppressionListResponse }>(
    '/api/admin/observability/suppressions',
    { method: 'GET', token: options.token, signal: options.signal },
  );
  return res.data;
}

/**
 * Calls POST /api/admin/observability/suppressions.
 * Creates an alert suppression rule for a known pattern. Admin only.
 */
export async function createObservabilitySuppression(
  input: { pattern: string; reason?: string; expiresAt?: string },
  options: ObservabilityRequestOptions = {},
): Promise<ObservabilitySuppression> {
  const res = await apiFetch<{ success: boolean; data: ObservabilitySuppression }>(
    '/api/admin/observability/suppressions',
    { method: 'POST', body: input, token: options.token, signal: options.signal },
  );
  return res.data;
}

/**
 * Calls DELETE /api/admin/observability/suppressions/:id.
 * Removes an alert suppression rule. Admin only.
 */
export async function deleteObservabilitySuppression(
  id: string,
  options: ObservabilityRequestOptions = {},
): Promise<void> {
  await apiFetch(
    `/api/admin/observability/suppressions/${encodeURIComponent(id)}`,
    { method: 'DELETE', token: options.token, signal: options.signal },
  );
}

/**
 * Calls GET /api/admin/observability/log-insights.
 * Returns generated log insights with root cause suggestions. Admin only.
 */
export async function fetchObservabilityLogInsights(
  params?: { window?: string; category?: ObservabilityLogInsight['category'] },
  options: ObservabilityRequestOptions = {},
): Promise<ObservabilityLogInsightsResponse> {
  const search = new URLSearchParams();
  if (params?.window) search.set('window', params.window);
  if (params?.category) search.set('category', params.category);
  const qs = search.toString();
  const res = await apiFetch<{ success: boolean; data: ObservabilityLogInsightsResponse }>(
    `/api/admin/observability/log-insights${qs ? `?${qs}` : ''}`,
    { method: 'GET', token: options.token, signal: options.signal },
  );
  return res.data;
}

/**
 * Calls GET /api/admin/observability/trace-sampling.
 * Returns the current adaptive trace sampling status. Admin only.
 */
export async function fetchObservabilityTraceSamplingStatus(
  options: ObservabilityRequestOptions = {},
): Promise<ObservabilityTraceSamplingStatus> {
  const res = await apiFetch<{ success: boolean; data: ObservabilityTraceSamplingStatus }>(
    '/api/admin/observability/trace-sampling',
    { method: 'GET', token: options.token, signal: options.signal },
  );
  return res.data;
}
