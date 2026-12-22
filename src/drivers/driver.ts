import { Dialect } from '../dialect';
import { CellValue, DbKind, PageRequest, Row, TableMeta, TableRef } from '../types';

export interface TxResult {
  affectedRows: number;
  /** Warnungen des Servers (MySQL: abgeschnittene/umgewandelte Werte). Jede Warnung führt zum Abbruch. */
  warnings: string[];
  /** Postgres: per RETURNING gelieferte Werte der ersten Zeile. */
  returned?: Record<string, CellValue> | null;
  /** MySQL: vergebene AUTO_INCREMENT-ID. */
  insertId?: string | number | null;
}

export interface Tx {
  exec(sql: string, params: CellValue[]): Promise<TxResult>;
}

export interface TableInfo {
  name: string;
  isView: boolean;
  engine: string | null;
}

export interface Driver {
  readonly kind: DbKind;
  readonly dialect: Dialect;
  version(): Promise<string>;
  listDatabases(): Promise<string[]>;
  /** MySQL: liefert [database]. */
  listSchemas(database: string): Promise<string[]>;
  listTables(database: string, schema: string): Promise<TableInfo[]>;
  loadTableMeta(ref: TableRef): Promise<TableMeta>;
  fetchPage(meta: TableMeta, req: PageRequest): Promise<{ rows: Row[]; hasMore: boolean }>;
  /** Führt fn in einer Transaktion aus; bei jedem Fehler ROLLBACK. */
  transaction<T>(database: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Einfache Abfrage für Verwaltungsfunktionen (Ergebnis als Objekte). */
  query(database: string | null, sql: string, params?: unknown[]): Promise<any[]>;
  /** Einzelne Verwaltungsanweisung ohne Transaktion (CREATE USER, GRANT …). */
  execAdmin(database: string | null, sql: string): Promise<void>;
  end(): Promise<void>;
}

export class SafetyAbort extends Error {}
