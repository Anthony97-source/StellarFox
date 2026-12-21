import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface PerformanceMetrics {
  timestamp: number;
  latency: {
    p50: number;
    p95: number;
    p99: number;
    avg: number;
    unit: string;
  };
  throughput: {
    requestsPerSecond: number;
    totalRequests: number;
    successRate: number;
    errorRate: number;
  };
  resources: {
    cpuUsage: number;
    memoryUsage: number;
    diskUsage: number;
    networkIn: number;
    networkOut: number;
  };
  systemHealth: {
    status: 'healthy' | 'degraded' | 'critical';
    uptime: number;
    activeConnections: number;
    queueDepth: number;
  };
  business: {
    activeUsers: number;
    transactionsPerMinute: number;
    revenuePerHour: number;
    conversionRate: number;
  };
  security: {
    blockedRequests: number;
    authFailures: number;
    suspiciousActivities: number;
    threatLevel: 'low' | 'medium' | 'high';
  };
  slo: {
    availability: number;
    errorBudgetRemaining: number;
    sloTarget: number;
    slaCompliance: number;
  };
  cost: {
    hourlyCost: number;
    dailyCost: number;
    monthlyProjection: number;
    budgetUtilization: number;
  };
}

export interface UsePerformanceMetricsOptions {
  /** Polling interval in milliseconds. Must stay under 5 seconds for real-time updates. */
  refreshInterval?: number;
  /** Endpoint to fetch metrics from. */
  endpoint?: string;
  /** Whether polling is enabled. */
  enabled?: boolean;
  /** Optional fetcher override (useful for tests or custom transports). */
  fetcher?: (endpoint: string, signal: AbortSignal) => Promise<PerformanceMetrics>;
  /** Optional WebSocket/SSE URL for streaming updates. */
  streamUrl?: string;
}

export interface UsePerformanceMetricsResult {
  metrics: PerformanceMetrics | null;
  loading: boolean;
  error: Error | null;
  isRealTime: boolean;
  lastUpdated: number | null;
  refresh: () => Promise<void>;
}

const MAX_REFRESH_INTERVAL = 5000;
const DEFAULT_REFRESH_INTERVAL = 3000;
const DEFAULT_ENDPOINT = '/api/observability/performance';

async function defaultFetcher(
  endpoint: string,
  signal: AbortSignal,
): Promise<PerformanceMetrics> {
  const response = await fetch(endpoint, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch performance metrics: ${response.status}`);
  }

  return (await response.json()) as PerformanceMetrics;
}

export function usePerformanceMetrics(
  options: UsePerformanceMetricsOptions = {},
): UsePerformanceMetricsResult {
  const {
    refreshInterval = DEFAULT_REFRESH_INTERVAL,
    endpoint = DEFAULT_ENDPOINT,
    enabled = true,
    fetcher = defaultFetcher,
    streamUrl,
  } = options;

  const interval = Math.min(Math.max(refreshInterval, 250), MAX_REFRESH_INTERVAL);

  const [metrics, setMetrics] = useState<PerformanceMetrics | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<Error | null>(null);
  const [isRealTime, setIsRealTime] = useState<boolean>(false);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamRef = useRef<EventSource | null>(null);

  const applyMetrics = useCallback((next: PerformanceMetrics) => {
    if (!mountedRef.current) return;
    setMetrics(next);
    setError(null);
    setLastUpdated(Date.now());
    setLoading(false);
  }, []);

  const fetchOnce = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const data = await fetcher(endpoint, controller.signal);
      applyMetrics(data);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err : new Error(String(err)));
      setLoading(false);
    } finally {
      inFlightRef.current = false;
    }
  }, [applyMetrics, endpoint, fetcher]);

  const refresh = useCallback(async () => {
    await fetchOnce();
  }, [fetchOnce]);

  // Streaming (SSE) support for sub-second real-time updates when available.
  useEffect(() => {
    if (!enabled || !streamUrl) {
      setIsRealTime(false);
      return;
    }

    if (typeof EventSource === 'undefined') {
      setIsRealTime(false);
      return;
    }

    let source: EventSource;
    try {
      source = new EventSource(streamUrl);
    } catch {
      setIsRealTime(false);
      return;
    }

    streamRef.current = source;

    const handleMessage = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as PerformanceMetrics;
        applyMetrics(parsed);
        setIsRealTime(true);
      } catch {
        // Ignore malformed stream payloads; polling remains the fallback.
      }
    };

    source.addEventListener('message', handleMessage as EventListener);
    source.addEventListener('metrics', handleMessage as EventListener);
    source.onopen = () => {
      if (mountedRef.current) setIsRealTime(true);
    };
    source.onerror = () => {
      if (mountedRef.current) setIsRealTime(false);
    };

    return () => {
      source.removeEventListener('message', handleMessage as EventListener);
      source.removeEventListener('metrics', handleMessage as EventListener);
      source.close();
      streamRef.current = null;
      if (mountedRef.current) setIsRealTime(false);
    };
  }, [applyMetrics, enabled, streamUrl]);

  // Polling loop with a refresh interval guaranteed under 5 seconds.
  useEffect(() => {
    mountedRef.current = true;

    if (!enabled) {
      setLoading(false);
      return () => {
        mountedRef.current = false;
      };
    }

    let cancelled = false;

    const schedule = () => {
      if (cancelled) return;
      timerRef.current = setTimeout(async () => {
        if (cancelled) return;
        await fetchOnce();
        schedule();
      }, interval);
    };

    setLoading(true);
    void fetchOnce().then(() => {
      if (!cancelled) schedule();
    });

    return () => {
      cancelled = true;
      mountedRef.current = false;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [enabled, fetchOnce, interval]);

  return useMemo(
    () => ({
      metrics,
      loading,
      error,
      isRealTime,
      lastUpdated,
      refresh,
    }),
    [metrics, loading, error, isRealTime, lastUpdated, refresh],
  );
}

export default usePerformanceMetrics;