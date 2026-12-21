const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

// List of destructive operations to check for (case-insensitive, regexes)
const DESTRUCTIVE_PATTERNS = [
  /\bDROP\s+(?:COLUMN|TABLE|INDEX|VIEW|FUNCTION|SCHEMA|TYPE|SEQUENCE)\b/i,
  /\bTRUNCATE\b/i,
  /\bALTER\s+TABLE\s+\S+\s+DROP\s+(?:COLUMN|CONSTRAINT)\b/i,
  /\bALTER\s+(?:COLUMN|TABLE)\s+\S+\s+(?:DROP|RENAME|SET\s+NOT\s+NULL|DROP\s+NOT\s+NULL|SET\s+DATA\s+TYPE)\b/i,
];

// Patterns that break the previous schema version when applied during the
// expand phase of a blue-green / canary deployment (old code still running).
const EXPAND_INCOMPATIBLE_PATTERNS = [
  {
    pattern: /\bADD\s+COLUMN\s+\S+\s+[^;]*\bNOT\s+NULL\b(?![^;]*\bDEFAULT\b)/i,
    reason: 'ADD COLUMN ... NOT NULL without DEFAULT breaks inserts from the previous version',
  },
  {
    pattern: /\bALTER\s+COLUMN\s+\S+\s+SET\s+NOT\s+NULL\b/i,
    reason: 'SET NOT NULL breaks inserts from the previous version',
  },
  {
    pattern: /\bRENAME\s+(?:COLUMN|TO)\b/i,
    reason: 'Column/table renames break the previous version (use expand/contract instead)',
  },
  {
    pattern: /\bALTER\s+TABLE\s+\S+\s+RENAME\s+(?:COLUMN\s+\S+\s+)?TO\b/i,
    reason: 'Table renames break the previous version (use expand/contract instead)',
  },
  {
    pattern: /\bALTER\s+(?:COLUMN|TABLE)\s+\S+\s+SET\s+DATA\s+TYPE\b/i,
    reason: 'Changing a column data type breaks the previous version',
  },
];

const MIGRATION_FILES = fs.readdirSync(MIGRATIONS_DIR)
  .filter(f => f.endsWith('.js'))
  .sort();

// Parse --phase=expand|contract (used by deploy.sh)
function parsePhase(argv) {
  for (const arg of argv) {
    const m = /^--phase=(.+)$/.exec(arg);
    if (m) {
      const phase = m[1].toLowerCase();
      if (phase !== 'expand' && phase !== 'contract') {
        console.error(`❌ Invalid --phase value "${m[1]}". Expected "expand" or "contract".`);
        process.exit(1);
      }
      return phase;
    }
  }
  return null;
}

const phase = parsePhase(process.argv);

console.log('🔍 Checking migrations for destructive operations...');

const destructiveMigrations = [];
const destructiveOperations = [];
const expandIncompatible = [];
const expandMigrations = [];
const contractMigrations = [];

for (const file of MIGRATION_FILES) {
  const filePath = path.join(MIGRATIONS_DIR, file);
  const content = fs.readFileSync(filePath, 'utf8');

  const matches = [];
  for (const pattern of DESTRUCTIVE_PATTERNS) {
    const regex = new RegExp(pattern.source, 'gi');
    let match;
    while ((match = regex.exec(content)) !== null) {
      matches.push(match[0]);
    }
  }

  if (matches.length > 0) {
    destructiveMigrations.push(file);
    destructiveOperations.push({ file, matches });
    contractMigrations.push(file);
  } else {
    expandMigrations.push(file);
  }

  // Validate expand-phase safety: additive migrations must not break the
  // previous schema version while the old environment is still serving.
  const violations = [];
  for (const { pattern, reason } of EXPAND_INCOMPATIBLE_PATTERNS) {
    const regex = new RegExp(pattern.source, 'gi');
    let match;
    while ((match = regex.exec(content)) !== null) {
      violations.push({ match: match[0], reason });
    }
  }
  if (violations.length > 0) {
    expandIncompatible.push({ file, violations });
  }
}

if (destructiveMigrations.length > 0) {
  console.error('\n❌ Found potentially destructive operations in:');
  for (const op of destructiveOperations) {
    console.error(`\n📄 ${op.file}`);
    for (const match of op.matches) {
      console.error(`   ⚠️ ${match}`);
    }
  }
} else {
  console.log('\n✅ No destructive operations detected!');
}

if (expandIncompatible.length > 0) {
  console.error('\n❌ Found expand-phase incompatible operations (break previous schema version):');
  for (const op of expandIncompatible) {
    console.error(`\n📄 ${op.file}`);
    for (const v of op.violations) {
      console.error(`   ⚠️ ${v.match} — ${v.reason}`);
    }
  }
} else {
  console.log('✅ All migrations are expand-safe (backward compatible with previous schema).');
}

// Dry run support: if --dry-run flag is passed, show what migrations would run
if (process.argv.includes('--dry-run')) {
  console.log('\n📋 Migration dry run plan:');
  for (const file of MIGRATION_FILES) {
    console.log(`  → ${file}`);
  }
}

// Phase summary for blue-green / canary deploys
if (phase) {
  console.log(`\n📦 Migration phase: ${phase}`);
  if (phase === 'expand') {
    console.log(`  Expand migrations (${expandMigrations.length}):`);
    for (const file of expandMigrations) {
      console.log(`    → ${file}`);
    }
    console.log(`  Contract migrations deferred (${contractMigrations.length}):`);
    for (const file of contractMigrations) {
      console.log(`    ⏸ ${file}`);
    }
  } else {
    console.log(`  Contract migrations (${contractMigrations.length}):`);
    for (const file of contractMigrations) {
      console.log(`    → ${file}`);
    }
  }
}

// Fail if destructive operations found and we're in strict mode
const isStrict = process.env.MIGRATION_CHECK_STRICT === 'true';
const oldEnvDrained = process.env.BLUE_GREEN_OLD_ENV_DRAINED === 'true';

if (destructiveMigrations.length > 0 && isStrict) {
  if (phase === 'expand') {
    console.error('\n❌ Strict mode: contract (destructive) migrations are not allowed during the expand phase.');
    console.error('   Run them in the contract phase after the old environment is drained.');
    process.exit(1);
  }
  if (phase === 'contract' && !oldEnvDrained) {
    console.error('\n❌ Strict mode: contract migrations require the old environment to be drained first.');
    console.error('   Set BLUE_GREEN_OLD_ENV_DRAINED=true once traffic has fully switched.');
    process.exit(1);
  }
  if (!phase) {
    console.error('\n❌ Strict mode enabled. Destructive operations not allowed.');
    process.exit(1);
  }
}

if (expandIncompatible.length > 0 && isStrict && phase !== 'contract') {
  console.error('\n❌ Strict mode: expand migrations must remain backward compatible with the previous schema version.');
  process.exit(1);
}
