/**
 * compare.ts — compare two bench result files and exit 1 if any benchmark
 * regresses by more than REGRESSION_THRESHOLD_PCT.
 *
 * Usage:
 *   node dist/tests/bench/compare.js <baseline.json> <current.json>
 *   npx ts-node tests/bench/compare.ts <baseline.json> <current.json>
 */

import * as fs from 'fs';
import * as path from 'path';
import { SuiteReport, BenchResult } from './runner';

// ─── Thresholds ───────────────────────────────────────────────────────────────

const OK_PCT       =  10;   // ≤10% slower  → OK
const WARN_PCT     =  25;   // 10–25% slower → Warning
const REGRESSION_THRESHOLD_PCT = 25;  // >25% slower  → Regression (exits 1)

// ─── Helpers ──────────────────────────────────────────────────────────────────

function loadReport(filePath: string): SuiteReport {
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw) as SuiteReport;
}

function statusLabel(deltaPct: number): string {
  if (deltaPct <= OK_PCT)   return '✅';
  if (deltaPct <= WARN_PCT) return '⚠️ ';
  return '❌';
}

function pad(s: string | number, w: number, right = false): string {
  const str = String(s);
  return right ? str.padStart(w) : str.padEnd(w);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main(): void {
  const [, , baselinePath, currentPath] = process.argv;

  if (!baselinePath || !currentPath) {
    console.error('Usage: compare <baseline.json> <current.json>');
    process.exit(2);
  }

  if (!fs.existsSync(baselinePath)) {
    console.error(`Baseline file not found: ${baselinePath}`);
    process.exit(2);
  }
  if (!fs.existsSync(currentPath)) {
    console.error(`Current file not found: ${currentPath}`);
    process.exit(2);
  }

  const baseline = loadReport(baselinePath);
  const current  = loadReport(currentPath);

  // Index baseline results by name
  const baselineMap = new Map<string, BenchResult>();
  for (const r of baseline.results) {
    baselineMap.set(r.name, r);
  }

  interface Row {
    name: string;
    baseline_ns: number;
    current_ns: number;
    delta_pct: number;
    status: string;
  }

  const rows: Row[] = [];
  let hasRegression = false;

  for (const cur of current.results) {
    const base = baselineMap.get(cur.name);
    if (!base) {
      rows.push({
        name: cur.name,
        baseline_ns: 0,
        current_ns: cur.mean_ns,
        delta_pct: 0,
        status: '🆕',
      });
      continue;
    }

    const delta_pct = base.mean_ns > 0
      ? ((cur.mean_ns - base.mean_ns) / base.mean_ns) * 100
      : 0;

    const status = statusLabel(delta_pct);
    if (delta_pct > REGRESSION_THRESHOLD_PCT) {
      hasRegression = true;
    }

    rows.push({
      name: cur.name,
      baseline_ns: base.mean_ns,
      current_ns: cur.mean_ns,
      delta_pct,
      status,
    });
  }

  // ── Print comparison table ─────────────────────────────────────────────────

  const nameW   = Math.max(8, ...rows.map((r) => r.name.length));
  const numW    = 14;
  const deltaW  = 10;
  const statusW = 4;

  const header = [
    pad('Benchmark', nameW),
    pad('Baseline (ns)', numW, true),
    pad('Current (ns)', numW, true),
    pad('Δ %', deltaW, true),
    pad('', statusW),
  ].join('  ');

  const sep = '-'.repeat(header.length);

  console.log('');
  console.log(`Benchmark comparison: ${baseline.suite}`);
  console.log(`  baseline: ${baseline.commit} @ ${baseline.timestamp}`);
  console.log(`  current:  ${current.commit} @ ${current.timestamp}`);
  console.log('');
  console.log(sep);
  console.log(header);
  console.log(sep);

  for (const r of rows) {
    const deltaStr = r.status === '🆕'
      ? '(new)'
      : (r.delta_pct >= 0 ? '+' : '') + r.delta_pct.toFixed(1) + '%';

    console.log(
      [
        pad(r.name, nameW),
        pad(r.baseline_ns > 0 ? r.baseline_ns.toLocaleString() : '—', numW, true),
        pad(r.current_ns.toLocaleString(), numW, true),
        pad(deltaStr, deltaW, true),
        r.status,
      ].join('  '),
    );
  }

  console.log(sep);
  console.log('');

  if (hasRegression) {
    console.error(
      `❌ REGRESSION DETECTED: one or more benchmarks regressed by more than ${REGRESSION_THRESHOLD_PCT}%.`,
    );
  } else {
    console.log('✅ No regressions detected.');
  }

  // ── Write comparison JSON ──────────────────────────────────────────────────

  const comparisonReport = {
    suite:         current.suite,
    baseline_commit: baseline.commit,
    current_commit:  current.commit,
    timestamp:     new Date().toISOString(),
    regression_threshold_pct: REGRESSION_THRESHOLD_PCT,
    has_regression: hasRegression,
    results: rows,
  };

  const outDir  = path.dirname(currentPath);
  const ts      = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(outDir, `comparison-${ts}.json`);
  fs.writeFileSync(outPath, JSON.stringify(comparisonReport, null, 2));
  console.log(`Comparison report written to: ${outPath}\n`);

  if (hasRegression) process.exit(1);
}

main();
