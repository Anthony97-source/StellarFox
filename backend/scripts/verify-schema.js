const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'drizzle.config.ts');
const CONFIG_JS_PATH = path.join(__dirname, '..', 'drizzle.config.js');

// Try to load config
let config;
try {
  // If we have a ts file, use simple regex to get schema path (avoids ts-node dependency)
  if (fs.existsSync(CONFIG_PATH)) {
    const configContent = fs.readFileSync(CONFIG_PATH, 'utf8');
    const schemaMatch = configContent.match(/schema:\s*['"](.*?)['"]/);
    if (schemaMatch) {
      config = { schema: schemaMatch[1] };
    }
  } else if (fs.existsSync(CONFIG_JS_PATH)) {
    config = require(CONFIG_JS_PATH);
  }
} catch (err) {
  console.error('❌ Error loading Drizzle config:', err);
  process.exit(1);
}

if (!config || !config.schema) {
  console.error('❌ Could not find schema path in Drizzle config');
  process.exit(1);
}

const schemaPath = path.resolve(path.dirname(CONFIG_PATH), config.schema);
if (!fs.existsSync(schemaPath)) {
  console.error(`❌ Schema file does not exist at: ${schemaPath}`);
  process.exit(1);
}

console.log(`✅ Schema path is valid: ${schemaPath}`);

// ---------------------------------------------------------------------------
// Migration validation (#532)
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    compare: false,
    snapshot: false,
    snapshotFile: null,
    backwardCompatible: false,
    database: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--compare') {
      args.compare = true;
    } else if (arg === '--snapshot') {
      args.snapshot = true;
      // Optional positional file argument
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        args.snapshotFile = argv[++i];
      }
    } else if (arg === '--backward-compatible') {
      args.backwardCompatible = true;
    } else if (arg === '--database') {
      args.database = argv[++i];
    } else if (arg.startsWith('--database=')) {
      args.database = arg.slice('--database='.length);
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    }
  }

  return args;
}

function printHelp() {
  console.log(`
Usage: node verify-schema.js [options]

Options:
  --compare                Compare the live database schema against the Drizzle schema
  --snapshot [file]        Dump the live database schema to a JSON file (default: schema-snapshot.json)
  --backward-compatible    Fail if the live schema is missing columns/indexes required by the Drizzle schema
  --database <url>         Override the database connection string (default: DATABASE_URL env var)
  -h, --help               Show this help message
`);
}

// Load the Drizzle schema definitions from the schema file.
// Supports both a single schema file and a directory of schema files.
function loadDrizzleSchema() {
  const stat = fs.statSync(schemaPath);
  const files = [];

  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(schemaPath)) {
      if (/\.(js|ts)$/.test(entry) && !entry.endsWith('.d.ts')) {
        files.push(path.join(schemaPath, entry));
      }
    }
  } else {
    files.push(schemaPath);
  }

  const tables = {};

  for (const file of files) {
    let mod;
    try {
      // Prefer compiled JS; fall back to requiring the file directly.
      const jsCandidate = file.replace(/\.ts$/, '.js');
      if (file.endsWith('.ts') && fs.existsSync(jsCandidate)) {
        mod = require(jsCandidate);
      } else {
        mod = require(file);
      }
    } catch (err) {
      console.warn(`⚠️  Could not load schema file ${file}: ${err.message}`);
      continue;
    }

    collectTables(mod, tables);
  }

  return tables;
}

// Recursively collect Drizzle table definitions from a module's exports.
function collectTables(mod, tables) {
  if (!mod || typeof mod !== 'object') return;

  for (const value of Object.values(mod)) {
    if (!value || typeof value !== 'object') continue;

    // Drizzle table objects expose a Symbol-keyed table metadata.
    const tableMeta = getDrizzleTableMeta(value);
    if (tableMeta) {
      const name = tableMeta.name;
      if (!name) continue;

      const columns = {};
      for (const [colName, col] of Object.entries(tableMeta.columns || {})) {
        columns[colName] = {
          name: col.name || colName,
          type: col.getSQLType ? col.getSQLType() : col.dataType || 'unknown',
          notNull: Boolean(col.notNull),
          primaryKey: Boolean(col.primary),
          unique: Boolean(col.isUnique),
          hasDefault: col.hasDefault !== undefined ? Boolean(col.hasDefault) : Boolean(col.default),
        };
      }

      tables[name] = {
        name,
        columns,
        indexes: extractIndexes(value, tableMeta),
      };
    } else if (typeof value === 'object') {
      // Nested namespace exports (e.g. export * as schema)
      collectTables(value, tables);
    }
  }
}

