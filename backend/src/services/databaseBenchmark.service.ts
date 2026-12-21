import { Pool, PoolClient } from 'pg';
import { performance } from 'perf_hooks';
import { URL } from 'url';

/**
 * Database performance benchmarking framework (#534)
 *
 * Provides a comparative performance measurement system for queries, indexes and
 * schemas. Results are persisted to `db_benchmark_runs` / `db_benchmark_results`
 * so performance can be tracked over time, regressions detected and optimizations
 * suggested. Can be executed programmatically or via CLI from deployment scripts.
 */

export interface BenchmarkDefinition {
  name: string;
  description: string;
  category: 'query' | 'index' | 'schema';
  sql: string;
  params?: unknown[];
  /** Tables expected to be large; a sequential scan on these is flagged. */
  largeTables?: string[];
  /** Optional threshold override (fractional, e.g. 0.2 = 20%). */
  regressionThreshold?: number;
}

export interface PlanSummary {
  nodeType: string;
  planRows: number;
  actualRows: number;
  actualTimeMs: number;
  buffersHit: number;
  buffersRead: number;
  usesSeqScan: boolean;
  seqScanTables: string[];
  indexNames: string[];
  rawPlan?: unknown;
}

export interface BenchmarkResult {
  benchmarkName: string;
  category: BenchmarkDefinition['category'];
  latencyMs: number;
  rowsReturned: number;
  planSummary: PlanSummary;
  executedAt: string;
  error?: string;
}

export interface BenchmarkRun {
  runId: string;
  startedAt: string;
  finishedAt: string;
  environment: string;
  gitSha?: string;
  results: BenchmarkResult[];
}

export interface Regression {
  benchmarkName: string;
  baselineLatencyMs: number;
  currentLatencyMs: number;
  percentChange: number;
  reason: string;
  severity: 'warning' | 'critical';
  detectedAt: string;
}

export interface OptimizationSuggestion {
  benchmarkName: string;
  type: 'missing_index' | 'stale_statistics' | 'seq_scan_large_table' | 'high_buffer_reads' | 'other';
  message: string;
  recommendation: string;
}

export interface HistoryEntry {
  runId: string;
  executedAt: string;
  latencyMs: number;
  rowsReturned: number;
  planSummary: PlanSummary;
}

const DEFAULT_REGRESSION_THRESHOLD = 0.2; // 20%
const DEFAULT_LARGE_TABLE_ROW_THRESHOLD = 100_000;

/**
 * Representative benchmark suite. Queries are written against the application
 * schema; each is wrapped in EXPLAIN (ANALYZE, BUFFERS) at execution time.
 */
