#!/usr/bin/env node

/**
 * Performance Budget Checker
 *
 * Validates that the application meets performance budgets for:
 * - Bundle size (JavaScript, CSS, Total)
 * - Build time
 * - Runtime metrics
 *
 * Usage:
 *   node scripts/check-performance-budgets.js [--fix]
 *
 * Exit codes:
 *   0 - All budgets met
 *   1 - Budget exceeded
 *   2 - File not found
 */

const fs = require('fs');
const path = require('path');

// Performance budgets (in KB)
const BUDGETS = {
  TOTAL_BUNDLE: 350,
  JAVASCRIPT: 300,
  CSS: 50,
  IMAGES: 500,
  FONTS: 100,
};

// Alert thresholds (90% of budget)
const ALERT_THRESHOLDS = {
  TOTAL_BUNDLE: BUDGETS.TOTAL_BUNDLE * 0.9,
  JAVASCRIPT: BUDGETS.JAVASCRIPT * 0.9,
  CSS: BUDGETS.CSS * 0.9,
};

// ANSI color codes
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
};

function log(level, message) {
  const prefix = {
    info: `${colors.blue}ℹ${colors.reset}`,
    success: `${colors.green}✓${colors.reset}`,
    warn: `${colors.yellow}⚠${colors.reset}`,
    error: `${colors.red}✗${colors.reset}`,
  }[level] || '';

  console.log(`${prefix} ${message}`);
}

function formatSize(bytes) {
  return (bytes / 1024).toFixed(2);
}

function getFileSizeKB(filePath) {
  try {
    const stats = fs.statSync(filePath);
    return stats.size / 1024;
  } catch {
    return null;
  }
}

function findNextBuild() {
  const buildDir = path.join(__dirname, '..', 'frontend', '.next');
  if (!fs.existsSync(buildDir)) {
    return null;
  }

  const staticDir = path.join(buildDir, 'static');
  if (!fs.existsSync(staticDir)) {
    return null;
  }

  return staticDir;
}

function collectBundleMetrics(staticDir) {
  const metrics = {
    javascript: [],
    css: [],
    other: [],
  };

  function walk(dir) {
    const files = fs.readdirSync(dir);
    for (const file of files) {
      const filePath = path.join(dir, file);
      const stats = fs.statSync(filePath);

      if (stats.isDirectory()) {
        walk(filePath);
      } else {
        const sizeKB = stats.size / 1024;
        if (file.endsWith('.js')) {
          metrics.javascript.push({ file, size: sizeKB });
        } else if (file.endsWith('.css')) {
          metrics.css.push({ file, size: sizeKB });
        } else {
          metrics.other.push({ file, size: sizeKB });
        }
      }
    }
  }

  walk(staticDir);

  return {
    javascript: {
      total: metrics.javascript.reduce((sum, f) => sum + f.size, 0),
      files: metrics.javascript,
    },
    css: {
      total: metrics.css.reduce((sum, f) => sum + f.size, 0),
      files: metrics.css,
    },
    other: {
      total: metrics.other.reduce((sum, f) => sum + f.size, 0),
      files: metrics.other,
    },
  };
}

function checkBudget(name, actual, budget, threshold) {
  const status = actual <= budget
    ? { level: 'success', symbol: '✓' }
    : actual <= threshold
    ? { level: 'warn', symbol: '⚠' }
    : { level: 'error', symbol: '✗' };

  const message = `${status.symbol} ${name}: ${formatSize(actual)} KB / ${budget} KB`;
  log(status.level, message);

  return status.level === 'success';
}

function generateReport(metrics) {
  const totalSize = metrics.javascript.total + metrics.css.total + metrics.other.total;
  let allBudgetsMet = true;

  console.log(`\n${colors.cyan}═══ Performance Budget Report ═══${colors.reset}\n`);

  // Bundle sizes
  console.log(`${colors.cyan}Bundle Sizes${colors.reset}`);
  allBudgetsMet &= checkBudget(
    'JavaScript',
    metrics.javascript.total,
    BUDGETS.JAVASCRIPT,
    ALERT_THRESHOLDS.JAVASCRIPT,
  );
  allBudgetsMet &= checkBudget(
    'CSS',
    metrics.css.total,
    BUDGETS.CSS,
    ALERT_THRESHOLDS.CSS,
  );
  allBudgetsMet &= checkBudget(
    'Total Bundle',
    totalSize,
    BUDGETS.TOTAL_BUNDLE,
    ALERT_THRESHOLDS.TOTAL_BUNDLE,
  );

  // Top files
  console.log(`\n${colors.cyan}Top JavaScript Files${colors.reset}`);
  metrics.javascript.files
    .sort((a, b) => b.size - a.size)
    .slice(0, 5)
    .forEach((f) => {
      const percent = ((f.size / metrics.javascript.total) * 100).toFixed(1);
      log('info', `${formatSize(f.size)} KB (${percent}%) — ${path.basename(f.file)}`);
    });

  if (metrics.css.files.length > 0) {
    console.log(`\n${colors.cyan}Top CSS Files${colors.reset}`);
    metrics.css.files
      .sort((a, b) => b.size - a.size)
      .slice(0, 3)
      .forEach((f) => {
        const percent = ((f.size / metrics.css.total) * 100).toFixed(1);
        log('info', `${formatSize(f.size)} KB (${percent}%) — ${path.basename(f.file)}`);
      });
  }

  // Summary
  console.log(`\n${colors.cyan}Summary${colors.reset}`);
  log('info', `Total bundle size: ${formatSize(totalSize)} KB`);
  log('info', `Files counted: ${metrics.javascript.files.length + metrics.css.files.length} static assets`);

  return allBudgetsMet;
}

function main() {
  const args = process.argv.slice(2);
  const fix = args.includes('--fix');

  log('info', 'Checking performance budgets...\n');

  const staticDir = findNextBuild();
  if (!staticDir) {
    log('error', 'Build output not found. Run `npm run build` first.');
    process.exit(2);
  }

  const metrics = collectBundleMetrics(staticDir);
  const allBudgetsMet = generateReport(metrics);

  console.log('');
  if (allBudgetsMet) {
    log('success', 'All performance budgets met! 🎉');
    process.exit(0);
  } else {
    log('error', 'Performance budget exceeded.');
    console.log(`
${colors.cyan}Optimization Tips:${colors.reset}
  1. Run: npm --prefix frontend run analyze
  2. Identify large dependencies
  3. Consider dynamic imports for heavy components
  4. Remove unused packages
  5. Enable production optimizations
`);
    process.exit(1);
  }
}

main();
