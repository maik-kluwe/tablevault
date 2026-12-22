import { escape as mysqlEscape, escapeId as mysqlEscapeId } from 'mysql2';
import { CellValue, DbKind, TableRef } from './types';

/** SQL-Unterschiede zwischen MySQL/MariaDB und PostgreSQL, soweit sie für das Raster gebraucht werden. */
export interface Dialect {
  kind: DbKind;
  quoteId(name: string): string;
  table(ref: TableRef): string;
  /** Platzhalter für den i-ten Parameter (1-basiert). */
  param(i: number): string;
  /** NULL-sicherer Vergleich. */
  nullSafeEq(lhs: string, rhs: string): string;
  /** NULL-sicherer Vergleich der Textform – für Typen ohne verlässlichen direkten Vergleich (FLOAT, JSON, …). */
  textEq(col: string, rhs: string): string;
  /** Ausdruck für die Freitextsuche („enthält“, ohne Beachtung der Groß-/Kleinschreibung). */
  containsExpr(col: string, p: string): string;
  /** SQL-Literal für Vorschau, Protokoll und Rückgängig-SQL (nie für die eigentliche Ausführung). */
  literal(v: CellValue): string;
  supportsReturning: boolean;
}

export const mysqlDialect: Dialect = {
  kind: 'mysql',
  quoteId: (n) => mysqlEscapeId(n),
  table: (r) => `${mysqlEscapeId(r.schema)}.${mysqlEscapeId(r.table)}`,
  param: () => '?',
  nullSafeEq: (l, r) => `${l} <=> ${r}`,
  textEq: (c, r) => `CAST(${c} AS CHAR) <=> ${r}`,
  containsExpr: (c, p) => `CONVERT(${c} USING utf8mb4) LIKE ${p} ESCAPE '!'`,
  literal: (v) => mysqlEscape(v),
  supportsReturning: false,
};

export function pgQuoteId(n: string): string {
  return '"' + n.replace(/"/g, '""') + '"';
}

export function pgLiteral(v: CellValue): string {
  if (v === null) return 'NULL';
  if (Buffer.isBuffer(v)) return `'\\x${v.toString('hex')}'::bytea`;
  const s = v.replace(/'/g, "''");
  return s.includes('\\') ? `E'${s.replace(/\\/g, '\\\\')}'` : `'${s}'`;
}

export const pgDialect: Dialect = {
  kind: 'postgres',
  quoteId: pgQuoteId,
  table: (r) => `${pgQuoteId(r.schema)}.${pgQuoteId(r.table)}`,
  param: (i) => `$${i}`,
  nullSafeEq: (l, r) => `${l} IS NOT DISTINCT FROM ${r}`,
  textEq: (c, r) => `${c}::text IS NOT DISTINCT FROM ${r}`,
  containsExpr: (c, p) => `${c}::text ILIKE ${p} ESCAPE '!'`,
  literal: pgLiteral,
  supportsReturning: true,
};

const MARK = '\u0000';

/**
 * Baut SQL mit Platzhaltern. `p(v)` hängt einen Parameter an und liefert eine Markierung,
 * die erst am Ende in den dialektspezifischen Platzhalter bzw. (für die Vorschau) in ein Literal umgesetzt wird.
 * Bezeichner können kein NUL-Zeichen enthalten, die Markierung ist daher eindeutig.
 */
export class SqlBuilder {
  readonly params: CellValue[] = [];
  constructor(private d: Dialect) {}
  p(v: CellValue): string {
    this.params.push(v);
    return MARK;
  }
  finish(sqlWithMarks: string): { sql: string; params: CellValue[]; preview: string } {
    let i = 0;
    const sql = sqlWithMarks.replace(/\u0000/g, () => this.d.param(++i));
    let j = 0;
    const preview = sqlWithMarks.replace(/\u0000/g, () => this.d.literal(this.params[j++]));
    return { sql, params: this.params, preview };
  }
}