export const BENCHMARK_SUITE: BenchmarkDefinition[] = [
  {
    name: 'portfolio_lookup',
    description: 'Lookup a user portfolio and its positions',
    category: 'query',
    sql: `SELECT p.id, p.user_id, p.total_value, pos.asset_id, pos.amount
          FROM portfolios p
          LEFT JOIN portfolio_positions pos ON pos.portfolio_id = p.id
          WHERE p.user_id = $1
          LIMIT 100`,
    params: ['00000000-0000-0000-0000-000000000000'],
    largeTables: ['portfolios', 'portfolio_positions'],
  },
  {
    name: 'unclaimed_bets_by_market',
    description: 'Fetch unclaimed bets for a market',
    category: 'query',
    sql: `SELECT b.id, b.user_id, b.amount, b.outcome
          FROM bets b
          WHERE b.market_id = $1 AND b.claimed = false
          ORDER BY b.created_at DESC
          LIMIT 200`,
    params: ['00000000-0000-0000-0000-000000000000'],
    largeTables: ['bets'],
  },
  {
    name: 'market_search',
    description: 'Full-text / prefix search over markets',
    category: 'query',
    sql: `SELECT m.id, m.title, m.status, m.volume
          FROM markets m
          WHERE m.title ILIKE $1
          ORDER BY m.volume DESC
          LIMIT 50`,
    params: ['%test%'],
    largeTables: ['markets'],
  },
  {
    name: 'probability_snapshot_range',
    description: 'Range scan of probability snapshots for a market',
    category: 'query',
    sql: `SELECT s.market_id, s.probability, s.captured_at
          FROM probability_snapshots s
          WHERE s.market_id = $1
            AND s.captured_at >= NOW() - INTERVAL '7 days'
          ORDER BY s.captured_at DESC
          LIMIT 500`,
    params: ['00000000-0000-0000-0000-000000000000'],
    largeTables: ['probability_snapshots'],
  },
  {
    name: 'active_markets_listing',
    description: 'List active markets ordered by volume',
    category: 'query',
    sql: `SELECT m.id, m.title, m.volume, m.closes_at
          FROM markets m
          WHERE m.status = 'active'
          ORDER BY m.volume DESC
          LIMIT 100`,
    largeTables: ['markets'],
  },
  {
    name: 'user_transactions_recent',
    description: 'Recent transactions for a user',
    category: 'query',
    sql: `SELECT t.id, t.type, t.amount, t.created_at
          FROM transactions t
          WHERE t.user_id = $1
          ORDER BY t.created_at DESC
          LIMIT 100`,
    params: ['00000000-0000-0000-0000-000000000000'],
    largeTables: ['transactions'],
  },
  {
    name: 'index_bets_market_claimed',
    description: 'Verify index on bets(market_id, claimed) exists',
    category: 'index',
    sql: `SELECT indexname, indexdef
          FROM pg_indexes
          WHERE schemaname = 'public'
            AND tablename = 'bets'
            AND indexdef ILIKE '%market_id%'`,
  },
  {
    name: 'index_probability_snapshots_market_time',
    description: 'Verify index on probability_snapshots(market_id, captured_at) exists',
    category: 'index',
    sql: `SELECT indexname, indexdef
          FROM pg_indexes
          WHERE schemaname = 'public'
            AND tablename = 'probability_snapshots'
            AND indexdef ILIKE '%market_id%'`,
  },
  {
    name: 'schema_table_bloat_check',
    description: 'Check table sizes and dead tuple ratios',
    category: 'schema',
    sql: `SELECT relname, n_live_tup, n_dead_tup,
                 pg_size_pretty(pg_total_relation_size(relid)) AS total_size
          FROM pg_stat_user_tables
          ORDER BY n_dead_tup DESC
          LIMIT 20`,
  },
  {
    name: 'schema_statistics_freshness',
    description: 'Check last analyze time for user tables',
    category: 'schema',
    sql: `SELECT relname, last_analyze, last_autoanalyze
          FROM pg_stat_user_tables
          ORDER BY COALESCE(last_analyze, last_autoanalyze) ASC NULLS FIRST
          LIMIT 20`,
  },
];

interface ExplainRow {
  'QUERY PLAN': string;
}

interface ParsedPlanNode {
  'Node Type'?: string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Plan Rows'?: number;
  'Actual Rows'?: number;
  'Actual Total Time'?: number;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: ParsedPlanNode[];
  [key: string]: unknown;
}

