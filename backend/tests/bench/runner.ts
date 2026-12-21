/**
 * Standalone benchmark runner.
 * Uses only Node built-ins: perf_hooks, fs, path, os.
 * No external benchmark library — zero new dependencies.
 */

import { performance } from 'perf_hooks';
import * as fs from 'fs';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BenchOptions {
  iterations?: number;
  warmup?: number;
}

export interface BenchResult {
  name: string;
  iterations: number;
  mean_ns: number;
  p50_ns: number;
  p95_ns: number;
  p99_ns: number;
  min_ns: number;
  max_ns: number;
  stddev_ns: number;
  ops_per_sec: number;
}

export interface SuiteReport {
  suite: string;
  commit: string;
  timestamp: string;
  node_version: string;
  results: BenchResult[];
}

// ---------------------------------------------------------------------------
// Registry — suites register benchmarks here before runSuite is called.
// ---------------------------------------------------------------------------

interface RegisteredBench {
  name: string;
  fn: () => void | Promise<void>;
  opts: Required<BenchOptions>;
}

const registry: RegisteredBench[] = [];

// ---------------------------------------------------------------------------
// Statistics helpers
// ---------------------------------------------------------------------------

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
}

function stddev(values: number[], mean: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Register a benchmark.
 * Call this at module level in a bench file.
 */
export function bench(
  name: string,
  fn: () => void | Promise<void>,
  opts: BenchOptions = {},
): void {
  registry.push({
    name,
    fn,
    opts: {
      iterations: opts.iterations ?? 1000,
      warmup: opts.warmup ?? 50,
    },
  });
}

/**
 * Run all registered benchmarks and write results to disk.
 *
 * @param suiteName  Short identifier for this suite (used in filename + JSON).
 * @param outputDir  Directory where the JSON report is written.
 */
export async function runSuite(suiteName: string, outputDir: string): Promise<void> {
  const results: BenchResult[] = [];

  console.log(`\n${'='.repeat(72)}`);
  console.log(`  Benchmark Suite: ${suiteName}`);
  console.log(`${'='.repeat(72)}\n`);

  for (const entry of registry) {
    const { name, fn, opts } = entry;

    // --- Warmup ---
    for (let i = 0; i < opts.warmup; i++) {
      await fn();
    }

    // --- Measure ---
    const samples: number[] = [];
    for (let i = 0; i < opts.iterations; i++) {
      const t0 = performance.now();
      await fn();
      const t1 = performance.now();
      // performance.now() returns milliseconds; multiply by 1e6 → nanoseconds
      samples.push((t1 - t0) * 1e6);
    }

    samples.sort((a, b) => a - b);

    const mean_ns = samples.reduce((a, b) => a + b, 0) / samples.length;
    const result: BenchResult = {
      name,
      iterations: opts.iterations,
      mean_ns: Math.round(mean_ns),
      p50_ns: Math.round(percentile(samples, 50)),
      p95_ns: Math.round(percentile(samples, 95)),
      p99_ns: Math.round(percentile(samples, 99)),
      min_ns: Math.round(samples[0]),
      max_ns: Math.round(samples[samples.length - 1]),
      stddev_ns: Math.round(stddev(samples, mean_ns)),
      ops_per_sec: mean_ns > 0 ? Math.round(1e9 / mean_ns) : 0,
    };

    results.push(result);

    // Print one-liner summary
    const opsLabel = result.ops_per_sec >= 1_000_000
      ? `${(result.ops_per_sec / 1_000_000).toFixed(2)}M`
      : result.ops_per_sec >= 1_000
      ? `${(result.ops_per_sec / 1_000).toFixed(1)}K`
      : `${result.ops_per_sec}`;

    console.log(
      `  ${name.padEnd(55)} ` +
      `mean=${fmtNs(result.mean_ns).padStart(10)}  ` +
      `p99=${fmtNs(result.p99_ns).padStart(10)}  ` +
      `ops/s=${opsLabel}`,
    );
  }

  // --- Pretty table ---
  console.log(`\n${'─'.repeat(72)}`);
  console.log('  SUMMARY TABLE');
  console.log(`${'─'.repeat(72)}`);
  printTable(results);
  console.log(`${'─'.repeat(72)}\n`);

  // --- Write JSON ---
  const timestamp = new Date().toISOString();
  const safeTimestamp = timestamp.replace(/[:.]/g, '-');
  const filename = `${suiteName}-${safeTimestamp}.json`;

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const report: SuiteReport = {
    suite: suiteName,
    commit: process.env['GIT_SHA'] ?? 'local',
    timestamp,
    node_version: process.version,
    results,
  };

  const outPath = path.join(outputDir, filename);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`  Results written to: ${outPath}\n`);
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function fmtNs(ns: number): string {
  if (ns >= 1_000_000) return `${(ns / 1_000_000).toFixed(2)}ms`;
  if (ns >= 1_000)     return `${(ns / 1_000).toFixed(2)}µs`;
  return `${ns.toFixed(0)}ns`;
}

function printTable(results: BenchResult[]): void {
  const cols = ['name', 'mean', 'p50', 'p95', 'p99', 'min', 'max', 'ops/s'] as const;
  const rows: string[][] = results.map((r) => [
    r.name,
    fmtNs(r.mean_ns),
    fmtNs(r.p50_ns),
    fmtNs(r.p95_ns),
    fmtNs(r.p99_ns),
    fmtNs(r.min_ns),
    fmtNs(r.max_ns),
    r.ops_per_sec.toLocaleString(),
  ]);

  const widths = cols.map((_, i) =>
    Math.max(cols[i].length, ...rows.map((r) => r[i].length)),
  );

  const header = cols.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log(`  ${header}`);
  console.log(`  ${widths.map((w) => '-'.repeat(w)).join('  ')}`);
  for (const row of rows) {
    const line = row.map((cell, i) =>
      i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]),
    ).join('  ');
    console.log(`  ${line}`);
  }
}
