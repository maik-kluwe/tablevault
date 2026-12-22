import { Driver, SafetyAbort } from './drivers/driver';
import { insertRevert } from './writePlan';
import { t } from './i18n';
import { PlannedStatement, TableMeta } from './types';

export { SafetyAbort };

export interface ExecutedStatement {
  preview: string;
  revert: string | null;
}

/** Kennzeichen der Tabellenstruktur, um Schemaänderungen zwischen Laden und Ausführen zu erkennen. */
export function metaSignature(m: TableMeta): string {
  return JSON.stringify([m.engine, m.keyColumns, m.columns.map((c) => [c.name, c.columnType, c.nullable, c.extra])]);
}

/**
 * Führt alle Anweisungen in EINER Transaktion aus.
 * Abbruch mit vollständigem ROLLBACK, wenn
 *  - sich die Tabellenstruktur seit dem Laden geändert hat,
 *  - eine Anweisung nicht genau eine Zeile trifft,
 *  - der Server Warnungen meldet (z. B. abgeschnittene oder umgewandelte Werte),
 *  - irgendein Fehler auftritt.
 */
export async function executePlan(driver: Driver, meta: TableMeta, plan: PlannedStatement[]): Promise<ExecutedStatement[]> {
  const current = await driver.loadTableMeta(meta.ref);
  if (metaSignature(current) !== metaSignature(meta)) {
    throw new SafetyAbort(t('The table structure has changed since it was loaded. Please open the table again.'));
  }
  if (current.readOnlyReason) throw new SafetyAbort(current.readOnlyReason);

  return driver.transaction(meta.ref.database, async (tx) => {
    const done: ExecutedStatement[] = [];
    for (let i = 0; i < plan.length; i++) {
      const st = plan[i];
      const res = await tx.exec(st.sql, st.params);
      if (res.affectedRows !== 1) {
        throw new SafetyAbort(
          res.affectedRows === 0
            ? t('Statement {0} ({1}) matched no row: the row has probably been changed or deleted in the meantime.', i + 1, st.description)
            : t('Statement {0} ({1}) would have affected {2} rows.', i + 1, st.description, res.affectedRows),
        );
      }
      if (res.warnings.length) {
        throw new SafetyAbort(t('Statement {0} ({1}) produced warnings: {2}', i + 1, st.description, res.warnings.join('; ')));
      }
      const revert =
        st.kind === 'insert' ? insertRevert(driver.dialect, meta, st.insertValues ?? {}, res.returned, res.insertId) : st.revert;
      done.push({ preview: st.preview, revert });
    }
    return done;
  });
}
