import { Dialect, SqlBuilder } from './dialect';
import { t } from './i18n';
import { CellValue, ChangeSet, ColumnMeta, PlannedStatement, Row, TableMeta } from './types';

/**
 * Baut aus den Änderungswünschen des Webviews die SQL-Anweisungen.
 * Zentrale Sicherheitsstelle: jeder Wunsch wird gegen die Tabellenstruktur geprüft, und es entstehen
 * ausschließlich parametrisierte Anweisungen, die über den Schlüssel genau eine Zeile treffen.
 */
export function buildPlan(d: Dialect, meta: TableMeta, rows: Row[], changes: ChangeSet): PlannedStatement[] {
  if (meta.readOnlyReason) throw new Error(meta.readOnlyReason);
  const keyCols = meta.keyColumns;
  if (!keyCols || keyCols.length === 0) throw new Error(t('There is no key.'));

  const colIndex = new Map(meta.columns.map((c, i) => [c.name, i]));
  const col = (name: string): ColumnMeta => {
    const i = colIndex.get(name);
    if (i === undefined) throw new Error(t('Unknown column: {0}', name));
    return meta.columns[i];
  };
  const checkValue = (c: ColumnMeta, v: unknown): string | null => {
    if (!c.editable) throw new Error(t('Column {0} is not editable.', c.name));
    if (v === null) {
      if (!c.nullable) throw new Error(t('Column {0} must not be NULL.', c.name));
      return null;
    }
    if (typeof v !== 'string') throw new Error(t('Invalid value for {0}.', c.name));
    return v;
  };
  const getRow = (idx: unknown): Row => {
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= rows.length) {
      throw new Error(t('Invalid row number.'));
    }
    return rows[idx];
  };
  const orig = (row: Row, name: string): CellValue => row[colIndex.get(name)!];
  const q = (n: string) => d.quoteId(n);
  const table = d.table(meta.ref);
  const plan: PlannedStatement[] = [];
  const touched = new Set<number>();

  // Schlüsselbedingung (Schlüsselspalten sind immer NOT NULL, daher reicht `=`)
  const keyWhere = (b: SqlBuilder, row: Row, values?: Record<string, CellValue>) =>
    keyCols.map((k) => `${q(k)} = ${b.p(values && k in values ? values[k] : orig(row, k))}`);
  // Bisherigen Wert prüfen: direkt oder – wo das unzuverlässig ist – über die Textform.
  // Textspalten (MySQL) mit binärer Sortierregel, damit auch Änderungen der Groß-/Kleinschreibung auffallen.
  const sameAsBefore = (b: SqlBuilder, c: ColumnMeta, v: CellValue) => {
    if (!c.comparable) return d.textEq(q(c.name), b.p(v));
    const lhs = c.binaryCollation && /^[a-z0-9_]+$/i.test(c.binaryCollation) ? `${q(c.name)} COLLATE ${c.binaryCollation}` : q(c.name);
    return d.nullSafeEq(lhs, b.p(v));
  };
  const keyLabel = (row: Row) => keyCols.map((k) => `${k}=${display(orig(row, k))}`).join(', ');

  // ---- UPDATE ----
  for (const u of changes.updates ?? []) {
    const row = getRow(u.row);
    if (touched.has(u.row)) throw new Error(t('A row was changed more than once.'));
    touched.add(u.row);
    const names = Object.keys(u.values ?? {});
    if (names.length === 0) continue;

    const newValues: Record<string, CellValue> = {};
    for (const n of names) newValues[n] = checkValue(col(n), u.values[n]);

    const b = new SqlBuilder(d);
    const set = names.map((n) => `${q(n)} = ${b.p(newValues[n])}`);
    const where = keyWhere(b, row);
    // Erkennung fremder Änderungen: die bisherigen Werte der geänderten Spalten müssen noch stimmen.
    for (const n of names) {
      if (keyCols.includes(n)) continue;
      where.push(sameAsBefore(b, col(n), orig(row, n)));
    }
    const st = b.finish(`UPDATE ${table} SET ${set.join(', ')} WHERE ${where.join(' AND ')}`);

    // Rückgängig: alte Werte zurück, Zeile über den (ggf. neuen) Schlüssel finden
    const rb = new SqlBuilder(d);
    const revSet = names.map((n) => `${q(n)} = ${rb.p(orig(row, n))}`);
    const revWhere = keyWhere(rb, row, newValues);
    const revert = rb.finish(`UPDATE ${table} SET ${revSet.join(', ')} WHERE ${revWhere.join(' AND ')};`).preview;

    plan.push({ kind: 'update', description: t('Update ({0}): {1}', keyLabel(row), names.join(', ')), ...st, preview: st.preview + ';', revert });
  }

  // ---- DELETE ----
  for (const idx of changes.deletes ?? []) {
    const row = getRow(idx);
    if (touched.has(idx)) throw new Error(t('A row is to be updated and deleted at the same time.'));
    touched.add(idx);
    const b = new SqlBuilder(d);
    const where = keyWhere(b, row);
    // Nur löschen, wenn die Zeile noch genau so aussieht wie angezeigt.
    meta.columns.forEach((c, i) => {
      if (keyCols.includes(c.name) || c.isGenerated) return;
      where.push(sameAsBefore(b, c, row[i]));
    });
    const st = b.finish(`DELETE FROM ${table} WHERE ${where.join(' AND ')}`);

    const rb = new SqlBuilder(d);
    const insertable = meta.columns.map((c, i) => ({ c, v: row[i] })).filter((x) => !x.c.isGenerated);
    const revert = rb.finish(
      `INSERT INTO ${table} (${insertable.map((x) => q(x.c.name)).join(', ')}) VALUES (${insertable.map((x) => rb.p(x.v)).join(', ')});`,
    ).preview;
    plan.push({ kind: 'delete', description: t('Delete ({0})', keyLabel(row)), ...st, preview: st.preview + ';', revert });
  }

  // ---- INSERT ----
  for (const ins of changes.inserts ?? []) {
    const names = Object.keys(ins.values ?? {});
    const values: Record<string, string | null> = {};
    for (const n of names) values[n] = checkValue(col(n), ins.values[n]);
    for (const c of meta.columns) {
      if (c.name in values || c.nullable || c.autoIncrement || c.isGenerated) continue;
      if (c.defaultValue === null) throw new Error(t('New row: column {0} needs a value.', c.name));
    }
    const b = new SqlBuilder(d);
    let sql = names.length
      ? `INSERT INTO ${table} (${names.map(q).join(', ')}) VALUES (${names.map((n) => b.p(values[n])).join(', ')})`
      : d.kind === 'postgres'
        ? `INSERT INTO ${table} DEFAULT VALUES`
        : `INSERT INTO ${table} () VALUES ()`;
    if (d.supportsReturning) sql += ` RETURNING ${keyCols.map(q).join(', ')}`;
    const st = b.finish(sql);
    plan.push({
      kind: 'insert',
      description: t('Insert: {0}', names.length ? names.join(', ') : t('(default values only)')),
      ...st,
      preview: st.preview + ';',
      revert: null,
      insertValues: values,
    });
  }

  if (plan.length === 0) throw new Error(t('There are no changes.'));
  // Zuerst löschen, dann ändern, dann einfügen – so kollidieren frei gewordene Schlüssel nicht.
  const order = { delete: 0, update: 1, insert: 2 } as const;
  return plan.sort((a, b) => order[a.kind] - order[b.kind]);
}

