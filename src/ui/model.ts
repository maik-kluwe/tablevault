/* Daten, die an die Webviews gehen – an einer Stelle definiert, damit Panel und Tests dasselbe senden. */
import { t } from '../i18n';
import { UserAdmin } from '../users/types';
import { CellValue, TableMeta } from '../types';

export type DisplayCell = string | null | { bin: string };

/** Zahlentypen (MySQL/MariaDB und PostgreSQL) – werden im Raster rechtsbündig dargestellt. */
const NUMERIC = /^(tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real|int2|int4|int8|float4|float8|money|year)$/;

export function columnsForWebview(meta: TableMeta) {
  return meta.columns.map((c) => ({
    name: c.name,
    type: c.columnType,
    nullable: c.nullable,
    editable: c.editable,
    binary: c.isBinary,
    generated: c.isGenerated,
    autoIncrement: c.autoIncrement,
    hasDefault: c.defaultValue !== null || c.nullable || c.autoIncrement,
    defaultValue: c.defaultValue,
    key: meta.keyColumns?.includes(c.name) ?? false,
    numeric: NUMERIC.test(c.dataType),
  }));
}

export function toDisplay(v: CellValue): DisplayCell {
  if (v === null) return null;
  if (Buffer.isBuffer(v)) return { bin: v.length <= 32 ? '0x' + v.toString('hex').toUpperCase() : t('(binary, {0} bytes)', v.length) };
  return v;
}

export async function usersInit(admin: UserAdmin, mode: unknown) {
  const [users, scopes] = await Promise.all([admin.listUsers(), admin.scopes()]);
  return { type: 'init', mode, users, scopes, attributeDefs: admin.attributeDefs, supportsHosts: admin.supportsHosts };
}

/** Anweisungen für die Prüfansicht (ohne ausführbares SQL, Passwörter sind in `preview` maskiert). */
export function reviewStatements(list: { description: string; preview: string; kind?: string; warning?: string | null }[]) {
  return list.map((s) => ({ kind: s.kind ?? null, description: s.description, preview: s.preview, warning: s.warning ?? null }));
}
