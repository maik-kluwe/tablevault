export type CellValue = string | Buffer | null;
export type Row = CellValue[];
export type DbKind = 'mysql' | 'postgres';

export interface ColumnMeta {
  name: string;
  dataType: string;
  columnType: string;
  nullable: boolean;
  defaultValue: string | null;
  extra: string;
  /** Binärdaten: werden nicht im Raster bearbeitet. */
  isBinary: boolean;
  /** Generierte Spalten sind nie schreibbar. */
  isGenerated: boolean;
  /** Wert wird vom Server vergeben (AUTO_INCREMENT, Serial, Identity). */
  autoIncrement: boolean;
  /**
   * Kann der Originalwert direkt verglichen werden? Wenn nicht (FLOAT, JSON, …), wird zur Erkennung
   * fremder Änderungen die Textform verglichen – genau die Form, in der der Wert gelesen wurde.
   */
  comparable: boolean;
  /**
   * MySQL/MariaDB-Textspalten: binäre Sortierregel des Zeichensatzes (z. B. utf8mb4_bin). Damit unterscheidet der
   * Vergleich Groß-/Kleinschreibung und Akzente – sonst gälte 'abc' = 'ABC' und eine solche fremde Änderung bliebe unbemerkt.
   */
  binaryCollation?: string | null;
  editable: boolean;
}

/** Eine Tabelle. Bei MySQL/MariaDB sind database und schema identisch. */
export interface TableRef {
  database: string;
  schema: string;
  table: string;
}

export interface TableMeta {
  ref: TableRef;
  isView: boolean;
  engine: string | null;
  columns: ColumnMeta[];
  /** Spalten des Schlüssels, über den Zeilen eindeutig angesprochen werden (PRIMARY oder UNIQUE NOT NULL). */
  keyColumns: string[] | null;
  keyName: string | null;
  /** Gesetzt, wenn die Tabelle aus strukturellen Gründen nicht bearbeitet werden darf. */
  readOnlyReason: string | null;
}

export interface ColumnFilter {
  column: string;
  /** Freitext: „enthält“; Präfixe =, !=, <>, <, >, <=, >= sowie NULL und !NULL. */
  text: string;
}

export interface PageRequest {
  offset: number;
  limit: number;
  sort?: { column: string; dir: 'ASC' | 'DESC' } | null;
  filters?: ColumnFilter[];
  /** Zeitlimit für die Abfrage in Millisekunden (0 = keins). */
  timeoutMs?: number;
}

/** Änderungswünsche aus dem Webview. Zeilen werden nur über ihren Index in der aktuell geladenen Seite angesprochen. */
export interface ChangeSet {
  updates: { row: number; values: Record<string, string | null> }[];
  inserts: { values: Record<string, string | null> }[];
  deletes: number[];
}

export interface PlannedStatement {
  kind: 'update' | 'insert' | 'delete';
  description: string;
  sql: string;
  params: CellValue[];
  /** Lesbares SQL mit eingesetzten Werten (nur zur Anzeige und fürs Protokoll). */
  preview: string;
  /** Rückgängig-SQL; bei INSERT erst nach der Ausführung bestimmbar. */
  revert: string | null;
  /** Für INSERT: eingefügte Werte, um nach der Ausführung das Rückgängig-SQL zu bilden. */
  insertValues?: Record<string, string | null>;
}

export interface ConnectionConfig {
  id: string;
  name: string;
  /** Fehlt bei älteren gespeicherten Verbindungen → mysql. */
  kind?: DbKind;
  host: string;
  port: number;
  user: string;
  /** MySQL: optional nur diese Datenbank anzeigen. Postgres: Datenbank für die Anmeldung (Standard „postgres“). */
  database?: string;
}

export const kindOf = (c: ConnectionConfig): DbKind => c.kind ?? 'mysql';
