import { Pool, PoolClient } from 'pg';

/**
 * Storage Optimization Service (#535)
 *
 * Provides database storage analysis, bloat detection, dead tuple cleanup,
 * compression strategy evaluation, and capacity trend monitoring.
 *
 * Design notes:
 *  - All maintenance actions are scheduled safely and support a dry-run mode.
 *  - Destructive changes (e.g. ALTER TABLE ... SET COMPRESSION) are only
 *    reported as recommendations and never applied automatically.
 *  - Snapshots are persisted to `db_storage_snapshots` for trend analysis.
 */

export interface StorageOptimizationConfig {
  /** Ratio of dead tuples to live tuples above which a table is considered bloated. */
  deadTupleRatioThreshold: number;
  /** Minimum number of dead tuples before a VACUUM is scheduled. */
  minDeadTuplesForVacuum: number;
  /** Index bloat ratio above which REINDEX CONCURRENTLY is scheduled. */
  indexBloatRatioThreshold: number;
  /** Minimum index size (bytes) before considering a reindex. */
  minIndexSizeForReindex: number;
  /** Fillfactor assumed when pgstattuple is unavailable. */
  defaultFillfactor: number;
  /** Whether maintenance actions are executed (false = dry-run only). */
  enableMaintenance: boolean;
  /** Maximum number of maintenance actions per run. */
  maxActionsPerRun: number;
  /** Statement timeout (ms) for maintenance operations. */
  maintenanceStatementTimeoutMs: number;
}

export interface TableStorageStats {
  schemaName: string;
  tableName: string;
  totalSizeBytes: number;
  tableSizeBytes: number;
  indexSizeBytes: number;
  toastSizeBytes: number;
  liveTuples: number;
  deadTuples: number;
  deadTupleRatio: number;
  bloatEstimateBytes: number;
  bloatRatio: number;
  lastVacuum: Date | null;
  lastAutovacuum: Date | null;
  lastAnalyze: Date | null;
  lastAutoanalyze: Date | null;
  fillfactor: number;
  bloatMethod: 'pgstattuple' | 'heuristic';
}

export interface IndexStorageStats {
  schemaName: string;
  tableName: string;
  indexName: string;
  indexSizeBytes: number;
  bloatEstimateBytes: number;
  bloatRatio: number;
  isValid: boolean;
  isPrimary: boolean;
  isUnique: boolean;
  bloatMethod: 'pgstattuple' | 'heuristic';
}

export interface BloatReport {
  generatedAt: Date;
  tables: TableStorageStats[];
  indexes: IndexStorageStats[];
  totalDatabaseSizeBytes: number;
  totalBloatBytes: number;
  totalDeadTuples: number;
  pgstattupleAvailable: boolean;
}

export interface MaintenanceAction {
  type: 'VACUUM' | 'REINDEX';
  schemaName: string;
  objectName: string;
  reason: string;
  estimatedReclaimBytes: number;
  sql: string;
  executed: boolean;
  dryRun: boolean;
  error?: string;
  durationMs?: number;
}

export interface MaintenanceResult {
  startedAt: Date;
  finishedAt: Date;
  dryRun: boolean;
  actions: MaintenanceAction[];
  totalReclaimedBytes: number;
}

export interface StorageTrendPoint {
  snapshotDate: Date;
  totalSizeBytes: number;
  tableSizeBytes: number;
  indexSizeBytes: number;
  deadTuples: number;
  bloatBytes: number;
}

export interface StorageTrend {
  days: number;
  points: StorageTrendPoint[];
  growthBytesPerDay: number;
  projectedSizeIn30Days: number;
  projectedSizeIn90Days: number;
  currentSizeBytes: number;
}

export interface CompressionRecommendation {
  schemaName: string;
  tableName: string;
  columnName?: string;
  currentCompression: string;
  recommendedCompression: 'pglz' | 'lz4' | 'none';
  reason: string;
  estimatedSavingsBytes: number;
  destructive: boolean;
  sql: string;
}

