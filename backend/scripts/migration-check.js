const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

// ---------------------------------------------------------------------------
// CLI flags
// ---------------------------------------------------------------------------
const ARGV = process.argv.slice(2);
const hasFlag = (name) => ARGV.includes(name);
const getFlagValue = (name) => {
  const prefix = `${name}=`;
  const hit = ARGV.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
};

const DRY_RUN = hasFlag('--dry-run');
const ROLLBACK = hasFlag('--rollback');
const PERF = hasFlag('--perf');
const STRICT = hasFlag('--strict') || process.env.MIGRATION_CHECK_STRICT === 'true';
const SNAPSHOT_PATH = getFlagValue('--snapshot');

// Performance regression threshold (percent) and representative queries.
const PERF_REGRESSION_THRESHOLD = Number(process.env.MIGRATION_PERF_THRESHOLD || 25);
const PERF_QUERIES = (process.env.MIGRATION_PERF_QUERIES || '')
  .split(';')
  .map((q) => q.trim())
  .filter(Boolean);

// Key tables whose row counts / checksums must be preserved (zero data loss).
const KEY_TABLES = (process.env.MIGRATION_KEY_TABLES || '')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);

// Columns/indexes that are allowed to be dropped (explicit opt-in).
const ALLOWED_BREAKING = (process.env.MIGRATION_ALLOW_BREAKING || '')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);

const failures = [];
const recordFailure = (msg) => {
  failures.push(msg);
  console.error(`❌ ${msg}`);
};

// ---------------------------------------------------------------------------
// Database helpers (lazy-loaded so the static scan works without `pg`)
// ---------------------------------------------------------------------------
let _pg = null;
const getPg = () => {
  if (!_pg) {
    // eslint-disable-next-line global-require
    _pg = require('pg');
  }
  return _pg;
};

const baseConnection = () => {
  const url = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;
  if (!url) return null;
  return url;
};

const withClient = async (connectionString, fn) => {
  const { Client } = getPg();
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
};

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

const disposableDbName = () =>
  `bankerchanger_migration_test_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;

const replaceDbName = (connectionString, dbName) => {
  const u = new URL(connectionString);
  u.pathname = `/${dbName}`;
  return u.toString();
};

const adminConnection = (connectionString) => {
  const u = new URL(connectionString);
  u.pathname = '/postgres';
  return u.toString();
};

// ---------------------------------------------------------------------------
// Migration loading
// ---------------------------------------------------------------------------
const loadMigrations = () => {
  const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.js'))
    .sort();
  return files.map((file) => {
    const full = path.join(MIGRATIONS_DIR, file);
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const mod = require(full);
    return {
      file,
      up: typeof mod.up === 'function' ? mod.up : null,
      down: typeof mod.down === 'function' ? mod.down : null,
      raw: fs.readFileSync(full, 'utf8'),
    };
  });
};

// ---------------------------------------------------------------------------
// Schema introspection
// ---------------------------------------------------------------------------
const introspectSchema = async (client) => {
  const columns = await client.query(`
    SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position
  `);
  const indexes = await client.query(`
    SELECT tablename AS table_name, indexname AS index_name, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public'
    ORDER BY tablename, indexname
  `);
  return {
    columns: columns.rows,
    indexes: indexes.rows,
  };
};

const diffSchemas = (before, after) => {
  const breaking = [];
  const colKey = (c) => `${c.table_name}.${c.column_name}`;
  const beforeCols = new Map(before.columns.map((c) => [colKey(c), c]));
  const afterCols = new Map(after.columns.map((c) => [colKey(c), c]));

  for (const [key, col] of beforeCols) {
    if (!afterCols.has(key)) {
      breaking.push(`column removed: ${key}`);
      continue;
    }
    const next = afterCols.get(key);
    if (col.data_type !== next.data_type) {
      breaking.push(`column type changed: ${key} (${col.data_type} -> ${next.data_type})`);
    }
    if (col.is_nullable === 'NO' && next.is_nullable === 'YES') {
      // relaxing nullability is safe; tightening is breaking
    } else if (col.is_nullable === 'YES' && next.is_nullable === 'NO') {
      breaking.push(`column tightened to NOT NULL: ${key}`);
    }
  }

  const idxKey = (i) => `${i.table_name}.${i.index_name}`;
  const afterIdx = new Set(after.indexes.map(idxKey));
  for (const idx of before.indexes) {
    if (!afterIdx.has(idxKey(idx))) {
      breaking.push(`index removed: ${idxKey(idx)}`);
    }
  }
  return breaking;
};

// ---------------------------------------------------------------------------
// Data integrity (zero data loss)
// ---------------------------------------------------------------------------
const tableFingerprint = async (client, table) => {
  const countRes = await client.query(`SELECT COUNT(*)::bigint AS c FROM ${quoteIdent(table)}`);
  const count = countRes.rows[0].c;
  // Deterministic checksum over all rows ordered by ctid-independent hash.
  const checksumRes = await client.query(
    `SELECT COALESCE(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS sum
     FROM ${quoteIdent(table)} t`
  );
  return { count: String(count), checksum: checksumRes.rows[0].sum };
};

const captureFingerprints = async (client) => {
  const out = {};
  for (const table of KEY_TABLES) {
    try {
      out[table] = await tableFingerprint(client, table);
    } catch (err) {
      out[table] = { error: err.message };
    }
  }
  return out;
};

// ---------------------------------------------------------------------------
// Performance assessment
// ---------------------------------------------------------------------------
const measureQueries = async (client) => {
  const results = {};
  for (const q of PERF_QUERIES) {
    try {
      const res = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${q}`);
      const plan = res.rows[0]['QUERY PLAN'][0];
      results[q] = {
        executionTime: plan['Execution Time'],
        planningTime: plan['Planning Time'],
      };
    } catch (err) {
      results[q] = { error: err.message };
    }
  }
  return results;
};

