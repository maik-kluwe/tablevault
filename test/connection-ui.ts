/* UI-Test des Verbindungsdialogs (Webview + echte Verbindungstests, ohne VS Code). */
import assert from 'node:assert/strict';
import { createDriver } from '../src/drivers';
import { connectionFromForm, DEFAULT_PORT } from '../src/connectionForm';
import { openWebview, shot } from './harness';
import { assertSafeTestTarget, testServer } from './guard';

async function main() {
  assertSafeTestTarget(['127.0.0.1']);
  const saved: any[] = [];
  let initMsg: any = { type: 'init', mode: 'new', values: { kind: 'mysql', name: '', host: 'localhost', port: '', user: '', database: '' }, defaultPorts: DEFAULT_PORT, connected: false };
  const host = async (m: any, send: (x: any) => Promise<void>) => {
    if (m.type === 'ready') return send(initMsg);
    if (m.type === 'test') {
      const cfg = connectionFromForm('t', m.form);
      const drv = createDriver(cfg, m.password);
      try {
        await send({ type: 'testResult', ok: true, message: `Connection successful: ${await drv.version()}` });
      } catch (e: any) {
        await send({ type: 'testResult', ok: false, message: `Connection failed: ${e.message}` });
      } finally {
        await drv.end();
      }
      return;
    }
    if (m.type === 'save') {
      connectionFromForm('id', m.form); // gleiche Prüfung wie im echten Dialog
      saved.push(m);
      return send({ type: 'info', message: 'saved' });
    }
  };

  // --- Neue Verbindung
  let w = await openWebview('connection.js', ['connection.css'], host);
  const p = w.page;
  await p.waitForSelector('button[data-kind=postgres]');
  await p.click('button[data-kind=postgres]');
  assert.equal(await p.getAttribute('button[data-kind=postgres]', 'aria-checked'), 'true');
  assert.equal(await p.inputValue('input[name=port]'), '5432', 'Port folgt dem Servertyp');
  assert.match(await p.locator('label', { hasText: 'Database' }).innerText(), /log in/);
  const pg = testServer('postgres');
  await p.fill('input[name=port]', String(pg.port));
  await p.fill('input[name=host]', pg.host);
  await p.fill('input[name=user]', pg.user);
  await p.fill('input[name=password]', 'wrong');
  await p.getByRole('button', { name: 'Test connection' }).click();
  await p.waitForSelector('.callout.error');
  assert.match(await p.locator('.callout.error').innerText(), /failed/);
  await p.fill('input[name=password]', pg.password);
  await p.getByRole('button', { name: 'Test connection' }).click();
  await p.waitForSelector('.callout.success');
  assert.match(await p.locator('.callout.success').innerText(), /PostgreSQL/);
  await p.screenshot({ path: shot('connection-new.png') });
  // Leerer Host → Fehlermeldung direkt am Feld, nichts wird gesendet
  await p.fill('input[name=host]', '');
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await p.waitForSelector('.field.invalid .ferror');
  assert.match(await p.locator('.ferror').innerText(), /Host is missing/);
  assert.equal(saved.length, 0);
  assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('name')), 'host', 'Fokus springt ins fehlerhafte Feld');
  await p.fill('input[name=host]', pg.host);
  await p.fill('input[name=name]', 'Lokal PG');
  await p.locator('input[name=password]').press('Enter'); // Enter = Speichern und verbinden
  await p.waitForFunction(() => document.querySelector('.callout[role=status]')?.textContent === 'saved');
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].form, { kind: 'postgres', name: 'Lokal PG', host: pg.host, port: String(pg.port), user: pg.user, database: '' });
  assert.equal(saved[0].connect, true);
  assert.equal(saved[0].password, pg.password);
  assert.deepEqual(w.errors, []);
  await w.close();

  // --- Duplizieren: Werte vorbelegt, Passwortfeld leer = vom Original übernehmen
  initMsg = { type: 'init', mode: 'duplicate', values: { kind: 'mysql', name: 'Shop (copy)', host: 'db1', port: '3306', user: 'shop', database: 'shop' }, defaultPorts: DEFAULT_PORT, connected: false };
  w = await openWebview('connection.js', ['connection.css'], host);
  await w.page.waitForSelector('input[name=password]');
  assert.equal(await w.page.inputValue('input[name=name]'), 'Shop (copy)');
  assert.match((await w.page.getAttribute('input[name=password]', 'placeholder')) ?? '', /original/);
  assert.equal(await w.page.locator('h1').innerText(), 'Duplicate Connection');
  await w.page.getByRole('button', { name: 'Save', exact: true }).click();
  await w.page.waitForFunction(() => document.querySelector('.callout[role=status]')?.textContent === 'saved');
  assert.equal(saved[1].password, '');
  assert.equal(saved[1].connect, false);
  await w.page.screenshot({ path: shot('connection-duplicate.png') });
  await w.close();

  // --- Bearbeiten einer aktiven Verbindung: Hinweis + „ohne Passwort“ möglich
  initMsg = { ...initMsg, mode: 'edit', values: { ...initMsg.values, name: 'Shop' }, connected: true };
  w = await openWebview('connection.js', ['connection.css'], host);
  await w.page.waitForSelector('input[name=clearPassword]');
  assert.match(await w.page.locator('.note-connected').innerText(), /disconnects/);
  await w.page.check('input[name=clearPassword]');
  assert.equal(await w.page.isDisabled('input[name=password]'), true);
  await w.page.getByRole('button', { name: 'Save', exact: true }).click();
  await w.page.waitForFunction(() => document.querySelector('.callout[role=status]')?.textContent === 'saved');
  assert.equal(saved[2].clearPassword, true);
  await w.close();
  console.log('Verbindungsdialog-UI-Test bestanden');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
