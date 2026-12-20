/**
 * Lightweight Real User Monitoring (RUM) collector.
 *
 * Captures page load timing, Core Web Vitals (LCP, FID/INP, CLS), resource
 * loading stats, client-side API request latency and JavaScript errors, then
 * batches and ships them to POST /api/analytics/rum/events.
 *
 * Design goals:
 *  - < 2% collection overhead: passive observers, no synchronous work on the
 *    hot path, capped batch size, sampled collection.
 *  - 95% of page loads tracked by default (RUM_SAMPLE_RATE = 0.95).
 *  - Geographic and device segmentation via Intl/timezone + UA sniffing.
 */

export type RumEventType =
  | 'page_load'
  | 'web_vital'
  | 'api_request'
  | 'js_error'
  | 'resource'
  | 'long_task';

export interface RumEvent {
  type: RumEventType;
  name: string;
  value?: number;
  rating?: 'good' | 'needs-improvement' | 'poor';
  ts: number;
  url: string;
  sessionId: string;
  attrs?: Record<string, string | number | boolean | undefined>;
}

export interface RumContext {
  sessionId: string;
  country?: string;
  region?: string;
  timezone?: string;
  deviceType: 'mobile' | 'tablet' | 'desktop' | 'unknown';
  browser: string;
  os: string;
  viewport: string;
  connection?: string;
}

export interface RumConfig {
  /** Endpoint that receives batched events. */
  endpoint?: string;
  /** Fraction of page loads that are tracked (0..1). */
  sampleRate?: number;
  /** Max events held in memory before a flush is forced. */
  batchSize?: number;
  /** Interval (ms) between scheduled flushes. */
  flushIntervalMs?: number;
  /** Disable collection entirely (e.g. in tests). */
  disabled?: boolean;
}

const DEFAULT_ENDPOINT = '/api/analytics/rum/events';
const DEFAULT_SAMPLE_RATE = 0.95;
const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_FLUSH_INTERVAL_MS = 10_000;

/** Hard cap so a runaway page can never grow the buffer unbounded. */
const MAX_BUFFER_SIZE = 200;

/** Thresholds used to rate Core Web Vitals (web-vitals conventions). */
const VITAL_THRESHOLDS: Record<string, [number, number]> = {
  LCP: [2500, 4000],
  FID: [100, 300],
  INP: [200, 500],
  CLS: [0.1, 0.25],
  TTFB: [800, 1800],
  FCP: [1800, 3000],
};

interface RumState {
  initialized: boolean;
  enabled: boolean;
  config: Required<RumConfig>;
  context: RumContext | null;
  buffer: RumEvent[];
  flushTimer: ReturnType<typeof setInterval> | null;
  observers: PerformanceObserver[];
  listeners: Array<() => void>;
  lcpValue: number | null;
  fidValue: number | null;
  inpValue: number | null;
  clsValue: number;
  clsEntries: number;
  pageLoadReported: boolean;
  originalFetch: typeof fetch | null;
  originalXhrOpen: XMLHttpRequest['open'] | null;
  originalXhrSend: XMLHttpRequest['send'] | null;
}

const state: RumState = {
  initialized: false,
  enabled: false,
  config: {
    endpoint: DEFAULT_ENDPOINT,
    sampleRate: DEFAULT_SAMPLE_RATE,
    batchSize: DEFAULT_BATCH_SIZE,
    flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
    disabled: false,
  },
  context: null,
  buffer: [],
  flushTimer: null,
  observers: [],
  listeners: [],
  lcpValue: null,
  fidValue: null,
  inpValue: null,
  clsValue: 0,
  clsEntries: 0,
  pageLoadReported: false,
  originalFetch: null,
  originalXhrOpen: null,
  originalXhrSend: null,
};

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function now(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function randomId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* ignore */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function rateVital(name: string, value: number): RumEvent['rating'] {
  const thresholds = VITAL_THRESHOLDS[name];
  if (!thresholds) return undefined;
  const [good, poor] = thresholds;
  if (value <= good) return 'good';
  if (value <= poor) return 'needs-improvement';
  return 'poor';
}

function detectDeviceType(ua: string): RumContext['deviceType'] {
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) return 'tablet';
  if (/mobi|iphone|ipod|android.*mobile|windows phone|blackberry/i.test(ua)) return 'mobile';
  if (/windows|macintosh|linux|cros/i.test(ua)) return 'desktop';
  return 'unknown';
}

