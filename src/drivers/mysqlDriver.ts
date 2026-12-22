import { createPool, Pool, ResultSetHeader } from 'mysql2/promise';
import { mysqlDialect } from '../dialect';
import { ColumnMeta, ConnectionConfig, PageRequest, Row, TableMeta, TableRef } from '../types';
import { buildPageQuery, pickKey, READ_ONLY, timeoutError, timeoutMs, toPage } from './common';
import { Driver, TableInfo, Tx } from './driver';
import { t } from '../i18n';

const BINARY_TYPES = new Set([
  'binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob', 'bit',
  'geometry', 'point', 'linestring', 'polygon', 'multipoint', 'multilinestring',
  'multipolygon', 'geometrycollection', 'geomcollection',
]);
/** Typen, bei denen ein Gleichheitsvergleich mit dem gelesenen Text unzuverlässig ist. */
const NON_COMPARABLE_TYPES = new Set(['float', 'double', 'real', 'json']);
/** Nur diese Engines arbeiten mit echten Transaktionen. */
const TRANSACTIONAL_ENGINES = new Set(['innodb', 'xtradb']);
const SYSTEM_DBS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys']);
const META_DBS = new Set(['information_schema', 'performance_schema']);

export class MysqlDriver implements Driver {
  readonly kind = 'mysql' as const;
  readonly dialect = mysqlDialect;
  readonly pool: Pool;

