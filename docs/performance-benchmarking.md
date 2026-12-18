# Performance Benchmarking

## Overview

StellarFox includes a micro-benchmark suite that measures the performance of its core computational hot paths: AMM slippage and price-impact math, market status transition logic, odds arithmetic, and engagement/streak calculations. Each benchmark suite produces a JSON result file containing mean latency, p99 latency, standard deviation, and operations-per-second for every case. A committed baseline file captures the last known-good performance on `main`. On every pull request the CI workflow compares the new results against the baseline and fails the job if any metric regresses by more than 25%, preventing performance regressions from reaching the default branch unnoticed.

---

## Architecture

The system has four components that work together.

### 1. Benchmark suites (`backend/tests/bench/`)

TypeScript files, one per domain (e.g. `amm.bench.ts`, `market.bench.ts`, `engagement.bench.ts`). They use Node's built-in `perf_hooks` module and carry zero external runtime dependencies. Each file imports a lightweight `bench()` / `runSuite()` helper (defined in `runner.ts` in the same directory) and writes a result JSON file to `backend/bench-results/` when executed.

### 2. Baseline storage (`backend/bench-baselines/`)

JSON files committed to the repository, one per suite (e.g. `amm.baseline.json`). They share the same schema as result files. Baselines are promoted automatically on every merge to `main` by the CI workflow, and can also be promoted manually via the helper script.

### 3. CI workflow (`.github/workflows/perf-bench.yml`)

Runs on three triggers: opening or updating a pull request, pushing to `main`, and a weekly scheduled run (Sunday midnight UTC). On pull requests it compares results against the stored baseline and annotates the PR. On `main` and the weekly run it promotes the new results as the updated baseline.

### 4. Comparison tool (`backend/tests/bench/compare.ts`)

A CLI script that accepts two result-file paths and exits with code `1` if any benchmark regresses by more than 25% relative to the first file (the reference). The CI workflow calls the compiled output directly.

---

## Running Benchmarks Locally

### All suites

```bash
cd backend
npx ts-node --transpile-only tests/bench/amm.bench.ts
npx ts-node --transpile-only tests/bench/market.bench.ts
npx ts-node --transpile-only tests/bench/engagement.bench.ts
```

Each command writes a result file to `backend/bench-results/<suite>-<timestamp>.json`.

### View historical trends

```bash
# All suites, last 10 runs each
npx ts-node tests/bench/dashboard.ts

# Single suite, last 5 runs
npx ts-node tests/bench/dashboard.ts --suite amm --last 5
```

The dashboard reads every `<suite>-<timestamp>.json` file in `bench-results/`, groups runs by suite, prints a table of results, and flags any run where a metric is more than 10% slower than the previous run with a ⚠️ prefix. At the end it prints a trend summary (improving / stable / degrading) for each metric over the visible window.

### Compare two runs

```bash
node dist/tests/bench/compare.js \
  bench-baselines/amm.baseline.json \
  bench-results/amm-<timestamp>.json
```

Exits `0` when no regression exceeds the threshold, `1` otherwise.

---

## Baseline Management

A *baseline* is the benchmark result that represents the current accepted performance of `main`. It is stored as a committed JSON file in `backend/bench-baselines/` so that every contributor has the same reference point regardless of machine speed.

The helper script `scripts/bench-baseline.sh` wraps the three common operations:

```bash
# Promote a result as the new baseline for its suite
bash scripts/bench-baseline.sh promote backend/bench-results/amm-<timestamp>.json

# List all current baselines and their commit/timestamp metadata
bash scripts/bench-baseline.sh list

# Compare a result file against its suite's stored baseline
bash scripts/bench-baseline.sh compare amm backend/bench-results/amm-<timestamp>.json
```

Baselines are promoted automatically on every merge to `main`: the CI workflow runs all suites, copies the output files to `bench-baselines/`, and commits the update with a `[skip ci]` message so the commit does not trigger another CI run.

---

## CI Integration

### Pull requests

When a PR is opened or updated, the `perf-bench` job:

1. Runs all benchmark suites and writes result files.
2. Calls `compare.ts` for each suite, passing the committed baseline as the reference.
3. Fails the job if any metric regresses by more than 25% relative to the baseline.
4. Posts a formatted comparison table as a PR comment using the GitHub Actions comment API, showing the delta for every benchmark regardless of whether the job passed or failed.

### Push to `main` / weekly schedule

When changes land on `main` (or on the weekly schedule):