const comparePerf = (before, after) => {
  const regressions = [];
  for (const q of Object.keys(before)) {
    const b = before[q];
    const a = after[q];
    if (b.error || a.error) {
      if (!b.error && a.error) regressions.push(`query now fails: ${q} (${a.error})`);
      continue;
    }
    const delta = ((a.executionTime - b.executionTime) / Math.max(b.executionTime, 0.001)) * 100;
    if (delta > PERF_REGRESSION_THRESHOLD) {
      regressions.push(
        `query regressed ${delta.toFixed(1)}% (${b.executionTime.toFixed(2)}ms -> ${a.executionTime.toFixed(2)}ms): ${q}`
      );
    }
  }
  return regressions;
};

// ---------------------------------------------------------------------------
// Snapshot restore
// ---------------------------------------------------------------------------
const restoreSnapshot = async (dbConnectionString) => {
  if (!SNAPSHOT_PATH) return false;
  if (!fs.existsSync(SNAPSHOT_PATH)) {
    throw new Error(`Snapshot file not found: ${SNAPSHOT_PATH}`);
  }
  const isSql = SNAPSHOT_PATH.endsWith('.sql');
  if (isSql) {
    execFileSync('psql', [dbConnectionString, '-v', 'ON_ERROR_STOP=1', '-f', SNAPSHOT_PATH], {
      stdio: 'inherit',
    });
  } else {
    execFileSync('pg_restore', ['--no-owner', '--dbname', dbConnectionString, SNAPSHOT_PATH], {
      stdio: 'inherit',
    });
  }
  return true;
};

// ---------------------------------------------------------------------------
// Migration execution helpers
// ---------------------------------------------------------------------------
const runMigrationUp = async (client, migration) => {
  if (!migration.up) return;
  await migration.up(client);
};

