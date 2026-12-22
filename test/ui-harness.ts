/* End-to-End-Test des Webviews mit echtem Datenbank-Backend (ohne VS Code; Bestätigungsdialog wird simuliert). */
import assert from 'node:assert/strict';
import { createDriver } from '../src/drivers';
import { buildPlan } from '../src/writePlan';
import { executePlan } from '../src/executor';
import { columnsForWebview, reviewStatements, toDisplay } from '../src/ui/model';
import { openWebview, shot } from './harness';
import { assertSafeTestTarget, testServer } from './guard';


const DB = 'tablevault_ui';
async function main() {
  assertSafeTestTarget(['127.0.0.1']);
  const t = testServer('mysql');
  const drv = createDriver({ id: 'x', name: 'Test', host: t.host, port: t.port, user: t.user }, t.password);
  const pool = { query: async (sql: string): Promise<any[]> => [await drv.query(null, sql)], end: () => drv.end() };
  await pool.query(`DROP DATABASE IF EXISTS ${DB}`);
  await pool.query(`CREATE DATABASE ${DB}`);
  await pool.query(`CREATE TABLE ${DB}.kunden (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, ort VARCHAR(50) NULL, saldo DECIMAL(10,2) NOT NULL DEFAULT 0) ENGINE=InnoDB`);
  await pool.query(`INSERT INTO ${DB}.kunden (name, ort, saldo) VALUES ('Anna','Berlin',10.50),('Bernd',NULL,0),('Clara','Köln',99.99)`);

  const meta = await drv.loadTableMeta({ database: DB, schema: DB, table: 'kunden' });
  let rows: any[] = [];
  let token = 0;
  let plan: any = null;
  let clipboard = '';

  let send: (m: any) => Promise<void> = async () => undefined;
  const load = async (req: any) => {
    const r = await drv.fetchPage(meta, { offset: req?.offset ?? 0, limit: 200, sort: req?.sort, filters: req?.filters ?? [] });
    rows = r.rows;
    token++;
    await send({ type: 'page', pageToken: token, offset: req?.offset ?? 0, limit: 200, hasMore: r.hasMore, rows: rows.map((x) => x.map(toDisplay)), sort: req?.sort ?? null, filters: req?.filters ?? [] });
  };
  const { page, errors, close } = await openWebview('grid.js', ['grid.css'], async (m, s) => {
    send = s;
    if (m.type === 'ready') {
      await send({ type: 'init', title: `${DB}.kunden`, mode: { canWrite: true, reason: '', connName: 'Test' }, columns: columnsForWebview(meta) });
      await load({});
    } else if (m.type === 'copy') {
      clipboard = m.text;
    } else if (m.type === 'pasteRequest') {
      await send({ type: 'paste', text: clipboard });
    } else if (m.type === 'load') {
      await load(m.request);
    } else if (m.type === 'review') {
      assert.equal(m.pageToken, token);
      plan = buildPlan(drv.dialect, meta, rows, m.changes);
      await send({ type: 'review', planId: 'p1', statements: reviewStatements(plan) });
    } else if (m.type === 'apply') {
      await executePlan(drv, meta, plan);
      await send({ type: 'applied', message: 'Saved.' });
      await load({});
    }
  });
  await page.waitForSelector('td.cell');

  const cell = (r: number, c: number) => page.locator(`tbody tr:nth-child(${r}) td.cell:nth-of-type(${c + 2})`);

  // 0) Kopieren und Einfügen: Strg+C / Strg+V und Kontextmenü
  await cell(1, 1).click();
  await page.keyboard.press('Control+C');
  await page.waitForFunction(() => /copied/.test(document.querySelector('.statusbar .msg')?.textContent ?? ''));
  assert.equal(clipboard, 'Anna');
  await cell(3, 1).click();
  await page.keyboard.press('Control+V');
  await page.waitForFunction(() => document.querySelectorAll('td.changed').length === 1);
  assert.equal(await cell(3, 1).innerText(), 'Anna');
  await cell(2, 2).click(); // NULL-Zelle: Kopieren liefert leeren Text
  await cell(2, 2).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Copy/ }).click();
  assert.equal(clipboard, '');
  await cell(3, 1).click({ button: 'right' });
  clipboard = 'Zwischenablage';
  await page.screenshot({ path: shot('menu.png'), clip: { x: 0, y: 0, width: 700, height: 360 } });
  await page.getByRole('menuitem', { name: /Paste/ }).click();
  await page.waitForFunction(() => document.querySelector('td.changed')?.textContent === 'Zwischenablage');
  await page.getByRole('button', { name: 'Discard all changes' }).click();
  await page.waitForFunction(() => document.querySelectorAll('td.changed').length === 0);

  // 1) Zelle bearbeiten: Ort von Bernd (NULL) → Hamburg
  await cell(2, 2).dblclick();
  await page.keyboard.type('Hamburg');
  await page.keyboard.press('Enter');
  // 2) Saldo von Anna ändern, per Klick auf andere Zelle übernehmen
  await cell(1, 3).dblclick();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('11.75');
  await cell(3, 1).click(); // Klick außerhalb übernimmt den Wert und wählt Clara/name
  assert.equal(await page.locator('td.selected').innerText(), 'Clara');
  // 3) Clara löschen
  await page.getByRole('button', { name: 'Delete row' }).click();
  // 4) Neue Zeile
  await page.getByRole('button', { name: 'New row' }).click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Dora');
  await page.keyboard.press('Enter');

  const btn = page.getByRole('button', { name: 'Review changes' });
  assert.equal(await btn.locator('.count').innerText(), '4');
  await btn.click();
  await page.waitForSelector('.dialog');
  await page.screenshot({ path: shot('review.png') });
  const previews = await page.locator('.stmt pre').allInnerTexts();
  console.log(previews.join('\n'));
  assert.equal(previews.length, 4);
  await page.getByRole('button', { name: 'Execute…' }).click();
  await page.waitForSelector('.statusbar .msg.success');

  const [res] = await pool.query(`SELECT name, ort, saldo FROM ${DB}.kunden ORDER BY id`);
  console.log(res);
  assert.deepEqual(res.map((r: any) => [r.name, r.ort, r.saldo]), [['Anna', 'Berlin', '11.75'], ['Bernd', 'Hamburg', '0.00'], ['Dora', null, '0.00']]);

  // 5) Paging/Sortieren mit offenen Änderungen wird blockiert
  await cell(1, 1).dblclick();
  await page.keyboard.type('X');
  await page.keyboard.press('Enter');
  await page.locator('th', { hasText: 'saldo' }).click();
  assert.match(await page.locator('.statusbar .msg').innerText(), /unsaved changes/);
  await page.getByRole('button', { name: 'Discard all changes' }).click();

  // 6) Mehrere Filter
  await page.getByRole('button', { name: 'Add filter row' }).click();
  await page.locator('.filters select.fcol').nth(0).selectOption('ort');
  await page.keyboard.type('burg');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);
  await page.locator('.filters').getByRole('button', { name: 'Another filter row' }).click();
  await page.locator('.filters select.fcol').nth(1).selectOption('saldo');
  await page.locator('.filters input.ftext').nth(1).fill('>5');
  await page.locator('.filters').getByRole('button', { name: 'Apply' }).click();
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 0);
  await page.locator('.filters input.ftext').nth(1).fill('<5');
  await page.locator('.filters input.ftext').nth(1).press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);
  assert.equal(await page.locator('button.tbtn.active .count').innerText(), '2'); // Filter-Knopf zeigt 2 aktive Filter
  await page.screenshot({ path: shot('grid.png') });

  assert.deepEqual(errors, []);
  console.log('UI-Test bestanden');
  await close();
  await pool.query(`DROP DATABASE ${DB}`);
  await pool.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