1. All suites run and write fresh result files.
2. The results are promoted as the new baselines by copying them to `bench-baselines/` and committing with `[skip ci]`.
3. Result JSON files are uploaded as GitHub Actions artifacts (`bench-results-<sha>`) and retained for 90 days.

---

## Regression Thresholds

| Delta | Status | CI behavior |
|-------|--------|-------------|
| ≤ 10% slower | ✅ OK | Passes |
| 10–25% slower | ⚠️ Warning | Passes with annotation |
| > 25% slower | ❌ Regression | Fails job |

The dashboard uses the same 10% boundary for its per-run highlighting. The comparison tool (`compare.ts`) enforces the 25% hard failure threshold.

---

## Adding a New Benchmark

**Step 1.** Create a new file in `backend/tests/bench/`, named `<domain>.bench.ts`.

**Step 2.** Import the runner utilities:

```typescript
import { bench, runSuite } from "./runner";
```

**Step 3.** Add a `bench()` call for each case you want to measure:

```typescript
bench("myFeature: description of case", () => {
  // the code under test — keep it pure and free of I/O
  myFunction(input);
});
```

**Step 4.** Call `runSuite()` at the end of the file, passing the suite name:

```typescript
runSuite("myfeature");
```

`runSuite` warms up each case, runs it for a fixed duration (default: 1 second), collects timing samples via `performance.now()`, and writes `bench-results/myfeature-<timestamp>.json`.

**Step 5.** Add the new suite to the CI workflow (`.github/workflows/perf-bench.yml`) under both the PR and `main` job steps, following the pattern of the existing suites.

**Step 6.** Run the suite locally once and promote the result as the initial baseline:

```bash
npx ts-node --transpile-only tests/bench/myfeature.bench.ts
bash scripts/bench-baseline.sh promote backend/bench-results/myfeature-<timestamp>.json
git add backend/bench-baselines/myfeature.baseline.json
git commit -m "perf: add myfeature benchmark baseline"
```

---

## Result Format

**Result file** (`bench-results/<suite>-<timestamp>.json`):

```json
{
  "suite": "amm",
  "timestamp": "2024-11-15T14:00:00.000Z",
  "commit": "abc1234",
  "benchmarks": [
    {
      "name": "amm: calcSpotPrice (100 iterations)",
      "mean_ns": 1234.5,
      "p99_ns": 2100.0,
      "stddev_ns": 180.3,
      "ops_per_sec": 810000,
      "iterations": 1000000
    }
  ]
}
```

**Comparison file** (output of `compare.ts`, written to stdout and optionally to a file):

```json
{
  "suite": "amm",
  "timestamp": "2024-11-15T14:00:00.000Z",
  "commit": "abc1234",
  "baseline_commit": "def5678",
  "passed": true,
  "results": [
    {
      "name": "amm: calcSpotPrice (100 iterations)",
      "baseline_mean_ns": 1300.0,
      "current_mean_ns": 1234.5,
      "delta_pct": -5.0,
      "status": "ok"
    }
  ]
}
```

`status` is one of `"ok"`, `"warning"` (10–25% slower), or `"regression"` (> 25% slower).

---

## Interpreting Results

| Field | Meaning |
|-------|---------|
| `ops_per_sec` | How many times the function can execute in one second. Higher is better. |
| `mean_ns` | Average execution time per call in nanoseconds. Lower is better. |
| `p99_ns` | 99th-percentile latency. Tells you how bad the worst 1% of calls are. A p99 much higher than mean_ns indicates occasional outliers (GC pauses, OS scheduling jitter). |
| `stddev_ns` | Standard deviation of sample timings. A stddev larger than ~20% of mean_ns suggests the result is noisy and may need more iterations to be reliable. |

**When to worry:**

- A single run that is 10–25% slower than the baseline may be noise, especially if stddev is high or the system was under load. Re-run before acting.
- A consistent upward trend across several runs (visible in the dashboard trend summary as "degrading") is a real signal even if no single run crosses the 25% threshold.
- p99 spikes without a mean change suggest contention or GC pressure, not algorithmic regression.

---

## Artifact Retention

Result files (`bench-results/<suite>-<timestamp>.json`) are uploaded to GitHub Actions as artifacts named `bench-results-<sha>` and retained for **90 days**. They are **not** committed to the repository — `bench-results/` is covered by `.gitignore`. Only the baseline files in `bench-baselines/` are committed. This keeps the repository small while preserving enough history to investigate regressions after the fact.