function detectBrowser(ua: string): string {
  if (/edg\//i.test(ua)) return 'Edge';
  if (/opr\/|opera/i.test(ua)) return 'Opera';
  if (/chrome\/|crios/i.test(ua)) return 'Chrome';
  if (/firefox\/|fxios/i.test(ua)) return 'Firefox';
  if (/safari\//i.test(ua)) return 'Safari';
  if (/msie|trident/i.test(ua)) return 'IE';
  return 'unknown';
}

function detectOs(ua: string): string {
  if (/windows nt/i.test(ua)) return 'Windows';
  if (/android/i.test(ua)) return 'Android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'iOS';
  if (/mac os x|macintosh/i.test(ua)) return 'macOS';
  if (/cros/i.test(ua)) return 'ChromeOS';
  if (/linux/i.test(ua)) return 'Linux';
  return 'unknown';
}

function detectConnection(): string | undefined {
  const nav = navigator as Navigator & {
    connection?: { effectiveType?: string };
  };
  return nav.connection?.effectiveType;
}

function buildContext(): RumContext {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  let timezone: string | undefined;
  let region: string | undefined;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Region hint from the timezone, e.g. "Europe/Berlin" -> "Europe".
    if (timezone && timezone.includes('/')) {
      region = timezone.split('/')[0];
    }
  } catch {
    /* ignore */
  }

  let country: string | undefined;
  try {
    const locale = typeof navigator !== 'undefined' ? navigator.language : undefined;
    if (locale && locale.includes('-')) {
      country = locale.split('-')[1]?.toUpperCase();
    }
  } catch {
    /* ignore */
  }

  const viewport =
    typeof window !== 'undefined'
      ? `${window.innerWidth}x${window.innerHeight}`
      : 'unknown';

  return {
    sessionId: randomId(),
    country,
    region,
    timezone,
    deviceType: detectDeviceType(ua),
    browser: detectBrowser(ua),
    os: detectOs(ua),
    viewport,
    connection: detectConnection(),
  };
}

/* -------------------------------------------------------------------------- */
/* Buffering & flushing                                                       */
/* -------------------------------------------------------------------------- */

function enqueue(event: Omit<RumEvent, 'ts' | 'url' | 'sessionId'>): void {
  if (!state.enabled || !state.context) return;

  if (state.buffer.length >= MAX_BUFFER_SIZE) {
    // Drop oldest events rather than growing without bound.
    state.buffer.splice(0, state.buffer.length - MAX_BUFFER_SIZE + 1);
  }

  state.buffer.push({
    ...event,
    ts: Date.now(),
    url: typeof location !== 'undefined' ? location.href : '',
    sessionId: state.context.sessionId,
  });

  if (state.buffer.length >= state.config.batchSize) {
    flushRum();
  }
}

function sendPayload(payload: string): void {
  const endpoint = state.config.endpoint;

  try {
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.sendBeacon === 'function' &&
      typeof Blob !== 'undefined'
    ) {
      const blob = new Blob([payload], { type: 'application/json' });
      if (navigator.sendBeacon(endpoint, blob)) return;
    }
  } catch {
    /* fall through to fetch */
  }

  try {
    const fetchFn = state.originalFetch ?? fetch;
    if (typeof fetchFn === 'function') {
      void fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => {
        /* swallow network errors: RUM must never break the app */
      });
    }
  } catch {
    /* ignore */
  }
}

/**
 * Flush buffered events to the collector endpoint.
 * Safe to call at any time; no-ops when the buffer is empty.
 */
export function flushRum(): void {
  if (!state.enabled || state.buffer.length === 0) return;

  const events = state.buffer;
  state.buffer = [];

  const payload = JSON.stringify({
    context: state.context,
    events,
  });

  sendPayload(payload);
}

/* -------------------------------------------------------------------------- */
/* Web Vitals                                                                 */
/* -------------------------------------------------------------------------- */

function observeLcp(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1] as PerformanceEntry & {
        startTime: number;
      };
      if (last) {
        state.lcpValue = last.startTime;
      }
    });
    observer.observe({ type: 'largest-contentful-paint', buffered: true });
    state.observers.push(observer);
  } catch {
    /* unsupported */
  }
}

function observeFid(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const firstInput = entry as PerformanceEntry & {
          processingStart?: number;
          startTime: number;
        };
        if (typeof firstInput.processingStart === 'number') {
          const fid = firstInput.processingStart - firstInput.startTime;
          if (state.fidValue === null || fid > state.fidValue) {
            state.fidValue = fid;
          }
        }
      }
    });
    observer.observe({ type: 'first-input', buffered: true });
    state.observers.push(observer);
  } catch {
    /* unsupported */
  }
}

