// Zweiter Test im echten VS Code: PostgreSQL, Benutzerverwaltung, Themes, Verbindungsverwaltung, Fehlerfälle.
// Nur gegen lokale Wegwerf-Server (127.0.0.1:3307 / 5433). Aufruf: node test/vscode-real-2.mjs
// Voraussetzung: npm run build, npm run testdb:up, MariaDB-DB vsc_real (Tabelle personen), PG-DB vsc_pg (Tabelle personen).
import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const exe = process.env.VSCODE_EXE || path.join(process.env.LOCALAPPDATA ?? '', 'Programs/Microsoft VS Code/Code.exe');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-vsc2-'));
const userData = path.join(work, 'user'), extDir = path.join(work, 'ext'), ws = path.join(work, 'ws');
for (const d of [userData, extDir, ws, path.join(userData, 'User')]) fs.mkdirSync(d, { recursive: true });
const settingsFile = path.join(userData, 'User', 'settings.json');
const baseSettings = {
  'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false, 'update.mode': 'none',
  'telemetry.telemetryLevel': 'off', 'workbench.tips.enabled': false, 'window.dialogStyle': 'custom',
  'chat.disableAIFeatures': true, 'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.colorTheme': 'Default Dark Modern',
};
const setTheme = (t) => fs.writeFileSync(settingsFile, JSON.stringify({ ...baseSettings, 'workbench.colorTheme': t }));
setTheme('Default Dark Modern');
const shots = path.join(work, 'shots'); fs.mkdirSync(shots);
const results = [];
const rec = (name, ok, note = '') => { results.push({ name, ok, note }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${note}`); };

// Datenbankzugriff nur über docker exec auf die lokalen Testcontainer
const maria = (sql) => execFileSync('docker', ['exec', 'test-mariadb-1', 'mariadb', '-utest', '-ptest', '-N', '-B', '-e', sql]).toString().trim();
const pg = (sql, db = 'vsc_pg') => execFileSync('docker', ['exec', 'test-postgres-1', 'psql', '-U', 'test', '-d', db, '-At', '-c', sql]).toString().trim();
const MUSER = 'tv_tmp_m', PUSER = 'tv_tmp_p', PW = 'Geheim_Pw_77';
const cleanup = () => {
  try { maria(`DROP USER IF EXISTS '${MUSER}'@'localhost'`); } catch {}
  try { pg(`DROP ROLE IF EXISTS ${PUSER}`, 'postgres'); } catch {}
  try { pg(`UPDATE personen SET name='Bernd' WHERE id=2`); } catch {}
};
cleanup();

const app = await electron.launch({
  executablePath: exe,
  args: [`--extensionDevelopmentPath=${root}`, `--user-data-dir=${userData}`, `--extensions-dir=${extDir}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-gpu', ws],
});
const win = await app.firstWindow();
const consoleMsgs = [];
win.on('console', (m) => { if (['error', 'warning'].includes(m.type())) consoleMsgs.push(`[${m.type()}] ${m.location().url.slice(-40)} ${m.text().slice(0, 160)}`); });
win.on('pageerror', (e) => consoleMsgs.push(`[pageerror] ${e.message}`));
await win.waitForSelector('.monaco-workbench', { timeout: 60000 });
await win.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
const shot = (n) => win.screenshot({ path: path.join(shots, n + '.png') }).catch(() => {});
win.setDefaultTimeout(8000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function palette(cmd) {
  await win.locator('.statusbar').click({ position: { x: 600, y: 10 } }).catch(() => {});
  await win.keyboard.press('F1');
  await win.waitForSelector('.quick-input-widget:not([style*="display: none"]) input');
  await win.keyboard.type(cmd);
  await sleep(700);
  await win.keyboard.press('Enter');
}
async function webviewFrame(sel, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const f of win.frames()) { try { if (await f.locator(sel).count()) return f; } catch {} }
    await sleep(300);
  }
  return null;
}
const modal = () => win.locator('.monaco-dialog-box');
const row = (t) => win.locator('.monaco-list-row', { hasText: t });
const closeAll = async () => { await palette('View: Close All Editors'); await sleep(800); };
async function confirmModal(re = /Execute|Continue|Remove/) {
  await sleep(800);
  if (!(await modal().count())) return false;
  await modal().getByRole('button', { name: re }).first().click();
  await sleep(2500);
  return true;
}
async function ctxItem(rowText, label) {
  await row(rowText).first().click({ button: 'right' });
  await sleep(600);
  const it = win.locator('.context-view .action-label', { hasText: label });
  if (!(await it.count())) { await win.keyboard.press('Escape'); return false; }
  await it.first().click();
  return true;
}
async function addConnection({ kind, name, port, user, password, test = false }) {
  await palette('TableVault: Add Connection');
  const f = await webviewFrame('input[name=host]');
  if (!f) throw new Error('kein Dialog');
  if (kind === 'postgres') await f.locator('button[data-kind=postgres]').click();
  await f.fill('input[name=host]', '127.0.0.1');
  await f.fill('input[name=port]', String(port));
  await f.fill('input[name=user]', user);
  await f.fill('input[name=password]', password);
  await f.fill('input[name=name]', name);
  return f;
}