function parseExplainPlan(rows: ExplainRow[]): { summary: PlanSummary; raw: unknown } {
  const lines = rows.map((r) => r['QUERY PLAN']);
  let parsed: ParsedPlanNode | null = null;
  try {
    const jsonLine = lines.find((l) => l.trim().startsWith('{') || l.trim().startsWith('['));
    if (jsonLine) {
      const obj = JSON.parse(jsonLine);
      parsed = Array.isArray(obj) ? obj[0]?.Plan ?? obj[0] : obj.Plan ?? obj;
    }
  } catch {
    parsed = null;
  }

  const summary: PlanSummary = {
    nodeType: 'unknown',
    planRows: 0,
    actualRows: 0,
    actualTimeMs: 0,
    buffersHit: 0,
    buffersRead: 0,
    usesSeqScan: false,
    seqScanTables: [],
    indexNames: [],
  };

  if (parsed) {
    summary.nodeType = String(parsed['Node Type'] ?? 'unknown');
    summary.planRows = Number(parsed['Plan Rows'] ?? 0);
    summary.actualRows = Number(parsed['Actual Rows'] ?? 0);
    summary.actualTimeMs = Number(parsed['Actual Total Time'] ?? 0);
    summary.buffersHit = Number(parsed['Shared Hit Blocks'] ?? 0);
    summary.buffersRead = Number(parsed['Shared Read Blocks'] ?? 0);

    const walk = (node: ParsedPlanNode): void => {
      const nodeType = String(node['Node Type'] ?? '');
      if (nodeType === 'Seq Scan') {
        summary.usesSeqScan = true;
        const rel = node['Relation Name'];
        if (rel && !summary.seqScanTables.includes(String(rel))) {
          summary.seqScanTables.push(String(rel));
        }
      }
      const idx = node['Index Name'];
      if (idx && !summary.indexNames.includes(String(idx))) {
        summary.indexNames.push(String(idx));
      }
      if (Array.isArray(node.Plans)) {
        for (const child of node.Plans) walk(child);
      }
    };
    walk(parsed);
  } else {
    // Fallback: parse text plan output.
    for (const line of lines) {
      if (/Seq Scan on (\S+)/i.test(line)) {
        summary.usesSeqScan = true;
        const m = line.match(/Seq Scan on (\S+)/i);
        if (m && !summary.seqScanTables.includes(m[1])) summary.seqScanTables.push(m[1]);
      }
      const idxMatch = line.match(/Index (?:Only )?Scan using (\S+)/i);
      if (idxMatch && !summary.indexNames.includes(idxMatch[1])) {
        summary.indexNames.push(idxMatch[1]);
      }
    }
  }

  return { summary, raw: parsed ?? lines };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export class DatabaseBenchmarkService {
  private readonly pool: Pool;
  private readonly environment: string;
  private readonly gitSha?: string;
  private readonly iterations: number;

  constructor(options?: {
    pool?: Pool;
    connectionString?: string;
    environment?: string;
    gitSha?: string;
    iterations?: number;
  }) {
    if (options?.pool) {
      this.pool = options.pool;
    } else {
      const connectionString =
        options?.connectionString ??
        process.env.DATABASE_URL ??
        process.env.POSTGRES_URL ??
        '';
      this.pool = new Pool({ connectionString });
    }
    this.environment = options?.environment ?? process.env.NODE_ENV ?? 'development';
    this.gitSha = options?.gitSha ?? process.env.GIT_SHA ?? process.env.COMMIT_SHA;
    this.iterations = options?.iterations ?? 1;
  }

  /** Ensure persistence tables exist. */
  async ensureTables(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS db_benchmark_runs (
        run_id TEXT PRIMARY KEY,
        started_at TIMESTAMPTZ NOT NULL,
        finished_at TIMESTAMPTZ NOT NULL,
        environment TEXT NOT NULL,
        git_sha TEXT
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS db_benchmark_results (
        id BIGSERIAL PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES db_benchmark_runs(run_id) ON DELETE CASCADE,
        benchmark_name TEXT NOT NULL,
        category TEXT NOT NULL,
        latency_ms DOUBLE PRECISION NOT NULL,
        rows_returned BIGINT NOT NULL DEFAULT 0,
        plan_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
        executed_at TIMESTAMPTZ NOT NULL,
        error TEXT
      )
    `);
    await this.pool.query(`
      CREATE INDEX IF NOT EXISTS idx_db_benchmark_results_name_time
        ON db_benchmark_results (benchmark_name, executed_at DESC)
    `);
    await this.pool.query(`
      CREATE INDEX IF NOT EXISTS idx_db_benchmark_results_run
        ON db_benchmark_results (run_id)
    `);
  }

  /** Execute a single benchmark definition. */
  async executeBenchmark(
    client: PoolClient,
    def: BenchmarkDefinition,
  ): Promise<BenchmarkResult> {
    const executedAt = new Date().toISOString();
    const latencies: number[] = [];
    let rowsReturned = 0;
    let planSummary: PlanSummary = {
      nodeType: 'unknown',
      planRows: 0,
      actualRows: 0,
      actualTimeMs: 0,
      buffersHit: 0,
      buffersRead: 0,
      usesSeqScan: false,
      seqScanTables: [],
      indexNames: [],
    };
    let error: string | undefined;

    try {
      for (let i = 0; i < this.iterations; i++) {
        const explainSql = `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${def.sql}`;
        const start = performance.now();
        const res = await client.query(explainSql, def.params ?? []);
        const elapsed = performance.now() - start;
        latencies.push(elapsed);

        const { summary } = parseExplainPlan(res.rows as ExplainRow[]);
        planSummary = summary;
        rowsReturned = summary.actualRows;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }

    const sorted = [...latencies].sort((a, b) => a - b);
    const latencyMs = sorted.length > 0 ? median(sorted) : 0;

    return {
      benchmarkName: def.name,
      category: def.category,
      latencyMs,
      rowsReturned,
      planSummary,
      executedAt,
      error,
    };
  }

  /** Run the full benchmark suite and persist results. */
  async runBenchmarks(
    suite: BenchmarkDefinition[] = BENCHMARK_SUITE,
  ): Promise<BenchmarkRun> {
    await this.ensureTables();

    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = new Date().toISOString();
    const results: BenchmarkResult[] = [];

    const client = await this.pool.connect();
    try {
      for (const def of suite) {
        const result = await this.executeBenchmark(client, def);
        results.push(result);
      }
    } finally {
      client.release();
    }

    const finishedAt = new Date().toISOString();

    await this.pool.query(
      `INSERT INTO db_benchmark_runs (run_id, started_at, finished_at, environment, git_sha)
       VALUES ($1, $2, $3, $4, $5)`,
      [runId, startedAt, finishedAt, this.environment, this.gitSha ?? null],
    );

    for (const r of results) {
      await this.pool.query(
        `INSERT INTO db_benchmark_results
           (run_id, benchmark_name, category, latency_ms, rows_returned, plan_summary, executed_at, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          runId,
          r.benchmarkName,
          r.category,
          r.latencyMs,
          r.rowsReturned,
          JSON.stringify(r.planSummary),
          r.executedAt,
          r.error ?? null,
        ],
      );
    }

    return {
      runId,
      startedAt,
      finishedAt,
      environment: this.environment,
      gitSha: this.gitSha,
      results,
    };
  }

  /** Get the most recent run's results. */
  async getLatestResults(): Promise<BenchmarkRun | null> {
    await this.ensureTables();
    const runRes = await this.pool.query(
      `SELECT run_id, started_at, finished_at, environment, git_sha
       FROM db_benchmark_runs
       ORDER BY finished_at DESC
       LIMIT 1`,
    );
    if (runRes.rows.length === 0) return null;
    const run = runRes.rows[0];

    const resultsRes = await this.pool.query(
      `SELECT benchmark_name, category, latency_ms, rows_returned, plan_summary, executed_at, error
       FROM db_benchmark_results
       WHERE run_id = $1
       ORDER BY id ASC`,
      [run.run_id],
    );

    return {
      runId: run.run_id,
      startedAt: new Date(run.started_at).toISOString(),
      finishedAt: new Date(run.finished_at).toISOString(),
      environment: run.environment,
      gitSha: run.git_sha ?? undefined,
      results: resultsRes.rows.map((row) => ({
        benchmarkName: row.benchmark_name,
        category: row.category,
        latencyMs: Number(row.latency_ms),
        rowsReturned: Number(row.rows_returned),
        planSummary: row.plan_summary as PlanSummary,
        executedAt: new Date(row.executed_at).toISOString(),
        error: row.error ?? undefined,
      })),
    };
  }

  /** Get historical results for a benchmark, most recent first. */
  async getHistory(benchmarkName: string, limit = 20): Promise<HistoryEntry[]> {
    await this.ensureTables();
    const res = await this.pool.query(
      `SELECT run_id, executed_at, latency_ms, rows_returned, plan_summary
       FROM db_benchmark_results
       WHERE benchmark_name = $1
       ORDER BY executed_at DESC
       LIMIT $2`,
      [benchmarkName, limit],
    );
    return res.rows.map((row) => ({
      runId: row.run_id,
      executedAt: new Date(row.executed_at).toISOString(),
      latencyMs: Number(row.latency_ms),
      rowsReturned: Number(row.rows_returned),
      planSummary: row.plan_summary as PlanSummary,
    }));
  }

  /**
   * Compare the latest run against the previous run (baseline) and historical
   * median, flagging statistically significant regressions.
   */
  async getRegressions(runId?: string): Promise<Regression[]> {
    await this.ensureTables();

    let targetRunId = runId;
    if (!targetRunId) {
      const latest = await this.pool.query(
        `SELECT run_id FROM db_benchmark_runs ORDER BY finished_at DESC LIMIT 1`,
      );
      if (latest.rows.length === 0) return [];
      targetRunId = latest.rows[0].run_id;
    }

    const currentRes = await this.pool.query(
      `SELECT benchmark_name, latency_ms, plan_summary, executed_at
       FROM db_benchmark_results
       WHERE run_id = $1`,
      [targetRunId],
    );

    const regressions: Regression[] = [];

    for (const row of currentRes.rows) {
      const name: string = row.benchmark_name;
      const currentLatency = Number(row.latency_ms);
      const currentPlan = row.plan_summary as PlanSummary;

      const history = await this.getHistory(name, 20);
      // Exclude the current run from baseline calculations.
      const prior = history.filter((h) => h.runId !== targetRunId);
      if (prior.length === 0) continue;

      const baseline = prior[0];
      const historicalMedian = median(prior.map((h) => h.latencyMs));
      const def = BENCHMARK_SUITE.find((d) => d.name === name);
      const threshold = def?.regressionThreshold ?? DEFAULT_REGRESSION_THRESHOLD;

      const percentChange =
        baseline.latencyMs > 0
          ? (currentLatency - baseline.latencyMs) / baseline.latencyMs
          : 0;

      if (percentChange > threshold) {
        regressions.push({
          benchmarkName: name,
          baselineLatencyMs: baseline.latencyMs,
          currentLatencyMs: currentLatency,
          percentChange,
          reason: `Latency increased ${(percentChange * 100).toFixed(1)}% vs previous run (${baseline.latencyMs.toFixed(2)}ms -> ${currentLatency.toFixed(2)}ms)`,
          severity: percentChange > threshold * 2 ? 'critical' : 'warning',
          detectedAt: new Date(row.executed_at).toISOString(),
        });
      } else if (historicalMedian > 0 && currentLatency > historicalMedian * (1 + threshold)) {
        const change = (currentLatency - historicalMedian) / historicalMedian;
        regressions.push({
          benchmarkName: name,
          baselineLatencyMs: historicalMedian,
          currentLatencyMs: currentLatency,
          percentChange: change,
          reason: `Latency is ${(change * 100).toFixed(1)}% above historical median (${historicalMedian.toFixed(2)}ms)`,
          severity: change > threshold * 2 ? 'critical' : 'warning',
          detectedAt: new Date(row.executed_at).toISOString(),
        });
      }

      // New sequential scan on a large table is a regression even if latency is flat.
      if (currentPlan?.usesSeqScan && def?.largeTables?.length) {
        const newSeqTables = currentPlan.seqScanTables.filter(
          (t) => def.largeTables!.includes(t) && !baseline.planSummary?.seqScanTables?.includes(t),
        );
        if (newSeqTables.length > 0) {
          regressions.push({
            benchmarkName: name,
            baselineLatencyMs: baseline.latencyMs,
            currentLatencyMs: currentLatency,
            percentChange,
            reason: `New sequential scan detected on large table(s): ${newSeqTables.join(', ')}`,
            severity: 'critical',
            detectedAt: new Date(row.executed_at).toISOString(),
          });
        }
      }
    }

    return regressions;
  }

  /** Generate optimization suggestions from the latest run. */
  async getOptimizationSuggestions(runId?: string): Promise<OptimizationSuggestion[]> {
    await this.ensureTables();

    let targetRunId = runId;
    if (!targetRunId) {
      const latest = await this.pool.query(
        `SELECT run_id FROM db_benchmark_runs ORDER BY finished_at DESC LIMIT 1`,
      );
      if (latest.rows.length === 0) return [];
      targetRunId = latest.rows[0].run_id;
    }

    const currentRes = await this.pool.query(
      `SELECT benchmark_name, latency_ms, plan_summary
       FROM db_benchmark_results
       WHERE run_id = $1`,
      [targetRunId],
    );

    const suggestions: OptimizationSuggestion[] = [];

    for (const row of currentRes.rows) {
      const name: string = row.benchmark_name;
      const plan = row.plan_summary as PlanSummary;
      const def = BENCHMARK_SUITE.find((d) => d.name === name);

      if (plan?.usesSeqScan && def?.largeTables?.length) {
        const largeSeqTables = plan.seqScanTables.filter((t) => def.largeTables!.includes(t));
        if (largeSeqTables.length > 0) {
          suggestions.push({
            benchmarkName: name,
            type: 'seq_scan_large_table',
            message: `Sequential scan on large table(s): ${largeSeqTables.join(', ')}`,
            recommendation: `Consider adding an index supporting the predicate/order used by "${name}".`,
          });
        }
      }

      if (plan?.buffersRead && plan.buffersRead > 10_000) {
        suggestions.push({
          benchmarkName: name,
          type: 'high_buffer_reads',
          message: `High shared buffer reads (${plan.buffersRead})`,
          recommendation: `Increase cache hit ratio or add covering index for "${name}".`,
        });
      }

      if (name === 'schema_statistics_freshness') {
        suggestions.push({
          benchmarkName: name,
          type: 'stale_statistics',
          message: 'Review tables with stale or missing ANALYZE statistics',
          recommendation: 'Run ANALYZE (or autovacuum) on tables with outdated statistics.',
        });
      }

      if (def?.category === 'index' && Number(row.rows_returned) === 0) {
        suggestions.push({
          benchmarkName: name,
          type: 'missing_index',
          message: `Expected index not found for "${name}"`,
          recommendation: `Create the missing index referenced by "${name}".`,
        });
      }
    }

    return suggestions;
  }

  /** Close the underlying pool. */
  async close(): Promise<void> {
    await this.pool.end();
  }
}