function observeInp(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const interaction = entry as PerformanceEntry & {
          duration: number;
          interactionId?: number;
        };
        if (interaction.interactionId && interaction.duration > 0) {
          if (state.inpValue === null || interaction.duration > state.inpValue) {
            state.inpValue = interaction.duration;
          }
        }
      }
    });
    observer.observe({ type: 'event', buffered: true, durationThreshold: 40 } as PerformanceObserverInit);
    state.observers.push(observer);
  } catch {
    /* unsupported */
  }
}

function observeCls(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const layoutShift = entry as PerformanceEntry & {
          value?: number;
          hadRecentInput?: boolean;
        };
        if (!layoutShift.hadRecentInput && typeof layoutShift.value === 'number') {
          state.clsValue += layoutShift.value;
          state.clsEntries += 1;
        }
      }
    });
    observer.observe({ type: 'layout-shift', buffered: true });
    state.observers.push(observer);
  } catch {
    /* unsupported */
  }
}

function reportVitals(): void {
  if (state.lcpValue !== null) {
    enqueue({
      type: 'web_vital',
      name: 'LCP',
      value: Math.round(state.lcpValue),
      rating: rateVital('LCP', state.lcpValue),
    });
  }
  if (state.fidValue !== null) {
    enqueue({
      type: 'web_vital',
      name: 'FID',
      value: Math.round(state.fidValue),
      rating: rateVital('FID', state.fidValue),
    });
  } else if (state.inpValue !== null) {
    enqueue({
      type: 'web_vital',
      name: 'INP',
      value: Math.round(state.inpValue),
      rating: rateVital('INP', state.inpValue),
    });
  }
  if (state.clsEntries > 0) {
    enqueue({
      type: 'web_vital',
      name: 'CLS',
      value: Math.round(state.clsValue * 1000) / 1000,
      rating: rateVital('CLS', state.clsValue),
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Navigation / resource / long task observers                                */
/* -------------------------------------------------------------------------- */

function observeNavigation(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const nav = entry as PerformanceNavigationTiming;
        if (state.pageLoadReported) continue;
        state.pageLoadReported = true;

        const ttfb = nav.responseStart - nav.requestStart;
        const domContentLoaded = nav.domContentLoadedEventEnd - nav.startTime;
        const loadEvent = nav.loadEventEnd - nav.startTime;

        enqueue({
          type: 'page_load',
          name: 'navigation',
          value: Math.round(loadEvent),
          attrs: {
            ttfb: Math.round(ttfb),
            domContentLoaded: Math.round(domContentLoaded),
            loadEvent: Math.round(loadEvent),
            transferSize: nav.transferSize,
            type: nav.type,
          },
        });

        if (ttfb > 0) {
          enqueue({
            type: 'web_vital',
            name: 'TTFB',
            value: Math.round(ttfb),
            rating: rateVital('TTFB', ttfb),
          });
        }
      }
    });
    observer.observe({ type: 'navigation', buffered: true });
    state.observers.push(observer);
  } catch {
    /* unsupported */
  }
}

function observeResources(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const res = entry as PerformanceResourceTiming;
        enqueue({
          type: 'resource',
          name: res.name,
          value: Math.round(res.duration),
          attrs: {
            initiatorType: res.initiatorType,
            transferSize: res.transferSize,
            encodedBodySize: res.encodedBodySize,
          },
        });
      }
    });
    observer.observe({ type: 'resource', buffered: true });
    state.observers.push(observer);
  } catch {
    /* unsupported */
  }
}

function observeLongTasks(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const task = entry as PerformanceEntry;
        enqueue({
          type: 'long_task',
          name: 'longtask',
          value: Math.round(task.duration),
        });
      }
    });
    observer.observe({ type: 'longtask', buffered: true });
    state.observers.push(observer);
  } catch {
    /* unsupported */
  }
}

/* -------------------------------------------------------------------------- */
/* Error capture                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Manually record a JavaScript error.
 */
export function trackError(
  error: Error | string,
  attrs?: Record<string, string | number | boolean | undefined>,
): void {
  if (!state.enabled) return;
  const message = typeof error === 'string' ? error : error.message;
  const stack = typeof error === 'string' ? undefined : error.stack;
  enqueue({
    type: 'js_error',
    name: message || 'unknown',
    attrs: {
      ...attrs,
      stack: stack ? stack.slice(0, 1000) : undefined,
    },
  });
}

function installErrorHandlers(): void {
  if (typeof window === 'undefined') return;

  const onError = (event: ErrorEvent) => {
    trackError(event.error instanceof Error ? event.error : event.message || 'error', {
      source: event.filename,
      line: event.lineno,
      col: event.colno,
    });
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    trackError(
      reason instanceof Error ? reason : String(reason ?? 'unhandledrejection'),
      { kind: 'unhandledrejection' },
    );
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  state.listeners.push(() => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  });
}