  constructor(private cfg: ConnectionConfig, password: string) {
    this.pool = createPool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password,
      charset: 'utf8mb4',
      connectionLimit: 3,
      connectTimeout: 10000,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
      jsonStrings: true,
      multipleStatements: false,
      // Vorbereitete Anweisungen zählen serverweit gegen max_prepared_stmt_count (Standard 16 382, für ALLE Programme).
      // Der Standard des Treibers (16 000 je Verbindung) könnte das ausschöpfen – daher klein halten.
      maxPreparedStatements: 50,
      // Ungenutzte Verbindungen nach 60 s schließen (Standard des Treibers: nie). Nur wenn maxIdle < connectionLimit
      // ist, läuft die Aufräumroutine überhaupt; sie schließt dann jede Verbindung, die länger als idleTimeout ruht.
      maxIdle: 1,
      idleTimeout: 60000,
    } as any);
    // Zusätzliches Sicherheitsnetz für alle Sitzungen. Der Schreibpfad (transaction) setzt es zusätzlich selbst
    // und wartet auf das Ergebnis – dort fällt ein Fehler also nicht still unter den Tisch.
    (this.pool as any).pool.on('connection', (conn: any) => {
      conn.query('SET SESSION sql_safe_updates = 1', () => {});
    });
  }

  async version() {
    const [r] = await this.pool.query<any[]>('SELECT VERSION() AS v');
    return String(r[0].v);
  }

  private mariadb: Promise<boolean> | null = null;
  /** MariaDB und MySQL begrenzen die Laufzeit unterschiedlich – einmal ermitteln. */
  private isMariaDb(): Promise<boolean> {
    this.mariadb ??= this.version().then((v) => /mariadb/i.test(v)).catch(() => false);
    return this.mariadb;
  }

  async listDatabases() {
    if (this.cfg.database) return [this.cfg.database];
    return this.serverDatabases(false);
  }

  /** Alle Datenbanken des Servers; mit `includeSystem` auch mysql/sys (für die Rechteverwaltung). */
  async serverDatabases(includeSystem: boolean): Promise<string[]> {
    const [rows] = await this.pool.query<any[]>('SHOW DATABASES');
    const skip = includeSystem ? META_DBS : SYSTEM_DBS;
    return rows.map((r) => String(Object.values(r)[0])).filter((db) => !skip.has(db.toLowerCase()));
  }

  async listSchemas(database: string) {
    return [database];
  }

  async listTables(database: string): Promise<TableInfo[]> {
    const [rows] = await this.pool.query<any[]>(
      `SELECT TABLE_NAME AS t, TABLE_TYPE AS type, ENGINE AS e FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [database],
    );
    return rows.map((r) => ({ name: String(r.t), isView: String(r.type).toUpperCase().includes('VIEW'), engine: r.e ?? null }));
  }

  async loadTableMeta(ref: TableRef): Promise<TableMeta> {
    const schema = ref.database;
    const table = ref.table;
    const [tRows] = await this.pool.query<any[]>(
      `SELECT TABLE_TYPE AS t, ENGINE AS e FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
      [schema, table],
    );
    if (tRows.length === 0) throw new Error(t('Table {0}.{1} was not found.', schema, table));
    const isView = String(tRows[0].t).toUpperCase().includes('VIEW');
    const engine: string | null = tRows[0].e ?? null;

    const [cRows] = await this.pool.query<any[]>(
      `SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType,
              IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def, EXTRA AS extra, CHARACTER_SET_NAME AS cs
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION`,
      [schema, table],
    );
    const columns: ColumnMeta[] = cRows.map((c: any) => {
      const dataType = String(c.dataType).toLowerCase();
      const extra = String(c.extra ?? '');
      const isBinary = BINARY_TYPES.has(dataType);
      const isGenerated = /GENERATED/i.test(extra);
      return {
        name: String(c.name),
        dataType,
        columnType: String(c.columnType),
        nullable: c.nullable === 'YES',
        defaultValue: c.def === null || c.def === undefined ? null : String(c.def),
        extra,
        isBinary,
        isGenerated,
        autoIncrement: /auto_increment/i.test(extra),
        comparable: !NON_COMPARABLE_TYPES.has(dataType),
        binaryCollation: c.cs && /^[a-z0-9]+$/i.test(String(c.cs)) ? `${c.cs}_bin` : null,
        editable: !isBinary && !isGenerated,
      };
    });

    const [iRows] = await this.pool.query<any[]>(
      `SELECT INDEX_NAME AS idx, NON_UNIQUE AS nonUnique, COLUMN_NAME AS col
         FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [schema, table],
    );
    const uniqueIdx = new Map<string, string[]>();
    for (const r of iRows) {
      if (Number(r.nonUnique) !== 0) continue;
      const list = uniqueIdx.get(r.idx) ?? [];
      list.push(String(r.col));
      uniqueIdx.set(r.idx, list);
    }
    const key = pickKey(uniqueIdx, columns, 'PRIMARY');

    let readOnlyReason: string | null = null;
    if (isView) readOnlyReason = READ_ONLY.view;
    else if (!engine || !TRANSACTIONAL_ENGINES.has(engine.toLowerCase())) readOnlyReason = READ_ONLY.engine(engine);
    else if (!key) readOnlyReason = READ_ONLY.noKey;
    return {
      ref: { database: schema, schema, table },
      isView,
      engine,
      columns,
      keyColumns: key?.cols ?? null,
      keyName: key?.name ?? null,
      readOnlyReason,
    };
  }

  async fetchPage(meta: TableMeta, req: PageRequest): Promise<{ rows: Row[]; hasMore: boolean }> {
    const q = buildPageQuery(this.dialect, meta, req);
    const ms = timeoutMs(req);
    let sql = q.sql;
    if (ms > 0) {
      // MariaDB: SET STATEMENT max_statement_time (Sekunden); MySQL: Optimizer-Hint MAX_EXECUTION_TIME (ms).
      sql = (await this.isMariaDb())
        ? `SET STATEMENT max_statement_time=${(ms / 1000).toFixed(3)} FOR ${sql}`
        : sql.replace(/^SELECT /, `SELECT /*+ MAX_EXECUTION_TIME(${ms}) */ `);
    }
    // Alles als Rohbytes lesen: keine Umwandlung in JS-Zahlen oder -Datumswerte,
    // damit BIGINT, DECIMAL, Datumswerte usw. exakt so zurückgeschrieben werden, wie sie gelesen wurden.
    let raw: any;
    try {
      [raw] = await this.pool.query<any[]>({
        sql,
        values: q.params,
        rowsAsArray: true,
        typeCast: (field: any) => field.buffer(),
      } as any);
    } catch (e: any) {
      // 1969 = MariaDB ER_STATEMENT_TIMEOUT, 3024 = MySQL ER_QUERY_TIMEOUT
      if (ms > 0 && (e?.errno === 1969 || e?.errno === 3024)) throw timeoutError(ms);
      throw e;
    }
    return toPage(raw as unknown[][], q.limit, (v, col) => {
      const buf = Buffer.isBuffer(v) ? v : Buffer.from(String(v));
      return col.isBinary ? buf : buf.toString('utf8');
    }, meta);
  }

  async transaction<T>(_database: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const conn = await this.pool.getConnection();
    let destroyed = false;
    try {
      // Sicherheitseinstellungen ausdrücklich und mit Fehlerprüfung setzen (nicht nur beim Verbindungsaufbau).
      await conn.query('SET SESSION sql_safe_updates = 1');
      await conn.query('START TRANSACTION');
      const tx: Tx = {
        exec: async (sql, params) => {
          const [res] = await conn.execute<ResultSetHeader>(sql, params as any[]);
          const warnings: string[] = [];
          if (res.warningStatus > 0) {
            const [w] = await conn.query<any[]>('SHOW WARNINGS');
            for (const x of w) warnings.push(`${x.Level}: ${x.Message}`);
          }
          return { affectedRows: res.affectedRows, warnings, insertId: res.insertId };
        },
      };
      const result = await fn(tx);
      await conn.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await conn.query('ROLLBACK');
      } catch {
        conn.destroy(); // Server verwirft die offene Transaktion beim Verbindungsabbau
        destroyed = true;
      }
      throw e;
    } finally {
      if (!destroyed) conn.release();
    }
  }

  async query(_database: string | null, sql: string, params: unknown[] = []) {
    const [rows] = await this.pool.query<any[]>(sql, params);
    return rows;
  }

  async execAdmin(_database: string | null, sql: string) {
    await this.pool.query(sql);
  }

  async end() {
    await this.pool.end().catch(() => undefined);
  }
}
