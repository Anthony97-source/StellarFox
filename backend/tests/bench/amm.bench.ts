/**
 * AMM Service benchmarks.
 * Tests the pure synchronous checkSlippage function only —
 * no DB, no Redis, no network required.
 */

import * as path from 'path';
import { bench, runSuite } from './runner';
import { checkSlippage } from '../../src/services/AMMService';

// ---------------------------------------------------------------------------
// Benchmarks
// ---------------------------------------------------------------------------

bench('checkSlippage — within tolerance', () => {
  checkSlippage(2.0, 1.95, 0.05); // 2.5% slippage, 5% tolerance → accepted
}, { iterations: 1000 });

bench('checkSlippage — exceeds tolerance', () => {
  checkSlippage(2.0, 1.4, 0.05); // 30% slippage, 5% tolerance → rejected
}, { iterations: 1000 });

bench('checkSlippage — exact boundary', () => {
  checkSlippage(2.0, 1.9, 0.05); // 5% slippage, 5% tolerance → exactly on boundary
}, { iterations: 1000 });

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

runSuite('amm', path.join(__dirname, '../../bench-results'));
