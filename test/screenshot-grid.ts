/* Screenshots des Rasters mit Beispieldaten (ohne Datenbank) – zum Beurteilen der Optik. Aufruf: node out-test/shot.js [name] */
import { openWebview, shot } from './harness';
import { DARK, LIGHT } from './theme';

const cols = [
  { name: 'id', type: 'int(11) unsigned', nullable: false, editable: true, binary: false, generated: false, autoIncrement: true, hasDefault: true, defaultValue: null, key: true, numeric: true },
  { name: 'customer', type: 'varchar(80)', nullable: false, editable: true, binary: false, generated: false, autoIncrement: false, hasDefault: false, defaultValue: null, key: false, numeric: false },
  { name: 'email', type: 'varchar(120)', nullable: true, editable: true, binary: false, generated: false, autoIncrement: false, hasDefault: true, defaultValue: null, key: false, numeric: false },
  { name: 'city', type: 'varchar(50)', nullable: true, editable: true, binary: false, generated: false, autoIncrement: false, hasDefault: true, defaultValue: null, key: false, numeric: false },
  { name: 'revenue', type: 'decimal(12,2)', nullable: false, editable: true, binary: false, generated: false, autoIncrement: false, hasDefault: true, defaultValue: '0.00', key: false, numeric: true },
  { name: 'active', type: 'tinyint(1)', nullable: false, editable: true, binary: false, generated: false, autoIncrement: false, hasDefault: true, defaultValue: '1', key: false, numeric: true },
  { name: 'created', type: 'datetime', nullable: false, editable: true, binary: false, generated: false, autoIncrement: false, hasDefault: true, defaultValue: 'current_timestamp()', key: false, numeric: false },
  { name: 'note', type: 'text', nullable: true, editable: true, binary: false, generated: false, autoIncrement: false, hasDefault: true, defaultValue: null, key: false, numeric: false },
  { name: 'token', type: 'binary(16)', nullable: true, editable: false, binary: true, generated: false, autoIncrement: false, hasDefault: true, defaultValue: null, key: false, numeric: false },
];
const names = ['Acme Ltd', 'Smith & Sons', 'Weber Bakery', 'Fisher IT', 'Wagner Build', 'Baker Consulting', 'Harbor Inc', 'North Logistics', 'Cook Media', 'Judge Partners'];
const orte = ['Berlin', 'London', null, 'Munich', 'Vienna', 'Zurich', null, 'Dublin'];
const rows = Array.from({ length: 40 }, (_, i) => [
  String(i + 1),
  names[i % names.length],
  i % 5 === 3 ? null : `contact${i + 1}@${names[i % names.length].toLowerCase().replace(/[^a-z]/g, '')}.example`,
  orte[i % orte.length],
  (Math.round((i * 1234.567 + 99.9) * 100) / 100).toFixed(2),
  i % 4 === 0 ? '0' : '1',
  `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')} 09:${String(i % 60).padStart(2, '0')}:00`,
  i % 3 === 0 ? null : i % 3 === 1 ? 'Call back arranged' : 'A very long note with many details about the customer that does not fit the column and gets cut off',
  i % 6 === 0 ? null : { bin: '0x' + (i * 2654435761 >>> 0).toString(16).toUpperCase().padStart(8, '0') + 'A1B2C3D4E5F60718' },
]);

async function main() {
  const name = process.argv[2] ?? 'grid';
  for (const [themeName, theme] of [['dark', DARK], ['light', LIGHT]] as const) {
    const w = await openWebview('grid.js', ['grid.css'], async (m, send) => {
      if (m.type === 'ready') {
        await send({ type: 'init', title: 'shop.customers', columns: cols, mode: { canWrite: true, reason: '', connName: 'Local MariaDB' } });
        await send({ type: 'page', pageToken: 1, offset: 0, limit: 200, hasMore: true, rows, sort: { column: 'revenue', dir: 'DESC' }, filters: [] });
      }
    }, { theme, width: 1400, height: 760 });
    const p = w.page;
    await p.waitForSelector('td.cell');
    // Etwas Interaktion: eine Zelle geändert, eine Zeile gelöscht, eine neue Zeile, Auswahl
    await p.locator('tbody tr:nth-child(2) td.cell').nth(3).dblclick();
    await p.keyboard.press('Control+A');
    await p.keyboard.type('Oxford');
    await p.keyboard.press('Enter');
    await p.locator('tbody tr:nth-child(4) td.cell').nth(1).click();
    await p.locator('button[title="Delete row"]').click();
    await p.locator('tbody tr:nth-child(6) td.cell').nth(4).click();
    await p.screenshot({ path: shot(`${name}-${themeName}.png`) });
    // Zweiter Zustand: Filterleiste, neue Zeile, Zelle im Bearbeiten
    await p.locator('button[title="Add filter row"]').click();
    await p.keyboard.type('Berlin');
    await p.locator('button[title="New row"]').click();
    await p.locator('tbody tr:first-child td.cell').nth(1).dblclick();
    await p.keyboard.type('New customer');
    await p.screenshot({ path: shot(`${name}-${themeName}-2.png`), clip: { x: 0, y: 0, width: 1400, height: 330 } });
    if (w.errors.length) console.log(w.errors);
    await w.close();
  }
  console.log('Screenshots erstellt');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
