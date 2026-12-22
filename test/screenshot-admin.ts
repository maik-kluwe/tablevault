/* Screenshots von Benutzerverwaltung und Verbindungsdialog mit Beispieldaten (ohne Datenbank). Aufruf: node out-test/shot-admin.js [name] */
import { openWebview, shot } from './harness';
import { DARK, LIGHT } from './theme';

const users = [
  { id: '["root","localhost"]', label: 'root@localhost', name: 'root', host: 'localhost', isCurrent: false },
  { id: '["shop_app","10.0.0.%"]', label: 'shop_app@10.0.0.%', name: 'shop_app', host: '10.0.0.%', isCurrent: false },
  { id: '["shop_readonly","%"]', label: 'shop_readonly@%', name: 'shop_readonly', host: '%', isCurrent: false },
  { id: '["admin","localhost"]', label: 'admin@localhost', name: 'admin', host: 'localhost', isCurrent: true },
  { id: '["reporting","",]', label: 'reporting', name: 'reporting', host: '', isCurrent: false, isRole: true, usedBySelf: true },
  { id: '["backup","localhost"]', label: 'backup@localhost', name: 'backup', host: 'localhost', isCurrent: false },
];
const DB_DEFS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES', 'CREATE TEMPORARY TABLES', 'LOCK TABLES', 'CREATE VIEW', 'SHOW VIEW', 'CREATE ROUTINE', 'ALTER ROUTINE', 'EXECUTE', 'EVENT', 'TRIGGER', 'GRANT OPTION']
  .map((k) => ({ key: k, label: k, group: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(k) ? 'data' : k === 'GRANT OPTION' ? 'grant' : 'structure', dangerous: k === 'DROP' || k === 'GRANT OPTION' }));
const state: any = Object.fromEntries(DB_DEFS.map((d) => [d.key, ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'EXECUTE'].includes(d.key)]));

async function main() {
  const name = process.argv[2] ?? 'admin';
  for (const [themeName, theme] of [['dark', DARK], ['light', LIGHT]] as const) {
    // ---- Benutzerverwaltung
    const w = await openWebview('users.js', ['users.css'], async (m, send) => {
      if (m.type === 'ready') await send({ type: 'init', mode: { canWrite: true, reason: '', connName: 'Shop production', kind: 'mysql' }, users, scopes: [{ level: 'global' }, { level: 'database', database: 'shop' }, { level: 'database', database: 'shop_archive' }], attributeDefs: [], supportsHosts: true });
      if (m.type === 'describe') await send({ type: 'describe', id: m.id, lines: ["GRANT USAGE ON *.* TO `shop_app`@`10.0.0.%` IDENTIFIED BY PASSWORD '********'", 'GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON `shop`.* TO `shop_app`@`10.0.0.%`'] });
      if (m.type === 'privileges') await send({ type: 'privileges', id: m.id, scopeKey: m.scopeKey, defs: DB_DEFS, state, note: 'Table and column privileges only appear above under "Current privileges".' });
    }, { theme, width: 1300, height: 820 });
    const p = w.page;
    await p.waitForSelector('.uitem');
    await p.locator('.uitem', { hasText: 'shop_app' }).click();
    await p.locator('.details select').first().selectOption('shop');
    await p.waitForSelector('.pgroup');
    await p.locator('label.check', { hasText: /^ ?DELETE/ }).locator('input').click();
    await p.locator('label.check', { hasText: /^ ?CREATE VIEW/ }).locator('input').click();
    await p.waitForTimeout(100);
    await p.screenshot({ path: shot(`${name}-users-${themeName}.png`) });
    // Dialog "New user"
    await p.getByRole('button', { name: /New user/ }).click();
    await p.waitForTimeout(100);
    await p.screenshot({ path: shot(`${name}-users-new-${themeName}.png`) });
    if (w.errors.length) console.log(w.errors);
    await w.close();

    // ---- Verbindungsdialog
    const c = await openWebview('connection.js', ['connection.css'], async (m, send) => {
      if (m.type === 'ready') await send({ type: 'init', mode: 'edit', values: { kind: 'mysql', name: 'Shop production', host: 'db.shop.example', port: '3306', user: 'admin', database: '' }, defaultPorts: { mysql: 3306, postgres: 5432 }, connected: true });
      if (m.type === 'test') await send({ type: 'testResult', ok: true, message: 'Connection successful: 10.11.14-MariaDB' });
    }, { theme, width: 1300, height: 700 });
    await c.page.waitForSelector('input[name=host]');
    await c.page.getByRole('button', { name: 'Test connection' }).click();
    await c.page.waitForTimeout(150);
    await c.page.screenshot({ path: shot(`${name}-connection-${themeName}.png`) });
    if (c.errors.length) console.log(c.errors);
    await c.close();
  }
  console.log('Screenshots erstellt');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