function getDrizzleTableMeta(table) {
  if (!table || typeof table !== 'object') return null;

  // Drizzle stores metadata under a well-known symbol.
  const symbols = Object.getOwnPropertySymbols(table);
  for (const sym of symbols) {
    if (sym.description === 'drizzle:Name' || sym.toString().includes('drizzle:Name')) {
      const name = table[sym];
      const columnsSym = symbols.find(
        (s) => s.description === 'drizzle:Columns' || s.toString().includes('drizzle:Columns')
      );
      const columns = columnsSym ? table[columnsSym] : {};
      return { name, columns };
    }
  }

  // Fallback: some versions expose a plain metadata property.
  if (table[Symbol.for('drizzle:Name')]) {
    return {
      name: table[Symbol.for('drizzle:Name')],
      columns: table[Symbol.for('drizzle:Columns')] || {},
    };
  }

  return null;
}

function extractIndexes(table, tableMeta) {
  const indexes = [];
  const symbols = Object.getOwnPropertySymbols(table);

  const indexSym = symbols.find(
    (s) => s.description === 'drizzle:Indexes' || s.toString().includes('drizzle:Indexes')
  );

  if (indexSym && Array.isArray(table[indexSym])) {
    for (const idx of table[indexSym]) {
      if (!idx) continue;
      const config = idx.config || idx;
      indexes.push({
        name: config.name || idx.name || 'unnamed',
        columns: (config.columns || []).map((c) => (c && c.name) || String(c)),
        unique: Boolean(config.unique),
      });
    }
  }

  return indexes;
}

// Introspect the live database schema using information_schema.
async function introspectDatabase(client) {
  const tables = {};

  const tableResult = await client.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);

  for (const row of tableResult.rows) {
    const tableName = row.table_name;

    const colResult = await client.query(
      `
      SELECT column_name, data_type, udt_name, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position
      `,
      [tableName]
    );

    const columns = {};
    for (const col of colResult.rows) {
      columns[col.column_name] = {
        name: col.column_name,
        type: col.data_type === 'USER-DEFINED' ? col.udt_name : col.data_type,
        notNull: col.is_nullable === 'NO',
        hasDefault: col.column_default !== null,
      };
    }

    const idxResult = await client.query(
      `
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = $1
      ORDER BY indexname
      `,
      [tableName]
    );

    const indexes = idxResult.rows.map((idx) => ({
      name: idx.indexname,
      definition: idx.indexdef,
    }));

    tables[tableName] = { name: tableName, columns, indexes };
  }

  return tables;
}

function normalizeType(type) {
  if (!type) return 'unknown';
  const t = String(type).toLowerCase().trim();
  const map = {
    'character varying': 'varchar',
    varchar: 'varchar',
    'timestamp without time zone': 'timestamp',
    'timestamp with time zone': 'timestamptz',
    'double precision': 'double precision',
    integer: 'integer',
    int4: 'integer',
    bigint: 'bigint',
    int8: 'bigint',
    boolean: 'boolean',
    bool: 'boolean',
    text: 'text',
    uuid: 'uuid',
    jsonb: 'jsonb',
    json: 'json',
    numeric: 'numeric',
    date: 'date',
    serial: 'integer',
    bigserial: 'bigint',
  };
  return map[t] || t;
}

function compareSchemas(drizzleTables, liveTables) {
  const issues = {
    missingTables: [],
    extraTables: [],
    missingColumns: [],
    extraColumns: [],
    typeMismatches: [],
    nullabilityMismatches: [],
    missingIndexes: [],
  };

  const drizzleNames = new Set(Object.keys(drizzleTables));
  const liveNames = new Set(Object.keys(liveTables));

  for (const name of drizzleNames) {
    if (!liveNames.has(name)) {
      issues.missingTables.push(name);
    }
  }

  for (const name of liveNames) {
    if (!drizzleNames.has(name)) {
      issues.extraTables.push(name);
    }
  }

  for (const tableName of drizzleNames) {
    if (!liveNames.has(tableName)) continue;

    const drizzleTable = drizzleTables[tableName];
    const liveTable = liveTables[tableName];

    const drizzleCols = new Set(Object.keys(drizzleTable.columns));
    const liveCols = new Set(Object.keys(liveTable.columns));

    for (const colName of drizzleCols) {
      if (!liveCols.has(colName)) {
        issues.missingColumns.push({ table: tableName, column: colName });
        continue;
      }

      const dCol = drizzleTable.columns[colName];
      const lCol = liveTable.columns[colName];

      const dType = normalizeType(dCol.type);
      const lType = normalizeType(lCol.type);

      if (dType !== lType) {
        issues.typeMismatches.push({
          table: tableName,
          column: colName,
          expected: dCol.type,
          actual: lCol.type,
        });
      }

      if (Boolean(dCol.notNull) !== Boolean(lCol.notNull)) {
        issues.nullabilityMismatches.push({
          table: tableName,
          column: colName,
          expected: dCol.notNull ? 'NOT NULL' : 'NULL',
          actual: lCol.notNull ? 'NOT NULL' : 'NULL',
        });
      }
    }

    for (const colName of liveCols) {
      if (!drizzleCols.has(colName)) {
        issues.extraColumns.push({ table: tableName, column: colName });
      }
    }

    // Index comparison: check that every Drizzle index exists in the live schema.
    const liveIndexNames = new Set(liveTable.indexes.map((i) => i.name));
    for (const idx of drizzleTable.indexes) {
      if (!liveIndexNames.has(idx.name)) {
        issues.missingIndexes.push({ table: tableName, index: idx.name });
      }
    }
  }

  return issues;
}