const runMigrationDown = async (client, migration) => {
  if (!migration.down) return;
  await migration.down(client);
};

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
const runHarness = async () => {
  const base = baseConnection();
  if (!base) {
    console.log('ℹ️  No DATABASE_URL/TEST_DATABASE_URL set — skipping dynamic migration tests.');
    return;
  }

  const migrations = loadMigrations();
  const dbName = disposableDbName();
  const adminConn = adminConnection(base);
  const testConn = replaceDbName(base, dbName);

  let created = false;
  try {
    // 1. Create disposable database
    await withClient(adminConn, async (admin) => {
      await admin.query(`CREATE DATABASE ${quoteIdent(dbName)}`);
    });
    created = true;
    console.log(`🗄️  Created disposable database: ${dbName}`);

    // 2. Restore sanitized snapshot if provided
    const restored = await restoreSnapshot(testConn);
    if (restored) console.log(`📦 Restored snapshot: ${SNAPSHOT_PATH}`);

    await withClient(testConn, async (client) => {
      // 3. Dry-run: run each migration inside a transaction and roll back
      if (DRY_RUN) {
        console.log('\n🧪 Dry-run: executing migrations in rolled-back transactions...');
        for (const m of migrations) {
          await client.query('BEGIN');
          try {
            await runMigrationUp(client, m);
            console.log(`  ✅ ${m.file} (rolled back)`);
          } catch (err) {
            recordFailure(`dry-run failed for ${m.file}: ${err.message}`);
          } finally {
            await client.query('ROLLBACK').catch(() => {});
          }
        }
        return;
      }

      // Capture pre-migration state
      const schemaBefore = await introspectSchema(client);
      const fingerprintsBefore = KEY_TABLES.length ? await captureFingerprints(client) : null;
      const perfBefore = PERF && PERF_QUERIES.length ? await measureQueries(client) : null;

      // 4. Apply migrations
      console.log('\n🚀 Applying migrations...');
      for (const m of migrations) {
        try {
          await runMigrationUp(client, m);
          console.log(`  ✅ ${m.file}`);
        } catch (err) {
          recordFailure(`migration failed for ${m.file}: ${err.message}`);
          return;
        }
      }

      // 5. Backward-compatibility verification
      const schemaAfter = await introspectSchema(client);
      const breaking = diffSchemas(schemaBefore, schemaAfter)
        .filter((b) => !ALLOWED_BREAKING.some((allowed) => b.includes(allowed)));
      if (breaking.length) {
        for (const b of breaking) recordFailure(`breaking schema change: ${b}`);
      } else {
        console.log('✅ Backward-compatibility check passed.');
      }

      // 6. Zero-data-loss check
      if (fingerprintsBefore) {
        const fingerprintsAfter = await captureFingerprints(client);
        for (const table of KEY_TABLES) {
          const b = fingerprintsBefore[table];
          const a = fingerprintsAfter[table];
          if (b.error || a.error) {
            recordFailure(`data check error on ${table}: ${b.error || a.error}`);
            continue;
          }
          if (b.count !== a.count || b.checksum !== a.checksum) {
            recordFailure(
              `data loss/modification detected on ${table}: count ${b.count}->${a.count}, checksum changed=${b.checksum !== a.checksum}`
            );
          }
        }
        console.log('✅ Zero-data-loss check complete.');
      }

      // 7. Performance impact assessment
      if (perfBefore) {
        const perfAfter = await measureQueries(client);
        const regressions = comparePerf(perfBefore, perfAfter);
        if (regressions.length) {
          for (const r of regressions) recordFailure(`performance regression: ${r}`);
        } else {
          console.log('✅ Performance impact within threshold.');
        }
      }

      // 8. Rollback testing
      if (ROLLBACK) {
        console.log('\n↩️  Testing rollback (down migrations)...');
        for (const m of [...migrations].reverse()) {
          try {
            await runMigrationDown(client, m);
          } catch (err) {
            recordFailure(`rollback failed for ${m.file}: ${err.message}`);
          }
        }
        const schemaRolledBack = await introspectSchema(client);
        const rollbackDiff = diffSchemas(schemaBefore, schemaRolledBack);
        if (rollbackDiff.length) {
          for (const d of rollbackDiff) recordFailure(`rollback did not restore schema: ${d}`);
        } else {
          console.log('✅ Rollback restored schema to prior state.');
        }
      }
    });
  } finally {
    if (created) {
      try {
        await withClient(adminConn, async (admin) => {
          await admin.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [dbName]
          );
          await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(dbName)}`);
        });
        console.log(`🧹 Dropped disposable database: ${dbName}`);
      } catch (err) {
        console.error(`⚠️  Failed to drop disposable database ${dbName}: ${err.message}`);
      }
    }
  }
};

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
if (DRY_RUN) {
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
if (destructiveMigrations.length > 0 && STRICT) {
  console.error('\n❌ Strict mode enabled. Destructive operations not allowed.');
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

// Run the dynamic testing harness (dry-run, snapshot, compat, perf, rollback, data loss)
runHarness()
  .then(() => {
    if (failures.length > 0) {
      console.error(`\n❌ Migration validation failed with ${failures.length} issue(s).`);
      process.exit(1);
    }
    console.log('\n✅ Migration validation complete.');
  })
  .catch((err) => {
    console.error(`\n❌ Migration harness error: ${err.message}`);
    process.exit(1);
  });
