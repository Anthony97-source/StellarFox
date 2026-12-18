/**
 * Benchmark entry point — runs all suites in sequence.
 *
 * Usage:
 *   npx ts-node --transpile-only tests/bench/index.ts
 *
 * To run a single suite:
 *   npx ts-node --transpile-only tests/bench/amm.bench.ts
 *   npx ts-node --transpile-only tests/bench/market.bench.ts
 *   npx ts-node --transpile-only tests/bench/engagement.bench.ts
 */

import './amm.bench';
import './market.bench';
import './engagement.bench';
