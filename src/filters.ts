import { Dialect, SqlBuilder } from './dialect';
import { ColumnFilter, TableMeta } from './types';
import { t } from './i18n';

/**
 * Übersetzt die Spaltenfilter in eine WHERE-Bedingung (UND-verknüpft).
 *   text      → Spalte enthält „text“ (ohne Groß-/Kleinschreibung)
 *   =text     → gleich         !=text, <>text → ungleich
 *   >, <, >=, <= text → Vergleich
 *   NULL / !NULL → ist (nicht) NULL
 * Werte werden immer als Parameter übergeben.
 */
export function buildFilterWhere(d: Dialect, b: SqlBuilder, meta: TableMeta, filters: ColumnFilter[] | undefined): string {
  if (!filters || filters.length === 0) return '';
  if (filters.length > 50) throw new Error(t('Too many filters.'));
  const names = new Set(meta.columns.map((c) => c.name));
  const parts: string[] = [];
  for (const f of filters) {
    if (!f || typeof f.column !== 'string' || typeof f.text !== 'string') throw new Error(t('Invalid filter.'));
    if (!names.has(f.column)) throw new Error(t('Unknown column in filter: {0}', f.column));
    const text = f.text.trim();
    if (text === '') continue;
    const col = d.quoteId(f.column);
    const upper = text.toUpperCase();
    if (upper === 'NULL') {
      parts.push(`${col} IS NULL`);
      continue;
    }
    if (upper === '!NULL') {
      parts.push(`${col} IS NOT NULL`);
      continue;
    }
    const m = /^(<=|>=|<>|!=|=|<|>)\s*(.*)$/s.exec(text);
    if (m) {
      const op = m[1] === '!=' ? '<>' : m[1];
      parts.push(`${col} ${op} ${b.p(m[2])}`);
      continue;
    }
    const pattern = '%' + text.replace(/[!%_]/g, (c) => '!' + c) + '%';
    parts.push(d.containsExpr(col, b.p(pattern)));
  }
  return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
}
