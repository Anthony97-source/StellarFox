/**
 * dashboard.ts — CLI tool for browsing historical benchmark results.
 *
 * Reads all JSON files in bench-results/ and prints trend tables.
 *
 * Usage:
 *   npx ts-node tests/bench/dashboard.ts
 *   npx ts-node tests/bench/dashboard.ts --suite amm
 *   npx ts-node tests/bench/dashboard.ts --suite market --last 5
 *
 * Zero external dependencies — only Node built-ins.
 */

import * as fs   from 'fs';
import * as path from 'path';
import { SuiteReport, BenchResult } from './runner';

// ─── CLI args ─────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);

function getArg(flag: string, defaultValue: string): string {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : defaultValue;
}

const filterSuite = getArg('--suite', '');
const lastN       = parseInt(getArg('--last', '10'), 10);

// ─── Colors ───────────────────────────────────────────────────────────────────

const RED    = '\x1b[31m';
const YELLOW = '\x1b[33m';
const GREEN  = '\x1b[32m';
const DIM    = '\x1b[2m';
const RESET  = '\x1b[0m';

function red(s: string)    { return `${RED}${s}${RESET}`;    }
function yellow(s: string) { return `${YELLOW}${s}${RESET}`; }
function green(s: string)  { return `${GREEN}${s}${RESET}`;  }
function dim(s: string)    { return `${DIM}${s}${RESET}`;    }

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pad(s: string | number, w: number, right = false): string {
  const str = String(s);
  return right ? str.padStart(w) : str.padEnd(w);
}

function deltaLabel(deltaPct: number): string {
  const str = (deltaPct >= 0 ? '+' : '') + deltaPct.toFixed(1) + '%';
  if (Math.abs(deltaPct) <= 10) return green(str);
  if (deltaPct <= 25)           return yellow(`⚠️  ${str}`);
  return red(`❌ ${str}`);
}

// ─── Load results ─────────────────────────────────────────────────────────────

const RESULTS_DIR = path.join(__dirname, '../../bench-results');

if (!fs.existsSync(RESULTS_DIR)) {
  console.log('No bench-results/ directory found. Run a benchmark suite first.');
  process.exit(0);
}

const allFiles = fs.readdirSync(RESULTS_DIR)
  .filter((f) => f.endsWith('.json') && !f.startsWith('comparison-'))
  .map((f) => path.join(RESULTS_DIR, f));

if (allFiles.length === 0) {
  console.log('No benchmark result files found in bench-results/.');
  process.exit(0);
}

// Parse and group by suite
const bySuite = new Map<string, SuiteReport[]>();

for (const f of allFiles) {
  try {
    const report = JSON.parse(fs.readFileSync(f, 'utf-8')) as SuiteReport;
    if (!report.suite || !Array.isArray(report.results)) continue;
    if (filterSuite && report.suite !== filterSuite) continue;
    const list = bySuite.get(report.suite) ?? [];
    list.push(report);
    bySuite.set(report.suite, list);
  } catch {
    // skip malformed files
  }
}

if (bySuite.size === 0) {
  const msg = filterSuite
    ? `No results found for suite "${filterSuite}".`
    : 'No valid result files found.';
  console.log(msg);
  process.exit(0);
}

// Sort each suite's runs by timestamp ascending; then take last N
for (const [suite, runs] of bySuite) {
  runs.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  if (runs.length > lastN) bySuite.set(suite, runs.slice(-lastN));
}

// ─── Print per-suite tables ───────────────────────────────────────────────────

for (const [suite, runs] of bySuite) {
  console.log(`\n${'═'.repeat(80)}`);
  console.log(`Suite: ${suite}  (showing last ${runs.length} run${runs.length !== 1 ? 's' : ''})`);
  console.log(`${'═'.repeat(80)}`);

  // Collect all benchmark names that appear in any run
  const allNames = Array.from(
    new Set(runs.flatMap((r) => r.results.map((b) => b.name))),
  );

  const nameW  = Math.max(10, ...allNames.map((n) => n.length));
  const tsW    = 25;
  const commitW = 10;
  const meanW  = 12;
  const opsW   = 12;
  const deltaW = 16;

  const header = [
    pad('Timestamp', tsW),
    pad('Commit', commitW),
    pad('Benchmark', nameW),
    pad('mean (ns)', meanW, true),
    pad('ops/sec', opsW, true),
    pad('Δ from prev', deltaW, true),
  ].join('  ');

  console.log(dim(header));
  console.log(dim('-'.repeat(header.length)));

  // For delta calculation: track previous run's results by bench name
  const prevMean = new Map<string, number>();

  for (const run of runs) {
    const ts     = run.timestamp.slice(0, 19).replace('T', ' ');
    const commit = (run.commit ?? 'local').slice(0, commitW);
    const byName = new Map<string, BenchResult>(run.results.map((r) => [r.name, r]));

    for (const name of allNames) {
      const r = byName.get(name);
      if (!r) continue;

      const prev = prevMean.get(name);
      let deltaStr = dim('(first)');
      if (prev !== undefined && prev > 0) {
        const deltaPct = ((r.mean_ns - prev) / prev) * 100;
        deltaStr = deltaLabel(deltaPct);
      }
      prevMean.set(name, r.mean_ns);

      console.log(
        [
          pad(ts, tsW),
          pad(commit, commitW),
          pad(name, nameW),
          pad(r.mean_ns.toLocaleString(), meanW, true),
          pad(r.ops_per_sec.toLocaleString(), opsW, true),
          deltaStr,
        ].join('  '),
      );
    }
    console.log(dim('-'.repeat(header.length)));
  }
}

// ─── Trend summary ────────────────────────────────────────────────────────────

console.log(`\n${'═'.repeat(80)}`);
console.log('Trend Summary');
console.log(`${'═'.repeat(80)}`);

for (const [suite, runs] of bySuite) {
  if (runs.length < 2) {
    console.log(`  ${suite}: only 1 run — no trend data`);
    continue;
  }

  const first = runs[0];
  const last  = runs[runs.length - 1];
  const firstMap = new Map<string, number>(first.results.map((r) => [r.name, r.mean_ns]));

  console.log(`\n  ${suite}:`);
  for (const r of last.results) {
    const baseline = firstMap.get(r.name);
    if (baseline === undefined || baseline === 0) continue;
    const deltaPct = ((r.mean_ns - baseline) / baseline) * 100;
    const trend =
      deltaPct <= -10 ? green('↑ improving')  :
      deltaPct >=  25 ? red('↓ degrading')    :
      deltaPct >=  10 ? yellow('~ regressing') :
                        dim('→ stable');
    console.log(
      `    ${pad(r.name, 45)}  ${trend}  (${(deltaPct >= 0 ? '+' : '')}${deltaPct.toFixed(1)}% over ${runs.length} runs)`,
    );
  }
}

console.log('');