export interface StorageAnalysisResult {
  analyzedAt: Date;
  bloatReport: BloatReport;
  maintenance: MaintenanceResult;
  snapshotPersisted: boolean;
}

const DEFAULT_CONFIG: StorageOptimizationConfig = {
  deadTupleRatioThreshold: 0.2,
  minDeadTuplesForVacuum: 1000,
  indexBloatRatioThreshold: 0.3,
  minIndexSizeForReindex: 10 * 1024 * 1024, // 10 MB
  defaultFillfactor: 90,
  enableMaintenance: false,
  maxActionsPerRun: 10,
  maintenanceStatementTimeoutMs: 300_000,
};

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function qualifiedName(schema: string, name: string): string {
  return `${quoteIdent(schema)}.${quoteIdent(name)}`;
}

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

export class StorageOptimizationService {
  private readonly pool: Pool;
  private readonly config: StorageOptimizationConfig;
  private pgstattupleAvailable: boolean | null = null;

  constructor(pool: Pool, config: Partial<StorageOptimizationConfig> = {}) {
    this.pool = pool;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Full storage analysis: bloat report, maintenance scheduling, snapshot persistence.
   */
  async analyzeStorage(dryRun = true): Promise<StorageAnalysisResult> {
    const analyzedAt = new Date();
    const bloatReport = await this.getBloatReport();
    const maintenance = await this.runMaintenance(dryRun);
    const snapshotPersisted = await this.persistSnapshot(bloatReport);

    return {
      analyzedAt,
      bloatReport,
      maintenance,
      snapshotPersisted,
    };
  }

  /**
   * Computes per-table and per-index size, dead tuple counts/ratios,
   * bloat estimates, and last vacuum/analyze timestamps.
   */
  async getBloatReport(): Promise<BloatReport> {
    const pgstattuple = await this.isPgstattupleAvailable();
    const tables = await this.getTableStats(pgstattuple);
    const indexes = await this.getIndexStats(pgstattuple);
    const totalDatabaseSizeBytes = await this.getDatabaseSize();

    const totalBloatBytes =
      tables.reduce((sum, t) => sum + t.bloatEstimateBytes, 0) +
      indexes.reduce((sum, i) => sum + i.bloatEstimateBytes, 0);

    const totalDeadTuples = tables.reduce((sum, t) => sum + t.deadTuples, 0);

    return {
      generatedAt: new Date(),
      tables,
      indexes,
      totalDatabaseSizeBytes,
      totalBloatBytes,
      totalDeadTuples,
      pgstattupleAvailable: pgstattuple,
    };
  }

  /**
   * Schedules and optionally executes safe maintenance actions.
   * When dryRun is true (or maintenance is disabled), actions are only reported.
   */
  async runMaintenance(dryRun = true): Promise<MaintenanceResult> {
    const startedAt = new Date();
    const effectiveDryRun = dryRun || !this.config.enableMaintenance;
    const report = await this.getBloatReport();
    const actions: MaintenanceAction[] = [];

    // VACUUM (ANALYZE) for tables with high dead tuple ratios
    const vacuumCandidates = report.tables
      .filter(
        (t) =>
          t.deadTuples >= this.config.minDeadTuplesForVacuum &&
          t.deadTupleRatio >= this.config.deadTupleRatioThreshold,
      )
      .sort((a, b) => b.bloatEstimateBytes - a.bloatEstimateBytes)
      .slice(0, this.config.maxActionsPerRun);

    for (const table of vacuumCandidates) {
      actions.push({
        type: 'VACUUM',
        schemaName: table.schemaName,
        objectName: table.tableName,
        reason: `Dead tuple ratio ${(table.deadTupleRatio * 100).toFixed(1)}% (${table.deadTuples} dead tuples)`,
        estimatedReclaimBytes: table.bloatEstimateBytes,
        sql: `VACUUM (ANALYZE) ${qualifiedName(table.schemaName, table.tableName)}`,
        executed: false,
        dryRun: effectiveDryRun,
      });
    }

    // REINDEX CONCURRENTLY for bloated indexes
    const reindexCandidates = report.indexes
      .filter(
        (i) =>
          i.isValid &&
          i.indexSizeBytes >= this.config.minIndexSizeForReindex &&
          i.bloatRatio >= this.config.indexBloatRatioThreshold,
      )
      .sort((a, b) => b.bloatEstimateBytes - a.bloatEstimateBytes)
      .slice(0, Math.max(0, this.config.maxActionsPerRun - actions.length));

    for (const index of reindexCandidates) {
      actions.push({
        type: 'REINDEX',
        schemaName: index.schemaName,
        objectName: index.indexName,
        reason: `Index bloat ratio ${(index.bloatRatio * 100).toFixed(1)}%`,
        estimatedReclaimBytes: index.bloatEstimateBytes,
        sql: `REINDEX INDEX CONCURRENTLY ${qualifiedName(index.schemaName, index.indexName)}`,
        executed: false,
        dryRun: effectiveDryRun,
      });
    }

    let totalReclaimedBytes = 0;

    if (!effectiveDryRun) {
      for (const action of actions) {
        const actionStart = Date.now();
        try {
          await this.executeMaintenanceSql(action.sql);
          action.executed = true;
          totalReclaimedBytes += action.estimatedReclaimBytes;
        } catch (err) {
          action.error = err instanceof Error ? err.message : String(err);
        } finally {
          action.durationMs = Date.now() - actionStart;
        }
      }
    }

    return {
      startedAt,
      finishedAt: new Date(),
      dryRun: effectiveDryRun,
      actions,
      totalReclaimedBytes,
    };
  }

  /**
   * Returns storage trend points over the last `days` days and a linear
   * projection for capacity planning.
   */
  async getStorageTrend(days = 30): Promise<StorageTrend> {
    const safeDays = Math.max(1, Math.min(3650, Math.floor(days)));
    const result = await this.pool.query(
      `SELECT
         snapshot_date,
         total_size_bytes,
         table_size_bytes,
         index_size_bytes,
         dead_tuples,
         bloat_bytes
       FROM db_storage_snapshots
       WHERE snapshot_date >= NOW() - ($1 || ' days')::interval
       ORDER BY snapshot_date ASC`,
      [String(safeDays)],
    );

    const points: StorageTrendPoint[] = result.rows.map((row) => ({
      snapshotDate: toDate(row.snapshot_date) ?? new Date(),
      totalSizeBytes: toNumber(row.total_size_bytes),
      tableSizeBytes: toNumber(row.table_size_bytes),
      indexSizeBytes: toNumber(row.index_size_bytes),
      deadTuples: toNumber(row.dead_tuples),
      bloatBytes: toNumber(row.bloat_bytes),
    }));

    const currentSizeBytes =
      points.length > 0 ? points[points.length - 1].totalSizeBytes : await this.getDatabaseSize();

    const growthBytesPerDay = this.computeGrowthRate(points);

    return {
      days: safeDays,
      points,
      growthBytesPerDay,
      currentSizeBytes,
      projectedSizeIn30Days: Math.max(0, currentSizeBytes + growthBytesPerDay * 30),
      projectedSizeIn90Days: Math.max(0, currentSizeBytes + growthBytesPerDay * 90),
    };
  }

  /**
   * Evaluates compression strategies (TOAST settings and per-column
   * compression) and returns recommendations without applying them.
   */
  async getCompressionRecommendations(): Promise<CompressionRecommendation[]> {
    const recommendations: CompressionRecommendation[] = [];

    // Table-level TOAST compression settings
    const toastResult = await this.pool.query(`
      SELECT
        n.nspname AS schema_name,
        c.relname AS table_name,
        COALESCE(c.reloptions, ARRAY[]::text[]) AS reloptions,
        pg_total_relation_size(c.oid) AS total_size,
        pg_relation_size(c.reltoastrelid) AS toast_size
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r'
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND pg_relation_size(c.reltoastrelid) > 0
      ORDER BY pg_relation_size(c.reltoastrelid) DESC
    `);

    for (const row of toastResult.rows) {
      const schemaName = String(row.schema_name);
      const tableName = String(row.table_name);
      const reloptions: string[] = Array.isArray(row.reloptions) ? row.reloptions : [];
      const toastSize = toNumber(row.toast_size);
      const compressionOption = reloptions.find((o) => o.startsWith('toast_compression='));
      const currentCompression = compressionOption
        ? compressionOption.split('=')[1]
        : 'default (pglz)';

      if (currentCompression !== 'lz4') {
        recommendations.push({
          schemaName,
          tableName,
          currentCompression,
          recommendedCompression: 'lz4',
          reason: `TOAST storage is ${toastSize} bytes; lz4 typically compresses better and faster than pglz`,
          estimatedSavingsBytes: Math.round(toastSize * 0.15),
          destructive: false,
          sql: `ALTER TABLE ${qualifiedName(schemaName, tableName)} SET (toast_compression = 'lz4')`,
        });
      }
    }

    // Column-level compression recommendations for large text/json columns
    const columnResult = await this.pool.query(`
      SELECT
        n.nspname AS schema_name,
        c.relname AS table_name,
        a.attname AS column_name,
        t.typname AS type_name,
        COALESCE(a.attstorage, 'x') AS storage,
        COALESCE(a.attcompression, '') AS compression
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_type t ON t.oid = a.atttypid
      WHERE c.relkind = 'r'
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND t.typname IN ('text', 'varchar', 'json', 'jsonb', 'bytea')
        AND a.attstorage IN ('x', 'e')
    `);

    for (const row of columnResult.rows) {
      const schemaName = String(row.schema_name);
      const tableName = String(row.table_name);
      const columnName = String(row.column_name);
      const currentCompression = String(row.compression || 'default');

      if (currentCompression !== 'l') {
        recommendations.push({
          schemaName,
          tableName,
          columnName,
          currentCompression,
          recommendedCompression: 'lz4',
          reason: `Column type ${row.type_name} is stored externally/compressed; lz4 compression is recommended`,
          estimatedSavingsBytes: 0,
          destructive: false,
          sql: `ALTER TABLE ${qualifiedName(schemaName, tableName)} ALTER COLUMN ${quoteIdent(columnName)} SET COMPRESSION lz4`,
        });
      }
    }

    return recommendations;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private async isPgstattupleAvailable(): Promise<boolean> {
    if (this.pgstattupleAvailable !== null) {
      return this.pgstattupleAvailable;
    }
    try {
      const result = await this.pool.query(
        `SELECT 1 FROM pg_extension WHERE extname = 'pgstattuple' LIMIT 1`,
      );
      this.pgstattupleAvailable = result.rowCount !== null && result.rowCount > 0;
    } catch {
      this.pgstattupleAvailable = false;
    }
    return this.pgstattupleAvailable;
  }

  private async getDatabaseSize(): Promise<number> {
    const result = await this.pool.query(
      `SELECT pg_database_size(current_database()) AS size`,
    );
    return toNumber(result.rows[0]?.size);
  }

  private async getTableStats(usePgstattuple: boolean): Promise<TableStorageStats[]> {
    const result = await this.pool.query(`
      SELECT
        s.schemaname AS schema_name,
        s.relname AS table_name,
        pg_total_relation_size(s.relid) AS total_size,
        pg_relation_size(s.relid) AS table_size,
        pg_indexes_size(s.relid) AS index_size,
        COALESCE(pg_relation_size(c.reltoastrelid), 0) AS toast_size,
        s.n_live_tup AS live_tuples,
        s.n_dead_tup AS dead_tuples,
        s.last_vacuum,
        s.last_autovacuum,
        s.last_analyze,
        s.last_autoanalyze,
        COALESCE(c.reloptions, ARRAY[]::text[]) AS reloptions
      FROM pg_stat_user_tables s
      JOIN pg_class c ON c.oid = s.relid
      ORDER BY pg_total_relation_size(s.relid) DESC
    `);

    const stats: TableStorageStats[] = [];

    for (const row of result.rows) {
      const schemaName = String(row.schema_name);
      const tableName = String(row.table_name);
      const liveTuples = toNumber(row.live_tuples);
      const deadTuples = toNumber(row.dead_tuples);
      const totalTuples = liveTuples + deadTuples;
      const deadTupleRatio = totalTuples > 0 ? deadTuples / totalTuples : 0;

      const reloptions: string[] = Array.isArray(row.reloptions) ? row.reloptions : [];
      const fillfactorOption = reloptions.find((o) => o.startsWith('fillfactor='));
      const fillfactor = fillfactorOption
        ? toNumber(fillfactorOption.split('=')[1]) || this.config.defaultFillfactor
        : this.config.defaultFillfactor;

      let bloatEstimateBytes = 0;
      let bloatRatio = 0;
      let bloatMethod: 'pgstattuple' | 'heuristic' = 'heuristic';

      if (usePgstattuple) {
        try {
          const pt = await this.pool.query(
            `SELECT pgstattuple($1::regclass) AS stats`,
            [qualifiedName(schemaName, tableName)],
          );
          const statsRow = pt.rows[0]?.stats;
          if (statsRow) {
            const deadTupleBytes = toNumber(statsRow.dead_tuple_bytes);
            const freeSpace = toNumber(statsRow.free_space);
            bloatEstimateBytes = deadTupleBytes + freeSpace;
            const tableLen = toNumber(statsRow.table_len);
            bloatRatio = tableLen > 0 ? bloatEstimateBytes / tableLen : 0;
            bloatMethod = 'pgstattuple';
          }
        } catch {
          // Fall back to heuristic if pgstattuple fails for this table
        }
      }

      if (bloatMethod === 'heuristic') {
        const tableSize = toNumber(row.table_size);
        const avgTupleSize = totalTuples > 0 ? tableSize / totalTuples : 0;
        const deadTupleBytes = deadTuples * avgTupleSize;
        const fillfactorOverhead = tableSize * (1 - fillfactor / 100);
        bloatEstimateBytes = Math.round(deadTupleBytes + fillfactorOverhead);
        bloatRatio = tableSize > 0 ? bloatEstimateBytes / tableSize : 0;
      }

      stats.push({
        schemaName,
        tableName,
        totalSizeBytes: toNumber(row.total_size),
        tableSizeBytes: toNumber(row.table_size),
        indexSizeBytes: toNumber(row.index_size),
        toastSizeBytes: toNumber(row.toast_size),
        liveTuples,
        deadTuples,
        deadTupleRatio,
        bloatEstimateBytes: Math.round(bloatEstimateBytes),
        bloatRatio,
        lastVacuum: toDate(row.last_vacuum),
        lastAutovacuum: toDate(row.last_autovacuum),
        lastAnalyze: toDate(row.last_analyze),
        lastAutoanalyze: toDate(row.last_autoanalyze),
        fillfactor,
        bloatMethod,
      });
    }

    return stats;
  }

  private async getIndexStats(usePgstattuple: boolean): Promise<IndexStorageStats[]> {
    const result = await this.pool.query(`
      SELECT
        n.nspname AS schema_name,
        t.relname AS table_name,
        i.relname AS index_name,
        pg_relation_size(i.oid) AS index_size,
        ix.indisvalid AS is_valid,
        ix.indisprimary AS is_primary,
        ix.indisunique AS is_unique
      FROM pg_index ix
      JOIN pg_class i ON i.oid = ix.indexrelid
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = i.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY pg_relation_size(i.oid) DESC
    `);

    const stats: IndexStorageStats[] = [];

    for (const row of result.rows) {
      const schemaName = String(row.schema_name);
      const tableName = String(row.table_name);
      const indexName = String(row.index_name);
      const indexSize = toNumber(row.index_size);

      let bloatEstimateBytes = 0;
      let bloatRatio = 0;
      let bloatMethod: 'pgstattuple' | 'heuristic' = 'heuristic';

      if (usePgstattuple) {
        try {
          const pt = await this.pool.query(
            `SELECT pgstatindex($1::regclass) AS stats`,
            [qualifiedName(schemaName, indexName)],
          );
          const statsRow = pt.rows[0]?.stats;
          if (statsRow) {
            const avgLeafDensity = toNumber(statsRow.avg_leaf_density);
            const leafPages = toNumber(statsRow.leaf_pages);
            const pageSize = toNumber(statsRow.page_size) || 8192;
            const leafBytes = leafPages * pageSize;
            bloatRatio = avgLeafDensity > 0 ? Math.max(0, 1 - avgLeafDensity / 100) : 0;
            bloatEstimateBytes = Math.round(leafBytes * bloatRatio);
            bloatMethod = 'pgstattuple';
          }
        } catch {
          // Fall back to heuristic
        }
      }

      if (bloatMethod === 'heuristic') {
        // Heuristic: assume ~30% of index size is reclaimable for large indexes
        // when we cannot measure density directly.
        bloatRatio = indexSize > this.config.minIndexSizeForReindex ? 0.3 : 0;
        bloatEstimateBytes = Math.round(indexSize * bloatRatio);
      }

      stats.push({
        schemaName,
        tableName,
        indexName,
        indexSizeBytes: indexSize,
        bloatEstimateBytes,
        bloatRatio,
        isValid: Boolean(row.is_valid),
        isPrimary: Boolean(row.is_primary),
        isUnique: Boolean(row.is_unique),
        bloatMethod,
      });
    }

    return stats;
  }

  private async executeMaintenanceSql(sql: string): Promise<void> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query(
        `SET statement_timeout = ${Math.floor(this.config.maintenanceStatementTimeoutMs)}`,
      );
      await client.query(sql);
    } finally {
      try {
        await client.query('RESET statement_timeout');
      } catch {
        // ignore reset errors
      }
      client.release();
    }
  }