/**
 * Rückgängig-SQL für ein ausgeführtes INSERT.
 * `returned`: vom Server zurückgegebene Schlüsselwerte (Postgres RETURNING); `insertId`: MySQL AUTO_INCREMENT.
 */
export function insertRevert(
  d: Dialect,
  meta: TableMeta,
  values: Record<string, string | null>,
  returned?: Record<string, CellValue> | null,
  insertId?: string | number | null,
): string | null {
  const b = new SqlBuilder(d);
  const parts: string[] = [];
  for (const k of meta.keyColumns ?? []) {
    const c = meta.columns.find((x) => x.name === k)!;
    let v: CellValue | undefined;
    if (returned && returned[k] !== undefined && returned[k] !== null) v = returned[k];
    else if (k in values && values[k] !== null) v = values[k];
    else if (c.autoIncrement && insertId) v = String(insertId);
    if (v === undefined) return null;
    parts.push(`${d.quoteId(k)} = ${b.p(v)}`);
  }
  if (!parts.length) return null;
  return b.finish(`DELETE FROM ${d.table(meta.ref)} WHERE ${parts.join(' AND ')};`).preview;
}

function display(v: CellValue): string {
  if (v === null) return 'NULL';
  if (Buffer.isBuffer(v)) return '0x' + v.toString('hex');
  return v.length > 40 ? v.slice(0, 40) + '…' : v;
}
