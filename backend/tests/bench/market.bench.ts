/**
 * Market Service benchmarks.
 * Tests validateStatusTransition (pure sync) and the core BigInt
 * parimutuel odds arithmetic (inlined to avoid DB calls).
 */

import * as path from 'path';
import { bench, runSuite } from './runner';
import { validateStatusTransition } from '../../src/services/MarketService';

// ---------------------------------------------------------------------------
// Inline pure BigInt odds calculation — mirrors the logic inside
// calculateOdds() in MarketService without hitting the database.
// ---------------------------------------------------------------------------

function calcOddsInMemory(
  pool_a: bigint,
  pool_b: bigint,
  pool_draw: bigint,
): { fighterA: number; fighterB: number; draw: number } {
  const total_pool = pool_a + pool_b + pool_draw;

  if (total_pool === 0n) {
    return { fighterA: 0, fighterB: 0, draw: 0 };
  }

  const fighterA = pool_a === 0n ? 0 : Number((total_pool * 100n) / pool_a) / 100;
  const fighterB = pool_b === 0n ? 0 : Number((total_pool * 100n) / pool_b) / 100;
  const draw = pool_draw === 0n ? 0 : Number((total_pool * 100n) / pool_draw) / 100;

  return {
    fighterA: Math.round(fighterA * 100) / 100,
    fighterB: Math.round(fighterB * 100) / 100,
    draw: Math.round(draw * 100) / 100,
  };
}

// ---------------------------------------------------------------------------
// Benchmarks: validateStatusTransition
// ---------------------------------------------------------------------------

bench('validateStatusTransition — valid transition (open→locked)', () => {
  validateStatusTransition('open', 'locked');
}, { iterations: 1000 });

bench('validateStatusTransition — invalid transition (resolved→open) — expect throw', () => {
  try {
    validateStatusTransition('resolved', 'open');
  } catch {
    // expected — we're measuring the throw path, not asserting correctness
  }
}, { iterations: 1000 });

// ---------------------------------------------------------------------------
// Benchmarks: calculateOdds pure BigInt arithmetic
// ---------------------------------------------------------------------------

bench('calculateOdds — equal pools', () => {
  calcOddsInMemory(1_000_000n, 1_000_000n, 1_000_000n);
}, { iterations: 5000 });

bench('calculateOdds — zero pool_a', () => {
  calcOddsInMemory(0n, 2_000_000n, 1_000_000n);
}, { iterations: 5000 });

bench('calculateOdds — dominant pool', () => {
  calcOddsInMemory(9_000_000n, 500_000n, 500_000n);
}, { iterations: 5000 });

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

runSuite('market', path.join(__dirname, '../../bench-results'));
