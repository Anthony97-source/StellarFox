-- Test queries to demonstrate index usage
-- Run these with EXPLAIN ANALYZE to see execution plans

-- ============================================================================
-- Query 1: Portfolio Query - Uses bets_bettor_address_idx
-- ============================================================================
-- Use case: GET /bets/:address endpoint, user portfolio page
-- Expected: Index Scan using bets_bettor_address_idx

EXPLAIN (ANALYZE, BUFFERS)
SELECT 
    b.id,
    b.market_id,
    b.side,
    b.amount,
    b.placed_at,
    b.claimed,
    b.payout,
    m.fighter_a,
    m.fighter_b,
    m.status,
    m.outcome
FROM bets b
JOIN markets m ON b.market_id = m.market_id
WHERE b.bettor_address = 'GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
ORDER BY b.placed_at DESC
LIMIT 50;

-- ============================================================================
-- Query 2: Unclaimed Bets for Market - Uses bets_market_id_claimed_idx (NEW)
-- ============================================================================
-- Use case: Claim processing, dispute validation, payout calculations
-- Expected: Index Scan using bets_market_id_claimed_idx

EXPLAIN (ANALYZE, BUFFERS)
SELECT 
    bettor_address,
    side,
    amount,
    placed_at
FROM bets
WHERE market_id = 'market_123'
  AND claimed = false;

-- ============================================================================
-- Query 3: Count Unclaimed Bets - Uses bets_market_id_claimed_idx (NEW)
-- ============================================================================
-- Use case: Validation before market resolution
-- Expected: Index Only Scan using bets_market_id_claimed_idx

EXPLAIN (ANALYZE, BUFFERS)
SELECT COUNT(*) as unclaimed_count
FROM bets
WHERE market_id = 'market_123'
  AND claimed = false;

-- ============================================================================
-- Query 4: Unclaimed Bets by Side - Uses bets_market_id_claimed_idx (NEW)
-- ============================================================================
-- Use case: Calculating potential payouts per side
-- Expected: Index Scan using bets_market_id_claimed_idx

EXPLAIN (ANALYZE, BUFFERS)
SELECT 
    side,
    COUNT(*) as bet_count,
    SUM(amount) as total_amount
FROM bets
WHERE market_id = 'market_123'
  AND claimed = false
GROUP BY side;

-- ============================================================================
-- Query 5: Recent Unclaimed Bets - Uses bets_market_id_claimed_idx (NEW)
-- ============================================================================
-- Use case: Admin dashboard, dispute investigation
-- Expected: Index Scan using bets_market_id_claimed_idx

EXPLAIN (ANALYZE, BUFFERS)
SELECT 
    b.bettor_address,
    b.side,
    b.amount,
    b.placed_at,
    b.tx_hash
FROM bets b
WHERE b.market_id = 'market_123'
  AND b.claimed = false
ORDER BY b.placed_at DESC;

-- ============================================================================
-- Query 6: User's Unclaimed Bets - Uses multiple indexes
-- ============================================================================
-- Use case: "My Pending Claims" page
-- Expected: May use bets_bettor_address_idx or bitmap index scan

EXPLAIN (ANALYZE, BUFFERS)
SELECT 
    b.market_id,
    m.fighter_a,
    m.fighter_b,
    b.side,
    b.amount,
    b.placed_at,
    m.status,
    m.outcome
FROM bets b
JOIN markets m ON b.market_id = m.market_id
WHERE b.bettor_address = 'GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
  AND b.claimed = false
ORDER BY b.placed_at DESC;

-- ============================================================================
-- Performance Comparison: Before vs After
-- ============================================================================
-- Run these on a table with 100k+ rows to see the difference

-- Query that benefits from composite index
EXPLAIN (ANALYZE, BUFFERS, TIMING)
SELECT * FROM bets
WHERE market_id = 'market_123' AND claimed = false;

-- Note the execution time and compare with:
-- Before: Seq Scan on bets (10-500ms depending on table size)
-- After: Index Scan using bets_market_id_claimed_idx (1-10ms)

