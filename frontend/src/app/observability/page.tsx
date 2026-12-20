'use client';

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type DashboardKey =
  | 'operations'
  | 'performance'
  | 'business'
  | 'security'
  | 'slo'
  | 'cost';

interface DashboardTab {
  key: DashboardKey;
  label: string;
  shortLabel: string;
  description: string;
  icon: string;
  accent: string;
}

interface MetricPoint {
  timestamp: number;
  value: number;
}

interface MetricCard {
  id: string;
  label: string;
  value: string;
  unit?: string;
  delta?: number;
  status: 'healthy' | 'warning' | 'critical';
  sparkline: number[];
}

interface DashboardData {
  key: DashboardKey;
  updatedAt: number;
  cards: MetricCard[];
  series: Record<string, MetricPoint[]>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const REFRESH_INTERVAL_MS = 4000; // < 5s real-time requirement
const PREFETCH_DELAY_MS = 150;

const TABS: DashboardTab[] = [
  {
    key: 'operations',
    label: 'Operations',
    shortLabel: 'Ops',
    description: 'System health, uptime, and service status',
    icon: '🩺',
    accent: '#22c55e',
  },
  {
    key: 'performance',
    label: 'Performance',
    shortLabel: 'Perf',
    description: 'Latency, throughput, and error rates',
    icon: '⚡',
    accent: '#3b82f6',
  },
  {
    key: 'business',
    label: 'Business Metrics',
    shortLabel: 'Biz',
    description: 'Revenue, conversions, and active users',
    icon: '📈',
    accent: '#a855f7',
  },
  {
    key: 'security',
    label: 'Security',
    shortLabel: 'Sec',
    description: 'Auth events, threats, and anomalies',
    icon: '🛡️',
    accent: '#ef4444',
  },
  {
    key: 'slo',
    label: 'SLO / SLA',
    shortLabel: 'SLO',
    description: 'Service level objectives and error budgets',
    icon: '🎯',
    accent: '#f59e0b',
  },
  {
    key: 'cost',
    label: 'Cost',
    shortLabel: 'Cost',
    description: 'Infrastructure spend and efficiency',
    icon: '💰',
    accent: '#14b8a6',
  },
];

// ---------------------------------------------------------------------------
// Code-split dashboard panels (lazy loaded per tab to keep initial bundle small)
// ---------------------------------------------------------------------------

const panelLoading = () => <DashboardSkeleton />;

const OperationsPanel = dynamic(() => import('./_panels/OperationsPanel'), {
  loading: panelLoading,
  ssr: false,
});

const PerformancePanel = dynamic(() => import('./_panels/PerformancePanel'), {
  loading: panelLoading,
  ssr: false,
});

const BusinessPanel = dynamic(() => import('./_panels/BusinessPanel'), {
  loading: panelLoading,
  ssr: false,
});

const SecurityPanel = dynamic(() => import('./_panels/SecurityPanel'), {
  loading: panelLoading,
  ssr: false,
});

const SloPanel = dynamic(() => import('./_panels/SloPanel'), {
  loading: panelLoading,
  ssr: false,
});

const CostPanel = dynamic(() => import('./_panels/CostPanel'), {
  loading: panelLoading,
  ssr: false,
});

const PANEL_LOADERS: Record<DashboardKey, () => Promise<unknown>> = {
  operations: () => import('./_panels/OperationsPanel'),
  performance: () => import('./_panels/PerformancePanel'),
  business: () => import('./_panels/BusinessPanel'),
  security: () => import('./_panels/SecurityPanel'),
  slo: () => import('./_panels/SloPanel'),
  cost: () => import('./_panels/CostPanel'),
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function seededNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function buildSeries(
  key: string,
  base: number,
  amplitude: number,
  points = 24,
  now = Date.now(),
): MetricPoint[] {
  const out: MetricPoint[] = [];
  for (let i = points - 1; i >= 0; i--) {
    const ts = now - i * 60_000;
    const noise = seededNoise(ts / 60_000 + key.length);
    out.push({
      timestamp: ts,
      value: Math.max(0, base + (noise - 0.5) * amplitude),
    });
  }
  return out;
}

function sparklineFrom(series: MetricPoint[]): number[] {
  return series.slice(-12).map((p) => p.value);
}

function formatNumber(n: number, digits = 1): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(digits)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(digits)}K`;
  return n.toFixed(digits);
}

function statusFor(value: number, warn: number, crit: number): MetricCard['status'] {
  if (value >= crit) return 'critical';
  if (value >= warn) return 'warning';
  return 'healthy';
}

function generateDashboardData(key: DashboardKey, now: number): DashboardData {
  switch (key) {
    case 'operations': {
      const uptime = 99.95 + seededNoise(now / 60_000) * 0.04;
      const errorRate = seededNoise(now / 60_000 + 1) * 0.8;
      const services = 42;
      const degraded = Math.floor(seededNoise(now / 60_000 + 2) * 3);
      const series = {
        uptime: buildSeries('uptime', uptime, 0.05, 24, now),
        errorRate: buildSeries('errorRate', errorRate, 0.6, 24, now),
        requests: buildSeries('requests', 12_500, 4_000, 24, now),
      };
      return {
        key,
        updatedAt: now,
        cards: [
          {
            id: 'uptime',
            label: 'Uptime',
            value: uptime.toFixed(2),
            unit: '%',
            delta: 0.01,
            status: statusFor(100 - uptime, 0.1, 0.5),
            sparkline: sparklineFrom(series.uptime),
          },
          {
            id: 'errorRate',
            label: 'Error Rate',
            value: errorRate.toFixed(2),
            unit: '%',
            delta: -0.05,
            status: statusFor(errorRate, 0.5, 1),
            sparkline: sparklineFrom(series.errorRate),
          },
          {
            id: 'services',
            label: 'Healthy Services',
            value: `${services - degraded}/${services}`,
            status: degraded > 1 ? 'warning' : 'healthy',
            sparkline: sparklineFrom(series.requests),
          },
          {
            id: 'requests',
            label: 'Requests / min',
            value: formatNumber(12_500),
            delta: 3.2,
            status: 'healthy',
            sparkline: sparklineFrom(series.requests),
          },
        ],
        series,
      };
    }
    case 'performance': {
      const p50 = 42 + seededNoise(now / 60_000 + 3) * 12;
      const p95 = 180 + seededNoise(now / 60_000 + 4) * 60;
      const p99 = 420 + seededNoise(now / 60_000 + 5) * 140;
      const throughput = 8_400 + seededNoise(now / 60_000 + 6) * 2_000;
      const series = {
        p50: buildSeries('p50', p50, 10, 24, now),
        p95: buildSeries('p95', p95, 40, 24, now),
        p99: buildSeries('p99', p99, 100, 24, now),
        throughput: buildSeries('throughput', throughput, 1_500, 24, now),
      };
      return {
        key,
        updatedAt: now,
        cards: [
          {
            id: 'p50',
            label: 'p50 Latency',
            value: p50.toFixed(0),
            unit: 'ms',
            delta: -2.1,
            status: statusFor(p50, 80, 150),
            sparkline: sparklineFrom(series.p50),
          },
          {
            id: 'p95',
            label: 'p95 Latency',
            value: p95.toFixed(0),
            unit: 'ms',
            delta: 1.4,
            status: statusFor(p95, 300, 500),
            sparkline: sparklineFrom(series.p95),
          },
          {
            id: 'p99',
            label: 'p99 Latency',
            value: p99.toFixed(0),
            unit: 'ms',
            delta: 4.8,
            status: statusFor(p99, 600, 1000),
            sparkline: sparklineFrom(series.p99),
          },
          {
            id: 'throughput',
            label: 'Throughput',
            value: formatNumber(throughput),
            unit: 'req/s',
            delta: 2.6,
            status: 'healthy',
            sparkline: sparklineFrom(series.throughput),
          },
        ],
        series,
      };
    }
    case 'business': {
      const revenue = 48_200 + seededNoise(now / 60_000 + 7) * 6_000;
      const conversions = 1_240 + seededNoise(now / 60_000 + 8) * 180;
      const activeUsers = 18_400 + seededNoise(now / 60_000 + 9) * 2_500;
      const churn = 1.8 + seededNoise(now / 60_000 + 10) * 0.6;
      const series = {
        revenue: buildSeries('revenue', revenue, 5_000, 24, now),
        conversions: buildSeries('conversions', conversions, 150, 24, now),
        activeUsers: buildSeries('activeUsers', activeUsers, 2_000, 24, now),
        churn: buildSeries('churn', churn, 0.5, 24, now),
      };
      return {
        key,
        updatedAt: now,
        cards: [
          {
            id: 'revenue',
            label: 'Revenue (24h)',
            value: `$${formatNumber(revenue)}`,
            delta: 5.4,
            status: 'healthy',
            sparkline: sparklineFrom(series.revenue),
          },
          {
            id: 'conversions',
            label: 'Conversions',
            value: formatNumber(conversions, 0),
            delta: 2.1,
            status: 'healthy',
            sparkline: sparklineFrom(series.conversions),
          },
          {
            id: 'activeUsers',
            label: 'Active Users',
            value: formatNumber(activeUsers),
            delta: 1.8,
            status: 'healthy',
            sparkline: sparklineFrom(series.activeUsers),
          },
          {
            id: 'churn',
            label: 'Churn Rate',
            value: churn.toFixed(2),
            unit: '%',
            delta: -0.2,
            status: statusFor(churn, 2.5, 4),
            sparkline: sparklineFrom(series.churn),
          },
        ],
        series,
      };
    }
    case 'security': {
      const failedLogins = 34 + seededNoise(now / 60_000 + 11) * 20;
      const blocked = 128 + seededNoise(now / 60_000 + 12) * 40;
      const anomalies = Math.floor(seededNoise(now / 60_000 + 13) * 5);
      const mfaCoverage = 92 + seededNoise(now / 60_000 + 14) * 5;
      const series = {
        failedLogins: buildSeries('failedLogins', failedLogins, 15, 24, now),
        blocked: buildSeries('blocked', blocked, 30, 24, now),
        anomalies: buildSeries('anomalies', anomalies, 3, 24, now),
        mfaCoverage: buildSeries('mfaCoverage', mfaCoverage, 3, 24, now),
      };
      return {
        key,
        updatedAt: now,
        cards: [
          {
            id: 'failedLogins',
            label: 'Failed Logins',
            value: failedLogins.toFixed(0),
            delta: 6.2,
            status: statusFor(failedLogins, 40, 60),
            sparkline: sparklineFrom(series.failedLogins),
          },
          {
            id: 'blocked',
            label: 'Blocked Requests',
            value: blocked.toFixed(0),
            delta: 1.1,
            status: 'healthy',
            sparkline: sparklineFrom(series.blocked),
          },
          {
            id: 'anomalies',
            label: 'Anomalies',
            value: anomalies.toFixed(0),
            status: statusFor(anomalies, 2, 4),
            sparkline: sparklineFrom(series.anomalies),
          },
          {
            id: 'mfaCoverage',
            label: 'MFA Coverage',
            value: mfaCoverage.toFixed(1),
            unit: '%',
            delta: 0.4,
            status: statusFor(100 - mfaCoverage, 5, 10),
            sparkline: sparklineFrom(series.mfaCoverage),
          },
        ],
        series,
      };
    }
    case 'slo': {
      const availability = 99.92 + seededNoise(now / 60_000 + 15) * 0.06;
      const latencySlo = 99.4 + seededNoise(now / 60_000 + 16) * 0.5;
      const errorBudget = 62 + seededNoise(now / 60_000 + 17) * 20;
      const burnRate = 0.8 + seededNoise(now / 60_000 + 18) * 0.9;
      const series = {
        availability: buildSeries('availability', availability, 0.05, 24, now),
        latencySlo: buildSeries('latencySlo', latencySlo, 0.4, 24, now),
        errorBudget: buildSeries('errorBudget', errorBudget, 15, 24, now),
        burnRate: buildSeries('burnRate', burnRate, 0.6, 24, now),
      };
      return {
        key,
        updatedAt: now,
        cards: [
          {
            id: 'availability',
            label: 'Availability SLO',
            value: availability.toFixed(2),
            unit: '%',
            delta: 0.02,
            status: statusFor(100 - availability, 0.1, 0.3),
            sparkline: sparklineFrom(series.availability),
          },
          {
            id: 'latencySlo',
            label: 'Latency SLO',
            value: latencySlo.toFixed(1),
            unit: '%',
            delta: -0.1,
            status: statusFor(100 - latencySlo, 0.5, 1.5),
            sparkline: sparklineFrom(series.latencySlo),
          },
          {
            id: 'errorBudget',
            label: 'Error Budget Left',
            value: errorBudget.toFixed(0),
            unit: '%',
            delta: -3.2,
            status: statusFor(100 - errorBudget, 60, 85),
            sparkline: sparklineFrom(series.errorBudget),
          },
          {
            id: 'burnRate',
            label: 'Burn Rate',
            value: burnRate.toFixed(2),
            unit: 'x',
            delta: 0.15,
            status: statusFor(burnRate, 1.5, 3),
            sparkline: sparklineFrom(series.burnRate),
          },
        ],
        series,
      };
    }
    case 'cost':
    default: {
      const dailySpend = 3_420 + seededNoise(now / 60_000 + 19) * 600;
      const compute = 1_980 + seededNoise(now / 60_000 + 20) * 300;
      const storage = 640 + seededNoise(now / 60_000 + 21) * 120;
      const savings = 12.4 + seededNoise(now / 60_000 + 22) * 4;
      const series = {
        dailySpend: buildSeries('dailySpend', dailySpend, 500, 24, now),
        compute: buildSeries('compute', compute, 250, 24, now),
        storage: buildSeries('storage', storage, 100, 24, now),
        savings: buildSeries('savings', savings, 3, 24, now),
      };
      return {
        key,
        updatedAt: now,
        cards: [
          {
            id: 'dailySpend',
            label: 'Daily Spend',
            value: `$${formatNumber(dailySpend)}`,
            delta: 2.3,
            status: statusFor(dailySpend, 4_000, 5_000),
            sparkline: sparklineFrom(series.dailySpend),
          },
          {
            id: 'compute',
            label: 'Compute',
            value: `$${formatNumber(compute)}`,
            delta: 1.1,
            status: 'healthy',
            sparkline: sparklineFrom(series.compute),
          },
          {
            id: 'storage',
            label: 'Storage',
            value: `$${formatNumber(storage)}`,
            delta: 0.6,
            status: 'healthy',
            sparkline: sparklineFrom(series.storage),
          },
          {
            id: 'savings',
            label: 'Savings',
            value: savings.toFixed(1),
            unit: '%',
            delta: 0.8,
            status: 'healthy',
            sparkline: sparklineFrom(series.savings),
          },
        ],
        series,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// UI Components
// ---------------------------------------------------------------------------

function Sparkline({
  data,
  color,
  height = 32,
}: {
  data: number[];
  color: string;
  height?: number;
}) {
  if (!data.length) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const width = 100;
  const step = width / Math.max(1, data.length - 1);
  const points = data
    .map((v, i) => {
      const x = i * step;
      const y = height - ((v - min) / range) * (height - 4) - 2;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="w-full"
      style={{ height }}
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

function StatusDot({ status }: { status: MetricCard['status'] }) {
  const color =
    status === 'healthy'
      ? 'bg-emerald-500'
      : status === 'warning'
        ? 'bg-amber-500'
        : 'bg-red-500';
  return (
    <span
      className={`inline-block h-2 w-2 rounded-full ${color}`}
      aria-label={status}
    />
  );
}

function MetricCardView({ card, accent }: { card: MetricCard; accent: string }) {
  const deltaColor =
    card.delta === undefined
      ? ''
      : card.delta >= 0
        ? 'text-emerald-600 dark:text-emerald-400'
        : 'text-red-600 dark:text-red-400';

  return (
    <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md dark:border-slate-700 dark:bg-slate-800">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {card.label}
          </p>
          <p className="mt-1 flex items-baseline gap-1 text-2xl font-semibold text-slate-900 dark:text-slate-100">
            <span className="truncate">{card.value}</span>
            {card.unit && (
              <span className="text-sm font-normal text-slate-500 dark:text-slate-400">
                {card.unit}
              </span>
            )}
          </p>
        </div>
        <StatusDot status={card.status} />
      </div>

      <div className="mt-3">
        <Sparkline data={card.sparkline} color={accent} />
      </div>

      {card.delta !== undefined && (
        <p className={`mt-2 text-xs font-medium ${deltaColor}`}>
          {card.delta >= 0 ? '▲' : '▼'} {Math.abs(card.delta).toFixed(2)}%
          <span className="ml-1 font-normal text-slate-400">vs prev</span>
        </p>
      )}
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="animate-pulse space-y-4" aria-busy="true" aria-label="Loading dashboard">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="h-36 rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800"
          />
        ))}
      </div>
      <div className="h-64 rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="h-56 rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800" />
        <div className="h-56 rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800" />
      </div>
    </div>
  );
}

function PanelErrorBoundary({
  children,
  fallback,
}: {
  children: React.ReactNode;
  fallback: React.ReactNode;
}) {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    const onError = () => setHasError(true);
    window.addEventListener('error', onError);
    return () => window.removeEventListener('error', onError);
  }, []);

  if (hasError) return <>{fallback}</>;
  return <>{children}</>;
}

function PanelFallback({ tab }: { tab: DashboardTab }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 text-center dark:border-slate-700 dark:bg-slate-800">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Unable to load the {tab.label} dashboard right now.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-3 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-300"
      >
        Retry
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Page
// ---------------------------------------------------------------------------

export default function ObservabilityPage() {
  const [activeTab, setActiveTab] = useState<DashboardKey>('operations');
  const [data, setData] = useState<DashboardData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [isLive, setIsLive] = useState(true);
  const prefetchedRef = useRef<Set<DashboardKey>>(new Set());
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeTabMeta = useMemo(
    () => TABS.find((t) => t.key === activeTab) ?? TABS[0],
    [activeTab],
  );

  // Prefetch a panel's chunk on hover/focus so tab switches are instant.
  const prefetchPanel = useCallback((key: DashboardKey) => {
    if (prefetchedRef.current.has(key)) return;
    prefetchedRef.current.add(key);
    void PANEL_LOADERS[key]().catch(() => {
      prefetchedRef.current.delete(key);
    });
  }, []);

  const schedulePrefetch = useCallback(
    (key: DashboardKey) => {
      if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = setTimeout(() => prefetchPanel(key), PREFETCH_DELAY_MS);
    },
    [prefetchPanel],
  );

  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    };
  }, []);

  // Load data for the active tab immediately (skeleton shown while loading).
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);

    const load = () => {
      const next = generateDashboardData(activeTab, Date.now());
      if (cancelled) return;
      setData(next);
      setLastUpdated(next.updatedAt);
      setIsLoading(false);
    };

    // Simulate async fetch with a short delay to keep skeleton visible briefly.
    const t = setTimeout(load, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [activeTab]);

  // Real-time refresh loop (<5s).
  useEffect(() => {
    if (!isLive) return;
    const interval = setInterval(() => {
      const next = generateDashboardData(activeTab, Date.now());
      setData(next);
      setLastUpdated(next.updatedAt);
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [activeTab, isLive]);

  // Prefetch the most likely next tabs after initial paint.
  useEffect(() => {
    const idle = (cb: () => void) => {
      if (typeof window === 'undefined') return;
      const w = window as unknown as {
        requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof w.requestIdleCallback === 'function') {
        w.requestIdleCallback(cb, { timeout: 1500 });
      } else {
        setTimeout(cb, 600);
      }
    };

    idle(() => {
      const order: DashboardKey[] = ['performance', 'slo', 'business'];
      order.forEach((k) => prefetchPanel(k));
    });
  }, [prefetchPanel]);

  const handleTabChange = useCallback(
    (key: DashboardKey) => {
      if (key === activeTab) return;
      setActiveTab(key);
    },
    [activeTab],
  );

  const renderPanel = () => {
    switch (activeTab) {
      case 'operations':
        return <OperationsPanel data={data} />;
      case 'performance':
        return <PerformancePanel data={data} />;
      case 'business':
        return <BusinessPanel data={data} />;
      case 'security':
        return <SecurityPanel data={data} />;
      case 'slo':
        return <SloPanel data={data} />;
      case 'cost':
        return <CostPanel data={data} />;
      default:
        return null;
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 pb-16 dark:bg-slate-900">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-700 dark:bg-slate-900/90">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <Link
                href="/"
                className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                aria-label="Back to home"
              >
                ←
              </Link>
              <div>
                <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100 sm:text-xl">
                  Observability
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {activeTabMeta.description}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsLive((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  isLive
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                    : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                }`}
                aria-pressed={isLive}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isLive ? 'animate-pulse bg-emerald-500' : 'bg-slate-400'
                  }`}
                />
                {isLive ? 'Live' : 'Paused'}
              </button>
              {lastUpdated && (
                <span className="hidden text-xs text-slate-400 sm:inline">
                  Updated {new Date(lastUpdated).toLocaleTimeString()}
                </span>
              )}
            </div>
          </div>

          {/* Tabs — horizontally scrollable on mobile */}
          <nav
            className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0"
            aria-label="Observability dashboards"
            role="tablist"
          >
            {TABS.map((tab) => {
              const isActive = tab.key === activeTab;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`panel-${tab.key}`}
                  id={`tab-${tab.key}`}
                  onClick={() => handleTabChange(tab.key)}
                  onMouseEnter={() => schedulePrefetch(tab.key)}
                  onFocus={() => schedulePrefetch(tab.key)}
                  onTouchStart={() => prefetchPanel(tab.key)}
                  className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <span aria-hidden="true">{tab.icon}</span>
                  <span className="hidden sm:inline">{tab.label}</span>
                  <span className="sm:hidden">{tab.shortLabel}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Content */}
      <section className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <div
          id={`panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`tab-${activeTab}`}
          className="space-y-6"
        >
          {isLoading || !data ? (
            <DashboardSkeleton />
          ) : (
            <>
              {/* Metric cards */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {data.cards.map((card) => (
                  <MetricCardView
                    key={card.id}
                    card={card}
                    accent={activeTabMeta.accent}
                  />
                ))}
              </div>

              {/* Code-split detail panel */}
              <PanelErrorBoundary fallback={<PanelFallback tab={activeTabMeta} />}>
                <Suspense fallback={<DashboardSkeleton />}>
                  {renderPanel()}
                </Suspense>
              </PanelErrorBoundary>
            </>
          )}
        </div>
      </section>
    </main>
  );
}