/* -------------------------------------------------------------------------- */
/* API request latency                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Record the latency of a client-side API request.
 */
export function trackApiRequest(
  url: string,
  durationMs: number,
  status?: number,
  method?: string,
): void {
  if (!state.enabled) return;
  enqueue({
    type: 'api_request',
    name: url,
    value: Math.round(durationMs),
    attrs: {
      status,
      method,
    },
  });
}

function installFetchWrapper(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;

  const originalFetch = window.fetch.bind(window);
  state.originalFetch = originalFetch;

  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const start = now();
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');

    const promise = originalFetch(input, init);

    promise
      .then((response) => {
        trackApiRequest(url, now() - start, response.status, method);
        return response;
      })
      .catch((err) => {
        trackApiRequest(url, now() - start, 0, method);
        throw err;
      });

    return promise;
  }) as typeof fetch;

  state.listeners.push(() => {
    window.fetch = originalFetch;
  });
}

function installXhrWrapper(): void {
  if (typeof XMLHttpRequest === 'undefined') return;

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  state.originalXhrOpen = originalOpen;
  state.originalXhrSend = originalSend;

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest & { __rumUrl?: string; __rumMethod?: string },
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    this.__rumUrl = typeof url === 'string' ? url : url.toString();
    this.__rumMethod = method;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (originalOpen as any).call(this, method, url, ...rest);
  } as XMLHttpRequest['open'];

  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest & { __rumUrl?: string; __rumMethod?: string },
    ...args: unknown[]
  ) {
    const start = now();
    const url = this.__rumUrl ?? '';
    const method = this.__rumMethod ?? 'GET';

    this.addEventListener('loadend', () => {
      trackApiRequest(url, now() - start, this.status, method);
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (originalSend as any).apply(this, args);
  } as XMLHttpRequest['send'];

  state.listeners.push(() => {
    XMLHttpRequest.prototype.open = originalOpen;
    XMLHttpRequest.prototype.send = originalSend;
  });
}

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                  */
/* -------------------------------------------------------------------------- */

function shouldSample(rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return Math.random() < rate;
}

function installPageHideFlush(): void {
  if (typeof window === 'undefined') return;

  const onHide = () => {
    reportVitals();
    flushRum();
  };

  window.addEventListener('pagehide', onHide);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onHide();
  });

  state.listeners.push(() => {
    window.removeEventListener('pagehide', onHide);
  });
}

/**
 * Initialise the RUM collector. Safe to call multiple times; subsequent calls
 * are ignored.
 */
export function initRum(config: RumConfig = {}): void {
  if (state.initialized) return;
  state.initialized = true;

  state.config = {
    endpoint: config.endpoint ?? DEFAULT_ENDPOINT,
    sampleRate: config.sampleRate ?? DEFAULT_SAMPLE_RATE,
    batchSize: config.batchSize ?? DEFAULT_BATCH_SIZE,
    flushIntervalMs: config.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
    disabled: config.disabled ?? false,
  };

  if (state.config.disabled) {
    state.enabled = false;
    return;
  }

  if (!shouldSample(state.config.sampleRate)) {
    state.enabled = false;
    return;
  }

  state.enabled = true;
  state.context = buildContext();

  observeNavigation();
  observeLcp();
  observeFid();
  observeInp();
  observeCls();
  observeResources();
  observeLongTasks();

  installErrorHandlers();
  installFetchWrapper();
  installXhrWrapper();
  installPageHideFlush();

  state.flushTimer = setInterval(() => {
    reportVitals();
    flushRum();
  }, state.config.flushIntervalMs);

  // Report vitals once the page has fully loaded.
  if (typeof window !== 'undefined') {
    if (document.readyState === 'complete') {
      setTimeout(() => {
        reportVitals();
        flushRum();
      }, 0);
    } else {
      window.addEventListener('load', () => {
        setTimeout(() => {
          reportVitals();
          flushRum();
        }, 0);
      });
    }
  }
}

/** Tear down observers, wrappers and timers (primarily for tests). */
export function destroyRum(): void {
  if (state.flushTimer !== null) {
    clearInterval(state.flushTimer);
    state.flushTimer = null;
  }
  for (const observer of state.observers) {
    try {
      observer.disconnect();
    } catch {
      /* ignore */
    }
  }
  state.observers = [];
  for (const remove of state.listeners) {
    try {
      remove();
    } catch {
      /* ignore */
    }
  }
  state.listeners = [];
  state.buffer = [];
  state.enabled = false;
  state.initialized = false;
  state.pageLoadReported = false;
  state.lcpValue = null;
  state.fidValue = null;
  state.inpValue = null;
  state.clsValue = 0;
  state.clsEntries = 0;
  state.context = null;
}