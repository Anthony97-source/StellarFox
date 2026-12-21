import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Real User Monitoring (RUM) hooks.
 *
 * Lightweight wrappers around the RUM collector (`vitals` module) that:
 *  - report Core Web Vitals (LCP, FID, CLS) and page load metrics
 *  - track SPA route changes
 *  - record client-side API request latency
 *
 * Design constraints:
 *  - No React state is used for metric updates, so reporting never triggers
 *    re-renders (collection overhead stays well under 2%).
 *  - All `window` / `performance` access is guarded so the hooks are safe in
 *    SSR contexts.
 */

export type MetricName =
  | 'LCP'
  | 'FID'
  | 'CLS'
  | 'TTFB'
  | 'FCP'
  | 'INP'
  | 'page_load'
  | 'route_change'
  | 'api_latency'
  | 'js_error'
  | 'resource';

export interface RumMetric {
  name: MetricName;
  value: number;
  rating?: 'good' | 'needs-improvement' | 'poor';
  /** Route or page path the metric was recorded on. */
  path?: string;
  /** Extra, low-cardinality metadata (e.g. HTTP method, status code). */
  meta?: Record<string, string | number | boolean>;
  /** Epoch milliseconds when the metric was recorded. */
  timestamp: number;
}

export interface RumCollector {
  report(metric: RumMetric): void;
  observe?(name: MetricName, callback: (metric: RumMetric) => void): () => void;
}

export interface PageLoadMetrics {
  /** Navigation timing duration (ms) from navigation start to load event. */
  loadTime: number;
  /** Time to first byte (ms). */
  ttfb: number;
  /** DOMContentLoaded duration (ms). */
  domContentLoaded: number;
  /** Number of resources loaded for the page. */
  resourceCount: number;
  /** Total transfer size of resources (bytes), when available. */
  transferSize: number;
}

export interface ApiLatencyRecord {
  /** Request URL (path only, query strings stripped to keep cardinality low). */
  url: string;
  method: string;
  /** Client-side latency in milliseconds. */
  duration: number;
  ok: boolean;
  status?: number;
}

const isBrowser = (): boolean =>
  typeof window !== 'undefined' && typeof document !== 'undefined';

const now = (): number =>
  isBrowser() && typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

const getPath = (): string => {
  if (!isBrowser()) return '';
  try {
    return window.location.pathname || '/';
  } catch {
    return '';
  }
};

const stripQuery = (url: string): string => {
  const idx = url.indexOf('?');
  return idx === -1 ? url : url.slice(0, idx);
};

const rateMetric = (name: MetricName, value: number): RumMetric['rating'] | undefined => {
  switch (name) {
    case 'LCP':
      return value <= 2500 ? 'good' : value <= 4000 ? 'needs-improvement' : 'poor';
    case 'FID':
      return value <= 100 ? 'good' : value <= 300 ? 'needs-improvement' : 'poor';
    case 'CLS':
      return value <= 0.1 ? 'good' : value <= 0.25 ? 'needs-improvement' : 'poor';
    case 'TTFB':
      return value <= 800 ? 'good' : value <= 1800 ? 'needs-improvement' : 'poor';
    case 'FCP':
      return value <= 1800 ? 'good' : value <= 3000 ? 'needs-improvement' : 'poor';
    case 'INP':
      return value <= 200 ? 'good' : value <= 500 ? 'needs-improvement' : 'poor';
    default:
      return undefined;
  }
};

/**
 * Resolve the RUM collector from the `vitals` module.
 *
 * The vitals module is loaded lazily and defensively so that a missing or
 * partially-initialised module never breaks the application. If no collector
 * is available, metrics are buffered in memory and can be flushed later.
 */
let cachedCollector: RumCollector | null | undefined;
const pendingMetrics: RumMetric[] = [];
const MAX_PENDING = 100;

