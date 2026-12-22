/* UI-Test der Benutzerverwaltung (Webview + echtes Backend, ohne VS Code). Aufruf: node out-test/users-ui.js mysql|postgres */
import assert from 'node:assert/strict';
import { createDriver } from '../src/drivers';
import { createUserAdmin } from '../src/users';
import { DbKind } from '../src/types';
import { reviewStatements, usersInit } from '../src/ui/model';
import { openWebview, shot } from './harness';
import { assertSafeTestTarget, testServer } from './guard';

async function main() {
  assertSafeTestTarget(['127.0.0.1']);
  const kind = (process.argv[2] ?? 'postgres') as DbKind;
  const t = testServer(kind);
  const drv = createDriver({ id: 'x', name: 'Test', kind, host: t.host, port: t.port, user: t.user }, t.password);
  const ua = createUserAdmin(drv);
  const DB = 'tv_users_ui';
  if (kind === 'mysql') {
    await drv.execAdmin(null, `DROP DATABASE IF EXISTS ${DB}`);
    await drv.execAdmin(null, `CREATE DATABASE ${DB}`);
    await drv.execAdmin(null, `DROP USER IF EXISTS 'anna'@'localhost'`);
  } else {
    await drv.execAdmin(null, `DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await drv.execAdmin(null, `DROP ROLE IF EXISTS anna`);
    await drv.execAdmin(null, `CREATE DATABASE ${DB}`);
    await drv.execAdmin(DB, `CREATE TABLE public.t1 (id int primary key)`);
  }
  let plan: any = null;
  const mode = { canWrite: true, reason: '', connName: 'Test', kind };
  const { page, errors, close } = await openWebview('users.js', ['users.css'], async (m, send) => {
    if (m.type === 'ready') await send(await usersInit(ua, mode));
    else if (m.type === 'describe') await send({ type: 'describe', id: m.id, lines: await ua.describe(m.id) });
    else if (m.type === 'schemas') await send({ type: 'schemas', database: m.database, schemas: await ua.listSchemas(m.database) });
    else if (m.type === 'privileges') await send({ type: 'privileges', id: m.id, scopeKey: m.scopeKey, ...(await ua.loadPrivileges(m.id, m.scope)) });
    else if (m.type === 'review') { plan = await ua.plan(m.changes); await send({ type: 'review', planId: 'p', statements: reviewStatements(plan) }); }
    else if (m.type === 'apply') { await ua.execute(plan); await send({ type: 'applied', message: 'Executed.' }); await send(await usersInit(ua, mode)); }
  });
  await page.waitForSelector('.uitem');

  // 1) Neuen Benutzer anlegen
  await page.getByRole('button', { name: 'New user' }).first().click();
  await page.locator('.form input[type=text]').first().fill('anna');
  await page.locator('.form input[type=password]').nth(0).fill('Sehr-geheim-1');
  await page.locator('.form input[type=password]').nth(1).fill('Sehr-geheim-1');
  await page.locator('.dialog').getByRole('button', { name: 'Queue' }).click();
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.waitForSelector('.dialog');
  const prev = await page.locator('.stmt pre').allInnerTexts();
  assert.ok(prev[0].includes("'********'") && !prev[0].includes('Sehr'), prev[0]);
  await page.getByRole('button', { name: 'Execute…' }).click();
  await page.waitForSelector('.statusbar .msg.success');

  // 2) Rechte vergeben
  await page.locator('.uitem', { hasText: kind === 'mysql' ? 'anna@localhost' : 'anna' }).click();
  await page.locator('.details select').first().selectOption(kind === 'mysql' ? DB : DB);
  if (kind === 'postgres') {
    await page.waitForFunction(() => document.querySelectorAll('.details select').length === 2 && document.querySelectorAll('.details select')[1].querySelectorAll('option').length > 1);
    await page.locator('.details select').nth(1).selectOption('public');
  }
  await page.waitForSelector('.pgroup');
  // Schnellauswahl „Nur lesen“ setzt SELECT, ein Klick auf „Zurücknehmen“ in der Liste nimmt es wieder weg
  await page.locator('.presets .chip', { hasText: 'Read only' }).click();
  assert.equal(await page.locator('.pitem').count(), 1);
  assert.match(await page.locator('.pitem').innerText(), /\+(Tables )?SELECT/);
  assert.equal(await page.locator('.presets .chip.active', { hasText: 'Read only' }).count(), 1);
  await page.locator('.pitem button[title="Undo this change"]').click();
  assert.equal(await page.locator('.pitem').count(), 0);
  // Suche filtert die Liste
  await page.fill('input.search', 'ann');
  assert.equal(await page.locator('.ulist .uitem').count(), 1);
  await page.fill('input.search', '');
  const dataGroup = page.locator('.pgroup', { hasText: kind === 'mysql' ? 'Data' : 'All tables' }).first();
  await dataGroup.locator('label.check', { hasText: /^ ?SELECT/ }).locator('input').click();
  await dataGroup.locator('label.check', { hasText: /^ ?INSERT/ }).locator('input').click();
  if (kind === 'postgres') {
    const schemaGroup = page.locator('.pgroup').filter({ has: page.locator('.gtitle', { hasText: /^Schema$/ }) });
    await schemaGroup.locator('label.check', { hasText: 'USAGE' }).locator('input').click();
  }
  await page.screenshot({ path: shot(`users-${kind}.png`) });
  await page.getByRole('button', { name: /Review changes/ }).click();
  await page.waitForSelector('.dialog');
  console.log((await page.locator('.stmt pre').allInnerTexts()).join('\n'));
  await page.screenshot({ path: shot(`users-review-${kind}.png`) });
  await page.getByRole('button', { name: 'Execute…' }).click();
  await page.waitForSelector('.statusbar .msg.success');
  const scope: any = kind === 'mysql' ? { level: 'database', database: DB } : { level: 'schema', database: DB, schema: 'public' };
  const st = (await ua.loadPrivileges(kind === 'mysql' ? JSON.stringify(['anna', 'localhost']) : 'anna', scope)).state;
  assert.equal(st[kind === 'mysql' ? 'SELECT' : 'tables:SELECT'], true);
  assert.equal(st[kind === 'mysql' ? 'INSERT' : 'tables:INSERT'], true);

  // 3) Löschen vormerken + ausführen
  await page.locator('.uitem', { hasText: kind === 'mysql' ? 'anna@localhost' : 'anna' }).click();
  await page.getByRole('button', { name: 'Delete user…' }).click();
  if (kind === 'postgres') {
    await drv.execAdmin(DB, 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anna');
    await drv.execAdmin(DB, 'REVOKE ALL ON SCHEMA public FROM anna');
  }
  await page.getByRole('button', { name: /Review changes/ }).click();
  await page.waitForSelector('.dialog');
  await page.getByRole('button', { name: 'Execute…' }).click();
  await page.waitForSelector('.statusbar .msg.success');
  assert.ok(!(await ua.listUsers()).some((u) => u.name === 'anna'));

  assert.deepEqual(errors, []);
  await close();

  // Laden schlägt fehl (z. B. keine Rechte auf mysql.user): Fehlermeldung statt endlos „Lade…“
  const failing = await openWebview('users.js', ['users.css'], async (m) => {
    if (m.type === 'ready') throw new Error('SELECT command denied to user');
  });
  await failing.page.waitForSelector('.statusbar .msg.error');
  assert.match(await failing.page.locator('.statusbar .msg').innerText(), /denied/);
  await failing.close();
  console.log(`Benutzer-UI-Test (${kind}) bestanden`);
  if (kind === 'mysql') await drv.execAdmin(null, `DROP DATABASE ${DB}`);
  else await drv.execAdmin(null, `DROP DATABASE ${DB} WITH (FORCE)`);
  await drv.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