try {
  await sleep(4000);
  await win.locator('.activitybar .action-item a[aria-label*="TableVault"]').first().click().catch(() => {});
  await sleep(1200);

  // ---------- 1. PostgreSQL ----------
  let f = await addConnection({ kind: 'postgres', name: 'PG Test', port: 5433, user: 'test', password: 'test' });
  rec('PG: Port folgt Servertyp 5432->5433 manuell gesetzt', (await f.inputValue('input[name=port]')) === '5433');
  await f.getByRole('button', { name: 'Save and connect' }).click();
  await sleep(4500);
  await shot('p1-pg-verbunden');
  rec('PG: Verbindung im Baum + aufgeklappt (Datenbank vsc_pg)', (await row('PG Test').count()) > 0 && (await row('vsc_pg').count()) > 0);
  await row('vsc_pg').first().click(); await sleep(1500);
  rec('PG: Schema "public" unter Datenbank', (await row('public').count()) > 0);
  await row('public').first().click(); await sleep(1500);
  rec('PG: Tabelle "personen" unter Schema', (await row('personen').count()) > 0);
  await shot('p2-pg-baum');
  await row('personen').first().click();
  let gf = await webviewFrame('td.cell');
  await sleep(2000);
  rec('PG: Raster zeigt Zeilen', !!gf && (await gf.locator('td', { hasText: 'Anna' }).count()) > 0);
  if (gf) {
    await app.evaluate(({ clipboard }) => clipboard.writeText('leer'));
    await gf.locator('td.cell', { hasText: /^Anna/ }).first().click();
    await win.keyboard.press('Control+C'); await sleep(700);
    rec('PG: Strg+C kopiert Zelle', (await app.evaluate(({ clipboard }) => clipboard.readText())) === 'Anna');
    await app.evaluate(({ clipboard }) => clipboard.writeText('PgPaste'));
    await gf.locator('td.cell', { hasText: /^Cora/ }).first().click();
    await win.keyboard.press('Control+V'); await sleep(900);
    rec('PG: Strg+V merkt Änderung vor', (await gf.locator('td.changed', { hasText: 'PgPaste' }).count()) === 1);
    await gf.locator('td.cell', { hasText: /^Anna/ }).first().click({ button: 'right' }); await sleep(500);
    rec('PG: Kontextmenü (Kopieren)', (await gf.getByRole('menuitem', { name: /Copy/ }).count()) === 1);
    await shot('p3-pg-kontext-dunkel');
    await gf.getByRole('menuitem', { name: /Copy/ }).click();
    await gf.getByRole('button', { name: 'Discard all changes' }).click(); await sleep(500);
    rec('PG: Verwerfen entfernt Vormerkung', (await gf.locator('td.changed').count()) === 0);
    // Bearbeiten
    await gf.locator('td', { hasText: /^Bernd/ }).first().dblclick(); await sleep(700);
    await win.keyboard.press('Control+A'); await win.keyboard.type('BerndPG'); await win.keyboard.press('Enter'); await sleep(700);
    await gf.getByRole('button', { name: /Review changes/ }).click(); await sleep(1500);
    await shot('p4-pg-vorschau');
    const exec = gf.getByRole('button', { name: /Execute/ });
    rec('PG: SQL-Vorschau mit Ausführen…', (await exec.count()) > 0);
    const prevText = await gf.locator('body').innerText();
    rec('PG: Vorschau zeigt UPDATE mit "personen"', /UPDATE/.test(prevText) && /personen/.test(prevText), prevText.match(/UPDATE[^\n]*/)?.[0]?.slice(0, 120) ?? '');
    if (await exec.count()) {
      await exec.first().click(); await sleep(900);
      rec('PG: modaler Dialog', (await modal().count()) > 0);
      await shot('p5-pg-modal');
      await confirmModal();
      await shot('p6-pg-ausgefuehrt');
      rec('PG: Wert in der DB geändert', pg(`SELECT name FROM personen WHERE id=2`) === 'BerndPG', pg(`SELECT name FROM personen WHERE id=2`));
    }
  }

  // ---------- 2. Benutzerverwaltung ----------
  async function userFlow(kind, connName, userName, hostArgs) {
    await closeAll();
    const ok = await ctxItem(connName, 'User Management');
    rec(`${kind}: Kontextmenü "Benutzerverwaltung"`, ok);
    if (!ok) return;
    const uf = await webviewFrame('input.search');
    await sleep(2000);
    rec(`${kind}: Panel öffnet`, !!uf);
    if (!uf) return;
    const tabTitle = await win.locator('.tab', { hasText: 'Users:' }).count();
    rec(`${kind}: Tab-Titel "Benutzer – …"`, tabTitle > 0);
    const nlist = await uf.locator('.statusbar .item', { hasText: 'Users:' }).first().innerText().catch(() => '');
    rec(`${kind}: Benutzerliste geladen`, /^Users: [1-9]/.test(nlist), nlist);
    await shot(`u-${kind}-liste`);
    await uf.getByRole('button', { name: 'New user' }).first().click(); await sleep(500);
    await uf.locator('input[name=newname]').fill(userName);
    if (kind === 'MariaDB') await uf.locator('input[name=newhost]').fill('localhost');
    const pws = uf.locator('.dialog input[type=password]');
    await pws.nth(0).fill(PW); await pws.nth(1).fill(PW);
    await shot(`u-${kind}-neu`);
    await uf.getByRole('button', { name: 'Queue' }).click(); await sleep(600);
    await uf.getByRole('button', { name: /Review changes/ }).click(); await sleep(1500);
    await shot(`u-${kind}-vorschau`);
    const txt = await uf.locator('.dialog').innerText();
    rec(`${kind}: Vorschau enthält CREATE und Passwort NICHT im Klartext`, /CREATE/i.test(txt) && !txt.includes(PW), txt.replace(/\s+/g, ' ').slice(0, 160));
    await uf.getByRole('button', { name: /Execute/ }).click(); await sleep(900);
    rec(`${kind}: modaler Dialog`, (await modal().count()) > 0, (await modal().count()) ? (await modal().first().innerText()).replace(/\s+/g, ' ').slice(0, 120) : '');
    await confirmModal(); await sleep(1500);
    await shot(`u-${kind}-angelegt`);
    const exists = kind === 'MariaDB' ? maria(`SELECT COUNT(*) FROM mysql.user WHERE User='${userName}'`) : pg(`SELECT COUNT(*) FROM pg_roles WHERE rolname='${userName}'`, 'postgres');
    rec(`${kind}: Benutzer in der DB vorhanden`, exists === '1', 'count=' + exists);
    // Protokoll darf kein Klartextpasswort enthalten
    // löschen
    // MariaDB zeigt „name@host“, PostgreSQL nur den Namen
    await uf.locator('.ulist .uitem', { hasText: userName }).first().click().catch(() => {});
    await sleep(800);
    await shot(`u-${kind}-details`);
    const del = uf.getByRole('button', { name: /Delete user/ });
    rec(`${kind}: neuer Benutzer wählbar, Löschen-Knopf`, (await del.count()) > 0);
    if (await del.count()) {
      await del.first().click(); await sleep(500);
      await uf.getByRole('button', { name: /Review changes/ }).click(); await sleep(1500);
      await uf.getByRole('button', { name: /Execute/ }).click(); await sleep(900);
      await confirmModal(); await sleep(1500);
      const gone = kind === 'MariaDB' ? maria(`SELECT COUNT(*) FROM mysql.user WHERE User='${userName}'`) : pg(`SELECT COUNT(*) FROM pg_roles WHERE rolname='${userName}'`, 'postgres');
      rec(`${kind}: Benutzer über UI gelöscht`, gone === '0', 'count=' + gone);
    }
  }
  await userFlow('PostgreSQL', 'PG Test', PUSER);

  // MariaDB-Verbindung
  await closeAll();
  f = await addConnection({ kind: 'mysql', name: 'Maria Test', port: 3307, user: 'test', password: 'test' });
  await f.getByRole('button', { name: 'Save and connect' }).click(); await sleep(4500);
  await userFlow('MariaDB', 'Maria Test', MUSER);

  // Raster Maria zum Offenhalten für Theme-Screenshots
  await closeAll();
  await row('vsc_real').first().click().catch(() => {}); await sleep(1200);
  await row('personen').first().click();
  // Mehrere personen-Zeilen möglich (PG sichtbar): die MariaDB liegt unter Maria Test; wir nehmen die letzte
  await sleep(2500);

  // ---------- 3. Themes ----------
  for (const [theme, tag] of [['Default Light Modern', 'hell'], ['Default High Contrast', 'hc']]) {
    setTheme(theme); await sleep(3500);
    await closeAll();
    // Raster (PG) + Kontextmenü
    await row('personen').first().click();
    const g2 = await webviewFrame('td.cell'); await sleep(2000);
    if (g2) {
      await g2.locator('td.cell', { hasText: /^Anna/ }).first().click();
      await app.evaluate(({ clipboard }) => clipboard.writeText('X')); 
      await g2.locator('td.cell', { hasText: /^Cora/ }).first().click();
      await win.keyboard.press('Control+V'); await sleep(600);
      await shot(`t-${tag}-raster-geaendert`);
      await g2.locator('td.cell', { hasText: /^Anna/ }).first().click({ button: 'right' }); await sleep(500);
      await shot(`t-${tag}-kontextmenue`);
      await win.keyboard.press('Escape');
      await g2.getByRole('button', { name: 'Discard all changes' }).click().catch(() => {});
    }
    // Benutzerverwaltung (PG hat Details)
    if (await ctxItem('PG Test', 'User Management')) {
      const uf = await webviewFrame('input.search'); await sleep(2200);
      await uf?.locator('.ulist').getByText('test', { exact: true }).first().click().catch(() => {}); await sleep(1000);
      await shot(`t-${tag}-benutzer`);
      await uf?.getByRole('button', { name: 'New user' }).first().click().catch(() => {}); await sleep(500);
      await shot(`t-${tag}-benutzer-neu`);
    }
    await shot(`t-${tag}-gesamt`);
  }
  rec('Themes: Screenshots erzeugt (visuelle Prüfung manuell)', fs.readdirSync(shots).filter((x) => x.startsWith('t-')).length >= 6);
  setTheme('Default Dark Modern'); await sleep(2500);
  await closeAll();

  // ---------- 4. Verbindungsverwaltung ----------
  // Duplizieren
  let ok = await ctxItem('Maria Test', 'Duplicate Connection');
  rec('Kontextmenü: Verbindung duplizieren', ok);
  if (ok) {
    f = await webviewFrame('input[name=host]'); await sleep(800);
    await shot('c1-duplizieren');
    const nm = f ? await f.inputValue('input[name=name]') : '';
    rec('Duplizieren: Dialog mit vorbelegtem Namen/Host', !!f && (await f.inputValue('input[name=host]')) === '127.0.0.1', 'Name=' + nm);
    await f.fill('input[name=name]', 'Maria Kopie');
    await f.fill('input[name=password]', 'test');
    await f.getByRole('button', { name: /^Speichern$|Save and connect|Speichern/ }).first().click(); await sleep(2500);
    rec('Duplizieren: Kopie im Baum', (await row('Maria Kopie').count()) > 0);
    await shot('c2-kopie');
  }
  // Bearbeiten
  await closeAll();
  ok = await ctxItem('Maria Kopie', 'Edit Connection');
  rec('Kontextmenü: Verbindung bearbeiten', ok);
  if (ok) {
    f = await webviewFrame('input[name=host]'); await sleep(800);
    await f.fill('input[name=name]', 'Maria Umbenannt');
    await shot('c3-bearbeiten');
    await f.getByRole('button', { name: /Save/ }).first().click(); await sleep(3000);
    await shot('c4-bearbeitet');
    rec('Bearbeiten: Umbenennung im Baum', (await row('Maria Umbenannt').count()) > 0 && (await row('Maria Kopie').count()) === 0);
    if (await modal().count()) { await confirmModal(/Save|Continue|Yes/); }
  }
  // Entfernen
  await closeAll();
  ok = await ctxItem('Maria Umbenannt', 'Remove Connection');
  rec('Kontextmenü: Verbindung entfernen', ok);
  if (ok) {
    await sleep(800); await shot('c5-entfernen-modal');
    rec('Entfernen: modale Rückfrage', (await modal().count()) > 0);
    await confirmModal(/Remove/);
    rec('Entfernen: Eintrag weg', (await row('Maria Umbenannt').count()) === 0);
  }
  // Falsches Passwort
  await closeAll();
  f = await addConnection({ kind: 'mysql', name: 'Falsch', port: 3307, user: 'test', password: 'falsch123' });
  await f.getByRole('button', { name: 'Test connection' }).click(); await sleep(3500);
  await shot('c6-test-falsch');
  const callout = await f.locator('.callout').first().innerText().catch(() => '');
  rec('Falsches Passwort: "Test connection" zeigt Fehler', /Access denied|failed|denied|Error/i.test(callout), callout.replace(/\s+/g, ' ').slice(0, 120));
  await f.getByRole('button', { name: 'Save and connect' }).click(); await sleep(4000);
  await shot('c7-verbinden-falsch');
  // Der Dialog bleibt offen und meldet den Fehler selbst (kein Toast).
  const failMsg = await f.locator('.callout').first().innerText().catch(() => '');
  rec('Falsches Passwort: Fehlermeldung im Dialog beim Verbinden', /failed/.test(failMsg), failMsg.replace(/\s+/g, ' ').slice(0, 200));
  rec('Falsches Passwort: Verbindung bleibt getrennt', (await row('Falsch').count()) > 0 && !(await row('Falsch').first().innerText()).includes('· connected'));
  // Aufräumen der Verbindungen
  for (const n of ['Falsch', 'PG Test', 'Maria Test']) {
    await closeAll();
    if (await row(n).count()) { await ctxItem(n, 'Remove Connection'); await confirmModal(/Remove|Continue/); await confirmModal(/Remove|Continue/); }
  }
} catch (e) {
  rec('Abbruch im Skript', false, String(e).slice(0, 300));
  await shot('99-fehler');
}
cleanup();
const csp = consoleMsgs.filter((m) => /Content Security Policy|CSP|Refused to/i.test(m));
rec('Konsole: keine CSP-Verstöße', csp.length === 0, csp.slice(0, 3).join(' || '));
console.log('\n--- Renderer-Konsole (error/warning) ---\n' + consoleMsgs.slice(0, 40).join('\n'));
console.log('\nScreenshots:', shots, ' Arbeitsverzeichnis:', work);
await app.close().catch(() => {});
fs.writeFileSync(path.join(work, 'result.json'), JSON.stringify({ results, consoleMsgs }, null, 1));
process.exit(results.some((r) => !r.ok) ? 1 : 0);