const resolveCollector = (): RumCollector | null => {
  if (cachedCollector !== undefined) return cachedCollector;
  if (!isBrowser()) {
    cachedCollector = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const vitals = require('../lib/vitals') as Partial<{
      rum: RumCollector;
      collector: RumCollector;
      report: (metric: RumMetric) => void;
      default: RumCollector;
    }>;
    if (vitals && typeof vitals.report === 'function') {
      cachedCollector = {
        report: vitals.report,
        observe: vitals.rum?.observe ?? vitals.collector?.observe,
      };
    } else if (vitals?.rum && typeof vitals.rum.report === 'function') {
      cachedCollector = vitals.rum;
    } else if (vitals?.collector && typeof vitals.collector.report === 'function') {
      cachedCollector = vitals.collector;
    } else if (vitals?.default && typeof vitals.default.report === 'function') {
      cachedCollector = vitals.default;
    } else {
      cachedCollector = null;
    }
  } catch {
    cachedCollector = null;
  }
  return cachedCollector;
};

const reportMetric = (metric: RumMetric): void => {
  if (!isBrowser()) return;
  const collector = resolveCollector();
  if (collector) {
    try {
      collector.report(metric);
      if (pendingMetrics.length > 0) {
        const buffered = pendingMetrics.splice(0, pendingMetrics.length);
        for (const m of buffered) {
          try {
            collector.report(m);
          } catch {
            /* ignore */
          }
        }
      }
      return;
    } catch {
      /* fall through to buffering */
    }
  }
  if (pendingMetrics.length < MAX_PENDING) {
    pendingMetrics.push(metric);
  }
};

const makeMetric = (
  name: MetricName,
  value: number,
  meta?: Record<string, string | number | boolean>,
): RumMetric => ({
  name,
  value,
  rating: rateMetric(name, value),
  path: getPath(),
  meta,
  timestamp: Date.now(),
});

/** Collect page load metrics from the Navigation Timing API. */
export const collectPageLoadMetrics = (): PageLoadMetrics | null => {
  if (!isBrowser() || typeof performance === 'undefined') return null;
  try {
    const entries =
      typeof performance.getEntriesByType === 'function'
        ? (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[])
        : [];
    const nav = entries && entries.length > 0 ? entries[0] : null;

    let loadTime = 0;
    let ttfb = 0;
    let domContentLoaded = 0;

    if (nav) {
      loadTime = nav.loadEventEnd > 0 ? nav.loadEventEnd - nav.startTime : 0;
      ttfb = nav.responseStart > 0 ? nav.responseStart - nav.startTime : 0;
      domContentLoaded =
        nav.domContentLoadedEventEnd > 0
          ? nav.domContentLoadedEventEnd - nav.startTime
          : 0;
    } else if (typeof performance.timing !== 'undefined') {
      const t = performance.timing;
      loadTime = t.loadEventEnd > 0 ? t.loadEventEnd - t.navigationStart : 0;
      ttfb = t.responseStart > 0 ? t.responseStart - t.navigationStart : 0;
      domContentLoaded =
        t.domContentLoadedEventEnd > 0
          ? t.domContentLoadedEventEnd - t.navigationStart
          : 0;
    }

    let resourceCount = 0;
    let transferSize = 0;
    if (typeof performance.getEntriesByType === 'function') {
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      resourceCount = resources.length;
      for (const r of resources) {
        transferSize += r.transferSize || 0;
      }
    }

    return { loadTime, ttfb, domContentLoaded, resourceCount, transferSize };
  } catch {
    return null;
  }
};

/**
 * Report Core Web Vitals (LCP, FID, CLS) and page load metrics.
 *
 * Metrics are reported through the RUM collector and stored in refs so that
 * updates never cause re-renders.
 */