/** Convenience factory using environment configuration. */
export function createDatabaseBenchmarkService(options?: {
  connectionString?: string;
  environment?: string;
  gitSha?: string;
  iterations?: number;
}): DatabaseBenchmarkService {
  return new DatabaseBenchmarkService(options);
}

/** CLI entrypoint for deployment scripts. */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? 'run';

  const service = createDatabaseBenchmarkService();

  try {
    if (command === 'run') {
      const run = await service.runBenchmarks();
      const regressions = await service.getRegressions(run.runId);
      const suggestions = await service.getOptimizationSuggestions(run.runId);

      console.log(
        JSON.stringify(
          {
            runId: run.runId,
            environment: run.environment,
            results: run.results.map((r) => ({
              name: r.benchmarkName,
              latencyMs: Number(r.latencyMs.toFixed(2)),
              rowsReturned: r.rowsReturned,
              usesSeqScan: r.planSummary.usesSeqScan,
              error: r.error,
            })),
            regressions,
            suggestions,
          },
          null,
          2,
        ),
      );

      if (regressions.some((r) => r.severity === 'critical')) {
        process.exitCode = 2;
      }
    } else if (command === 'latest') {
      const latest = await service.getLatestResults();
      console.log(JSON.stringify(latest, null, 2));
    } else if (command === 'regressions') {
      const regressions = await service.getRegressions();
      console.log(JSON.stringify(regressions, null, 2));
      if (regressions.some((r) => r.severity === 'critical')) {
        process.exitCode = 2;
      }
    } else if (command === 'history') {
      const name = args[1];
      const limit = args[2] ? Number(args[2]) : 20;
      if (!name) {
        console.error('Usage: history <benchmarkName> [limit]');
        process.exitCode = 1;
      } else {
        const history = await service.getHistory(name, limit);
        console.log(JSON.stringify(history, null, 2));
      }
    } else {
      console.error(`Unknown command: ${command}`);
      console.error('Commands: run | latest | regressions | history <name> [limit]');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('Database benchmark failed:', err);
    process.exitCode = 1;
  } finally {
    await service.close();
  }
}

function isInvokedDirectly(): boolean {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    const moduleUrl = new URL(import.meta.url);
    const entryUrl = new URL(`file://${entry}`);
    return moduleUrl.pathname === entryUrl.pathname;
  } catch {
    return false;
  }
}

if (isInvokedDirectly()) {
  void main();
}

export default DatabaseBenchmarkService;