-- ============================================================================
-- BENCHMARK QUERY DEFINITIONS
-- ============================================================================
-- The queries below are the canonical benchmark suite executed by
-- backend/src/services/databaseBenchmark.service.ts.
--
-- Each query is preceded by a comment naming the benchmark key used by the
-- service (e.g. `benchmarkKey: portfolio_lookup`). The service looks up the
-- query by that key, binds the parameters, and records execution time,
-- planning time, and buffer usage over time to detect regressions.
--
-- Parameters are written as $1, $2, ... placeholders. When running these
-- manually with EXPLAIN (ANALYZE, BUFFERS), substitute the documented
-- literal values below (or use PREPARE / EXECUTE).
--
-- Documented literal substitutions used by the benchmark harness:
--   $1 -> bettor address   : 'GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
--   $2 -> market id        : 'market_123'
--   $3 -> search term      : 'fight'
--   $4 -> snapshot start   : '2024-01-01T00:00:00Z'
--   $5 -> snapshot end     : '2024-12-31T23:59:59Z'
--   $6 -> row limit        : 50
-- ============================================================================

-- ----------------------------------------------------------------------------
-- benchmarkKey: portfolio_lookup
-- Use case: GET /bets/:address (user portfolio page)
-- Params: $1 = bettor address, $2 = row limit
-- Expected: Index Scan using bets_bettor_address_idx
-- ----------------------------------------------------------------------------
SELECT
    b.id,
    b.market_id,
    b.side,
    b.amount,
    b.placed_at,
    b.claimed,
    b.payout,
    m.fighter_a,
    m.fighter_b,
    m.status,
    m.outcome
FROM bets b
JOIN markets m ON b.market_id = m.market_id
WHERE b.bettor_address = $1
ORDER BY b.placed_at DESC
LIMIT $2;

-- ----------------------------------------------------------------------------
-- benchmarkKey: unclaimed_bets_by_market
-- Use case: Claim processing, dispute validation, payout calculations
-- Params: $1 = market id
-- Expected: Index Scan using bets_market_id_claimed_idx
-- ----------------------------------------------------------------------------
SELECT
    bettor_address,
    side,
    amount,
    placed_at
FROM bets
WHERE market_id = $1
  AND claimed = false;

-- ----------------------------------------------------------------------------
-- benchmarkKey: unclaimed_bet_count
-- Use case: Validation before market resolution
-- Params: $1 = market id
-- Expected: Index Only Scan using bets_market_id_claimed_idx
-- ----------------------------------------------------------------------------
SELECT COUNT(*) AS unclaimed_count
FROM bets
WHERE market_id = $1
  AND claimed = false;

-- ----------------------------------------------------------------------------
-- benchmarkKey: market_search
-- Use case: Market discovery / search endpoint
-- Params: $1 = search term, $2 = row limit
-- Expected: Index Scan on markets (status / search index) with LIMIT
-- ----------------------------------------------------------------------------
SELECT
    m.market_id,
    m.fighter_a,
    m.fighter_b,
    m.status,
    m.outcome
FROM markets m
WHERE m.fighter_a ILIKE '%' || $1 || '%'
   OR m.fighter_b ILIKE '%' || $1 || '%'
ORDER BY m.market_id DESC
LIMIT $2;

-- ----------------------------------------------------------------------------
-- benchmarkKey: probability_snapshot_range
-- Use case: Probability history chart / time-series range query
-- Params: $1 = snapshot start (timestamptz), $2 = snapshot end (timestamptz)
-- Expected: Index Scan using probability_snapshots_market_id_recorded_at_idx
-- ----------------------------------------------------------------------------
SELECT
    ps.market_id,
    ps.probability_a,
    ps.probability_b,
    ps.recorded_at
FROM probability_snapshots ps
WHERE ps.recorded_at >= $1
  AND ps.recorded_at < $2
ORDER BY ps.recorded_at ASC;

-- ============================================================================
-- End of benchmark query definitions
-- ============================================================================