function hasIssues(issues) {
  return (
    issues.missingTables.length > 0 ||
    issues.extraTables.length > 0 ||
    issues.missingColumns.length > 0 ||
    issues.extraColumns.length > 0 ||
    issues.typeMismatches.length > 0 ||
    issues.nullabilityMismatches.length > 0 ||
    issues.missingIndexes.length > 0
  );
}

function reportIssues(issues) {
  if (issues.missingTables.length) {
    console.log('\n❌ Missing tables (in Drizzle schema, not in database):');
    for (const t of issues.missingTables) console.log(`   - ${t}`);
  }
  if (issues.extraTables.length) {
    console.log('\n⚠️  Extra tables (in database, not in Drizzle schema):');
    for (const t of issues.extraTables) console.log(`   - ${t}`);
  }
  if (issues.missingColumns.length) {
    console.log('\n❌ Missing columns:');
    for (const c of issues.missingColumns) console.log(`   - ${c.table}.${c.column}`);
  }
  if (issues.extraColumns.length) {
    console.log('\n⚠️  Extra columns:');
    for (const c of issues.extraColumns) console.log(`   - ${c.table}.${c.column}`);
  }
  if (issues.typeMismatches.length) {
    console.log('\n❌ Type mismatches:');
    for (const m of issues.typeMismatches) {
      console.log(`   - ${m.table}.${m.column}: expected ${m.expected}, actual ${m.actual}`);
    }
  }
  if (issues.nullabilityMismatches.length) {
    console.log('\n❌ Nullability mismatches:');
    for (const m of issues.nullabilityMismatches) {
      console.log(`   - ${m.table}.${m.column}: expected ${m.expected}, actual ${m.actual}`);
    }
  }
  if (issues.missingIndexes.length) {
    console.log('\n❌ Missing indexes:');
    for (const i of issues.missingIndexes) console.log(`   - ${i.table}.${i.index}`);
  }
}

async function createClient(connectionString) {
  let pg;
  try {
    pg = require('pg');
  } catch (err) {
    console.error('❌ The "pg" package is required for database validation. Install it with: npm install pg');
    process.exit(1);
  }

  const { Client } = pg;
  const client = new Client({ connectionString });
  await client.connect();
  return client;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    process.exit(0);
  }

  const needsDb = args.compare || args.snapshot || args.backwardCompatible;
  if (!needsDb) {
    // Only schema path validation was requested.
    process.exit(0);
  }

  const connectionString = args.database || process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('❌ No database connection string provided. Set DATABASE_URL or pass --database <url>.');
    process.exit(1);
  }

  const drizzleTables = loadDrizzleSchema();
  if (Object.keys(drizzleTables).length === 0) {
    console.error('❌ No Drizzle table definitions could be loaded from the schema path.');
    process.exit(1);
  }

  let client;
  try {
    client = await createClient(connectionString);
  } catch (err) {
    console.error('❌ Failed to connect to database:', err.message);
    process.exit(1);
  }

  try {
    const liveTables = await introspectDatabase(client);

    if (args.snapshot) {
      const snapshotFile = args.snapshotFile
        ? path.resolve(process.cwd(), args.snapshotFile)
        : path.resolve(process.cwd(), 'schema-snapshot.json');

      const snapshot = {
        generatedAt: new Date().toISOString(),
        tables: liveTables,
      };

      fs.writeFileSync(snapshotFile, JSON.stringify(snapshot, null, 2));
      console.log(`✅ Schema snapshot written to: ${snapshotFile}`);
    }

    if (args.compare || args.backwardCompatible) {
      const issues = compareSchemas(drizzleTables, liveTables);

      if (args.backwardCompatible) {
        // Backward compatibility: the live schema must contain everything the
        // current Drizzle schema requires. Extra live tables/columns are allowed
        // (they may be leftovers from a previous version), but missing tables,
        // columns, or indexes are fatal.
        const fatal = {
          missingTables: issues.missingTables,
          extraTables: [],
          missingColumns: issues.missingColumns,
          extraColumns: [],
          typeMismatches: issues.typeMismatches,
          nullabilityMismatches: issues.nullabilityMismatches,
          missingIndexes: issues.missingIndexes,
        };

        if (hasIssues(fatal)) {
          console.error('\n❌ Backward compatibility check failed:');
          reportIssues(fatal);
          process.exitCode = 1;
        } else {
          console.log('✅ Backward compatibility check passed: live schema satisfies the Drizzle schema.');
        }
      } else if (args.compare) {
        if (hasIssues(issues)) {
          console.error('\n❌ Schema comparison found differences:');
          reportIssues(issues);
          process.exitCode = 1;
        } else {
          console.log('✅ Live database schema matches the Drizzle schema.');
        }
      }
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ Unexpected error:', err);
  process.exit(1);
});