export function useRumPerformanceMetrics(options?: {
  /** Disable reporting (e.g. for tests or privacy opt-out). */
  enabled?: boolean;
  /** Report page load metrics on mount. Defaults to true. */
  reportPageLoad?: boolean;
}): {
  /** Latest Core Web Vitals values observed in this component's lifetime. */
  getVitals: () => Partial<Record<'LCP' | 'FID' | 'CLS', number>>;
  /** Latest page load metrics snapshot. */
  getPageLoad: () => PageLoadMetrics | null;
  /** Manually report a custom metric. */
  report: (name: MetricName, value: number, meta?: Record<string, string | number | boolean>) => void;
} {
  const enabled = options?.enabled !== false;
  const reportPageLoad = options?.reportPageLoad !== false;

  const vitalsRef = useRef<Partial<Record<'LCP' | 'FID' | 'CLS', number>>>({});
  const pageLoadRef = useRef<PageLoadMetrics | null>(null);
  const cleanupsRef = useRef<Array<() => void>>([]);

  useEffect(() => {
    if (!enabled || !isBrowser()) return;

    const collector = resolveCollector();
    const cleanups: Array<() => void> = [];

    const handleVital = (name: 'LCP' | 'FID' | 'CLS', value: number) => {
      vitalsRef.current[name] = value;
      reportMetric(makeMetric(name, value));
    };

    // Prefer the collector's observer API when available.
    if (collector && typeof collector.observe === 'function') {
      (['LCP', 'FID', 'CLS'] as const).forEach((name) => {
        try {
          const stop = collector.observe!(name, (metric) => {
            vitalsRef.current[name] = metric.value;
          });
          if (typeof stop === 'function') cleanups.push(stop);
        } catch {
          /* ignore */
        }
      });
    }

    // Fallback: native PerformanceObserver for Core Web Vitals.
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        const lcpObserver = new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const last = entries[entries.length - 1] as PerformanceEntry | undefined;
          if (last) handleVital('LCP', last.startTime);
        });
        lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
        cleanups.push(() => lcpObserver.disconnect());
      } catch {
        /* unsupported */
      }

      try {
        const fidObserver = new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const first = entries[0] as PerformanceEventTiming | undefined;
          if (first && typeof first.processingStart === 'number') {
            handleVital('FID', first.processingStart - first.startTime);
          }
        });
        fidObserver.observe({ type: 'first-input', buffered: true });
        cleanups.push(() => fidObserver.disconnect());
      } catch {
        /* unsupported */
      }

      try {
        let clsValue = 0;
        const clsObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as Array<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>) {
            if (!entry.hadRecentInput && typeof entry.value === 'number') {
              clsValue += entry.value;
            }
          }
          handleVital('CLS', clsValue);
        });
        clsObserver.observe({ type: 'layout-shift', buffered: true });
        cleanups.push(() => clsObserver.disconnect());
      } catch {
        /* unsupported */
      }
    }

    if (reportPageLoad) {
      const reportLoad = () => {
        const metrics = collectPageLoadMetrics();
        if (!metrics) return;
        pageLoadRef.current = metrics;
        reportMetric(makeMetric('page_load', metrics.loadTime, {
          ttfb: Math.round(metrics.ttfb),
          domContentLoaded: Math.round(metrics.domContentLoaded),
          resourceCount: metrics.resourceCount,
          transferSize: metrics.transferSize,
        }));
        if (metrics.ttfb > 0) {
          reportMetric(makeMetric('TTFB', metrics.ttfb));
        }
      };

      if (document.readyState === 'complete') {
        reportLoad();
      } else {
        const onLoad = () => reportLoad();
        window.addEventListener('load', onLoad, { once: true });
        cleanups.push(() => window.removeEventListener('load', onLoad));
      }
    }

    cleanupsRef.current = cleanups;

    return () => {
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch {
          /* ignore */
        }
      }
      cleanupsRef.current = [];
    };
  }, [enabled, reportPageLoad]);

  const getVitals = useCallback(
    () => ({ ...vitalsRef.current }),
    [],
  );

  const getPageLoad = useCallback(
    () => pageLoadRef.current,
    [],
  );

  const report = useCallback(
    (name: MetricName, value: number, meta?: Record<string, string | number | boolean>) => {
      if (!enabled) return;
      reportMetric(makeMetric(name, value, meta));
    },
    [enabled],
  );

  return { getVitals, getPageLoad, report };
}

/**
 * Track SPA route changes and report them to the RUM collector.
 *
 * Uses the History API (pushState / replaceState) plus popstate so it works
 * with any router without requiring router-specific integration.
 */
