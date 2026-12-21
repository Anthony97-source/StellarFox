-- Verification script for bets table indexes
-- Run with: psql -d your_database -f backend/scripts/verify-bets-indexes.sql

-- 1. List all indexes on bets table
SELECT
    indexname,
    indexdef
FROM pg_indexes
WHERE tablename = 'bets'
ORDER BY indexname;

-- 2. Verify bettor_address index usage
-- Query: Get all bets for a specific bettor
EXPLAIN ANALYZE
SELECT * FROM bets 
WHERE bettor_address = 'GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
LIMIT 100;

-- 3. Verify composite (market_id, claimed) index usage
-- Query: Get unclaimed bets for a specific market (used in claim/dispute operations)
EXPLAIN ANALYZE
SELECT * FROM bets 
WHERE market_id = 'market_123' 
  AND claimed = false;

-- 4. Verify composite index for counting unclaimed bets per market
EXPLAIN ANALYZE
SELECT market_id, COUNT(*) as unclaimed_count
FROM bets
WHERE claimed = false
GROUP BY market_id;

-- 5. Check index sizes and usage statistics
SELECT
    schemaname,
    tablename,
    indexname,
    pg_size_pretty(pg_relation_size(indexrelid)) as index_size,
    idx_scan as index_scans,
    idx_tup_read as tuples_read,
    idx_tup_fetch as tuples_fetched
FROM pg_stat_user_indexes
WHERE tablename = 'bets'
ORDER BY indexname;

-- ============================================================================
-- Benchmark framework checks (#534)
-- These queries are consumed by the database performance benchmarking service
-- (backend/src/services/benchmarkService.ts) on each deployment. Results are
-- persisted as benchmark snapshots and compared against the previous run to
-- detect regressions and generate optimization suggestions.
-- ============================================================================

-- 6. Index presence validation
-- The benchmark service asserts that every expected index exists before
-- running comparative measurements. A missing index is reported as a hard
-- regression (index_presence check) and triggers an optimization suggestion
-- to recreate it. Expected index names are matched against this result set.
SELECT
    indexname,
    indexdef,
    pg_size_pretty(pg_relation_size(indexrelid)) as index_size
FROM pg_indexes
WHERE tablename = 'bets'
ORDER BY indexname;

-- 7. Index usage counts (idx_scan) for regression detection
-- idx_scan is captured per index on every deployment. A sustained drop in
-- idx_scan for an index that previously served queries indicates a plan
-- regression (e.g. a new query shape or stale statistics causing a seq scan).
-- The service compares these counts against the stored baseline snapshot and
-- flags indexes whose scan count growth stalls while table reads grow.
SELECT
    schemaname,
    tablename,
    indexname,
    idx_scan,
    idx_tup_read,
    idx_tup_fetch,
    pg_size_pretty(pg_relation_size(indexrelid)) as index_size
FROM pg_stat_user_indexes
WHERE tablename = 'bets'
ORDER BY idx_scan ASC, indexname;

-- 8. Detection of unused indexes
-- Indexes with zero scans (or negligible scans relative to table size) are
-- candidates for removal. The benchmark service reports these as optimization
-- suggestions ("unused_index") with the estimated write-path savings from
-- dropping them. Note: stats are reset on server restart, so idx_scan = 0 is
-- only actionable when the stats reset timestamp predates the baseline.
SELECT
    i.schemaname,
    i.tablename,
    i.indexname,
    i.idx_scan,
    pg_size_pretty(pg_relation_size(i.indexrelid)) as index_size,
    s.stats_reset
FROM pg_stat_user_indexes i
JOIN pg_stat_database s ON s.datname = current_database()
WHERE i.tablename = 'bets'
  AND i.idx_scan = 0
ORDER BY pg_relation_size(i.indexrelid) DESC;

-- 9. Sequential scan detection on large tables (seq_scan vs idx_scan)
-- Compares sequential scans against index scans for the bets table and any
-- other large user tables. A rising seq_scan count (or a high seq_tup_read
-- relative to seq_scan) on a large table is flagged as a regression and
-- produces an optimization suggestion to add or adjust an index. The service
-- snapshots these counters per deployment and alerts when seq_scan growth
-- outpaces idx_scan growth between runs.
SELECT
    schemaname,
    relname as tablename,
    seq_scan,
    seq_tup_read,
    idx_scan,
    idx_tup_fetch,
    n_live_tup as live_tuples,
    pg_size_pretty(pg_relation_size(relid)) as table_size,
    CASE
        WHEN (seq_scan + COALESCE(idx_scan, 0)) = 0 THEN 0
        ELSE ROUND(
            (seq_scan::numeric / (seq_scan + COALESCE(idx_scan, 0))) * 100,
            2
        )
    END as seq_scan_pct
FROM pg_stat_user_tables
WHERE relname = 'bets'
   OR pg_relation_size(relid) > 1024 * 1024  -- tables larger than 1 MB
ORDER BY seq_scan DESC, seq_tup_read DESC;

-- 10. Index-to-table scan ratio summary for the bets table
-- Single-row summary consumed by the benchmark service to compute the
-- "index effectiveness" metric stored in each snapshot. A declining ratio
-- between deployments is treated as a regression signal.
SELECT
    t.relname as tablename,
    t.seq_scan,
    t.seq_tup_read,
    COALESCE(SUM(i.idx_scan), 0) as total_idx_scan,
    COALESCE(SUM(i.idx_tup_fetch), 0) as total_idx_tup_fetch,
    t.n_live_tup as live_tuples,
    CASE
        WHEN t.seq_scan = 0 THEN NULL
        ELSE ROUND(COALESCE(SUM(i.idx_scan), 0)::numeric / t.seq_scan, 2)
    END as idx_to_seq_ratio
FROM pg_stat_user_tables t
LEFT JOIN pg_stat_user_indexes i
    ON i.relid = t.relid
WHERE t.relname = 'bets'
GROUP BY t.relname, t.seq_scan, t.seq_tup_read, t.n_live_tup;
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>