  private async persistSnapshot(report: BloatReport): Promise<boolean> {
    try {
      await this.ensureSnapshotTable();
      const tableSizeBytes = report.tables.reduce((sum, t) => sum + t.tableSizeBytes, 0);
      const indexSizeBytes = report.tables.reduce((sum, t) => sum + t.indexSizeBytes, 0);

      await this.pool.query(
        `INSERT INTO db_storage_snapshots
           (snapshot_date, total_size_bytes, table_size_bytes, index_size_bytes, dead_tuples, bloat_bytes)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          report.generatedAt,
          report.totalDatabaseSizeBytes,
          tableSizeBytes,
          indexSizeBytes,
          report.totalDeadTuples,
          report.totalBloatBytes,
        ],
      );
      return true;
    } catch {
      return false;
    }
  }

  private async ensureSnapshotTable(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS db_storage_snapshots (
        id BIGSERIAL PRIMARY KEY,
        snapshot_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        total_size_bytes BIGINT NOT NULL,
        table_size_bytes BIGINT NOT NULL,
        index_size_bytes BIGINT NOT NULL,
        dead_tuples BIGINT NOT NULL,
        bloat_bytes BIGINT NOT NULL
      )
    `);
    await this.pool.query(`
      CREATE INDEX IF NOT EXISTS idx_db_storage_snapshots_date
        ON db_storage_snapshots (snapshot_date)
    `);
  }

  private computeGrowthRate(points: StorageTrendPoint[]): number {
    if (points.length < 2) return 0;

    const first = points[0];
    const last = points[points.length - 1];
    const elapsedMs = last.snapshotDate.getTime() - first.snapshotDate.getTime();
    const elapsedDays = elapsedMs / (1000 * 60 * 60 * 24);

    if (elapsedDays <= 0) return 0;

    return (last.totalSizeBytes - first.totalSizeBytes) / elapsedDays;
  }
}

export default StorageOptimizationService;