export function useRouteChangeTracking(options?: {
  enabled?: boolean;
  /** Optional callback invoked on each route change. */
  onRouteChange?: (path: string) => void;
}): void {
  const enabled = options?.enabled !== false;
  const onRouteChangeRef = useRef(options?.onRouteChange);
  onRouteChangeRef.current = options?.onRouteChange;

  useEffect(() => {
    if (!enabled || !isBrowser()) return;

    let lastPath = getPath();
    let routeStart = now();

    const record = (path: string) => {
      if (path === lastPath) return;
      const duration = now() - routeStart;
      lastPath = path;
      routeStart = now();
      reportMetric(makeMetric('route_change', duration, { to: path }));
      try {
        onRouteChangeRef.current?.(path);
      } catch {
        /* ignore */
      }
    };

    const originalPushState = window.history.pushState;
    const originalReplaceState = window.history.replaceState;

    const wrappedPushState: typeof window.history.pushState = function (
      this: History,
      ...args
    ) {
      const result = originalPushState.apply(this, args);
      record(getPath());
      return result;
    };

    const wrappedReplaceState: typeof window.history.replaceState = function (
      this: History,
      ...args
    ) {
      const result = originalReplaceState.apply(this, args);
      record(getPath());
      return result;
    };

    try {
      window.history.pushState = wrappedPushState;
      window.history.replaceState = wrappedReplaceState;
    } catch {
      /* ignore */
    }

    const onPopState = () => record(getPath());
    window.addEventListener('popstate', onPopState);

    return () => {
      try {
        window.history.pushState = originalPushState;
        window.history.replaceState = originalReplaceState;
      } catch {
        /* ignore */
      }
      window.removeEventListener('popstate', onPopState);
    };
  }, [enabled]);
}

/**
 * Wrap API calls to record client-side latency.
 *
 * Returns a `track` function that measures the duration of an async operation
 * and reports it as an `api_latency` metric. Also exposes `trackFetch`, a thin
 * wrapper around `fetch` that records latency and status code.
 */
export function useApiLatencyTracker(options?: {
  enabled?: boolean;
  /** Optional callback invoked with each latency record. */
  onRecord?: (record: ApiLatencyRecord) => void;
}): {
  track: <T>(
    url: string,
    method: string,
    fn: () => Promise<T>,
  ) => Promise<T>;
  trackFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  getRecords: () => ApiLatencyRecord[];
} {
  const enabled = options?.enabled !== false;
  const onRecordRef = useRef(options?.onRecord);
  onRecordRef.current = options?.onRecord;
  const recordsRef = useRef<ApiLatencyRecord[]>([]);

  const emit = useCallback(
    (record: ApiLatencyRecord) => {
      recordsRef.current.push(record);
      if (recordsRef.current.length > 200) {
        recordsRef.current.splice(0, recordsRef.current.length - 200);
      }
      reportMetric(
        makeMetric('api_latency', record.duration, {
          url: record.url,
          method: record.method,
          ok: record.ok,
          ...(record.status !== undefined ? { status: record.status } : {}),
        }),
      );
      try {
        onRecordRef.current?.(record);
      } catch {
        /* ignore */
      }
    },
    [],
  );

  const track = useCallback(
    async <T,>(url: string, method: string, fn: () => Promise<T>): Promise<T> => {
      if (!enabled) return fn();
      const start = now();
      try {
        const result = await fn();
        const duration = now() - start;
        emit({
          url: stripQuery(url),
          method: method.toUpperCase(),
          duration,
          ok: true,
        });
        return result;
      } catch (error) {
        const duration = now() - start;
        const status =
          error && typeof error === 'object' && 'status' in error
            ? Number((error as { status?: unknown }).status)
            : undefined;
        emit({
          url: stripQuery(url),
          method: method.toUpperCase(),
          duration,
          ok: false,
          ...(Number.isFinite(status) ? { status } : {}),
        });
        throw error;
      }
    },
    [enabled, emit],
  );

  const trackFetch = useCallback(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const method = (init?.method || (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET') || 'GET').toUpperCase();

      if (!enabled) {
        return fetch(input, init);
      }

      const start = now();
      try {
        const response = await fetch(input, init);
        const duration = now() - start;
        emit({
          url: stripQuery(url),
          method,
          duration,
          ok: response.ok,
          status: response.status,
        });
        return response;
      } catch (error) {
        const duration = now() - start;
        emit({
          url: stripQuery(url),
          method,
          duration,
          ok: false,
        });
        throw error;
      }
    },
    [enabled, emit],
  );

  const getRecords = useCallback(() => recordsRef.current.slice(), []);

  return { track, trackFetch, getRecords };
}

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