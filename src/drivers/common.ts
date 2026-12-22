import { Dialect, SqlBuilder } from '../dialect';
import { buildFilterWhere } from '../filters';
import { ColumnMeta, PageRequest, Row, TableMeta } from '../types';
import { t } from '../i18n';

/** Gemeinsame Begründungen, warum eine Tabelle schreibgeschützt ist. */
// Getters and functions: the translation is only wired up on activation, after this module has loaded.
export const READ_ONLY = {
  get view() {
    return t('Views are read-only.');
  },
  get foreign() {
    return t('Foreign tables are read-only.');
  },
  get noKey() {
    return t('The table has no primary key and no unique key without NULL, so rows cannot be addressed safely.');
  },
  engine: (engine: string | null) => t('The engine {0} does not support transactions, so changes could not be rolled back.', engine ?? t('unknown')),
};

/** Einheitliche Meldung, wenn eine Lese-Abfrage das Zeitlimit überschreitet. */
export function timeoutError(ms: number): Error {
  return new Error(t('Query cancelled after {0} s (time limit). Narrow the filters or raise the limit in the settings (tablevault.queryTimeoutSeconds).', Math.round(ms / 1000)));
}

/** Zeitlimit normalisieren: ganze Millisekunden, 0 = keins. */
export const timeoutMs = (req: PageRequest) => Math.max(0, Math.floor(Number(req.timeoutMs) || 0));

/** Primärschlüssel, sonst ein eindeutiger Index, dessen Spalten alle NOT NULL sind. */
export function pickKey(uniqueIdx: Map<string, string[]>, columns: ColumnMeta[], primaryName: string | null) {
  if (primaryName && uniqueIdx.has(primaryName)) return { name: primaryName, cols: uniqueIdx.get(primaryName)! };
  for (const [name, cols] of uniqueIdx) {
    if (cols.every((cn) => columns.find((c) => c.name === cn)?.nullable === false)) return { name, cols };
  }
  return null;
}

/**
 * Baut die Abfrage für eine Seite des Rasters (beide Dialekte):
 * SELECT aller Spalten, Spaltenfilter, Sortierung (+ Schlüssel für stabiles Blättern), LIMIT n+1 zum Erkennen weiterer Seiten.
 */
export function buildPageQuery(d: Dialect, meta: TableMeta, req: PageRequest) {
  const b = new SqlBuilder(d);
  let sql = `SELECT ${meta.columns.map((c) => d.quoteId(c.name)).join(', ')} FROM ${d.table(meta.ref)}`;
  sql += buildFilterWhere(d, b, meta, req.filters);

  const names = new Set(meta.columns.map((c) => c.name));
  const order: string[] = [];
  if (req.sort) {
    if (!names.has(req.sort.column)) throw new Error(t('Invalid sort order.'));
    order.push(`${d.quoteId(req.sort.column)} ${req.sort.dir === 'DESC' ? 'DESC' : 'ASC'}`);
  }
  for (const k of meta.keyColumns ?? []) if (!req.sort || req.sort.column !== k) order.push(d.quoteId(k));
  if (order.length) sql += ` ORDER BY ${order.join(', ')}`;

  const limit = Math.min(5000, Math.max(1, Math.floor(Number(req.limit) || 200)));
  const offset = Math.max(0, Math.floor(Number(req.offset) || 0));
  sql += ` LIMIT ${limit + 1} OFFSET ${offset}`;
  return { ...b.finish(sql), limit };
}

/** Wandelt die Rohzeilen (eine Zeile mehr als angefordert) in die Seite um. */
export function toPage(raw: unknown[][], limit: number, cell: (v: unknown, col: ColumnMeta) => Row[number], meta: TableMeta) {
  const rows: Row[] = raw.slice(0, limit).map((r) => r.map((v, i) => (v === null || v === undefined ? null : cell(v, meta.columns[i]))));
  return { rows, hasMore: raw.length > limit };
}
