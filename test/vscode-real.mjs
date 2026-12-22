// Echter VS Code (Electron) per Playwright steuern. Nur gegen lokale Wegwerf-Server (127.0.0.1:3307 / 5433).
// Aufruf: node test/vscode-real.mjs   (Voraussetzung: npm run build, npm run testdb:up, DB vsc_real mit Tabelle personen)
import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const exe = process.env.VSCODE_EXE || path.join(process.env.LOCALAPPDATA ?? '', 'Programs/Microsoft VS Code/Code.exe');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-vsc-'));
const userData = path.join(work, 'user'), extDir = path.join(work, 'ext'), ws = path.join(work, 'ws');
for (const d of [userData, extDir, ws, path.join(userData, 'User')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
  'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false, 'update.mode': 'none',
  'telemetry.telemetryLevel': 'off', 'workbench.tips.enabled': false, 'window.dialogStyle': 'custom',
  'tablevault.queryTimeoutSeconds': 2, 'chat.disableAIFeatures': true, 'workbench.secondarySideBar.defaultVisibility': 'hidden',
}));
const shots = path.join(work, 'shots'); fs.mkdirSync(shots);
const results = [];
const rec = (name, ok, note = '') => { results.push({ name, ok, note }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${note}`); };

const app = await electron.launch({
  executablePath: exe,
  args: [`--extensionDevelopmentPath=${root}`, `--user-data-dir=${userData}`, `--extensions-dir=${extDir}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-gpu', ws],
});
const win = await app.firstWindow();
const consoleMsgs = [];
win.on('console', (m) => { if (['error', 'warning'].includes(m.type())) consoleMsgs.push(`[${m.type()}] ${m.location().url.slice(-40)} ${m.text().slice(0, 110)}`); });
win.on('pageerror', (e) => consoleMsgs.push(`[pageerror] ${e.message}`));
await win.waitForSelector('.monaco-workbench', { timeout: 60000 });
await win.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
const shot = (n) => win.screenshot({ path: path.join(shots, n + '.png') }).catch(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function palette(cmd) {
  await win.locator('.statusbar').click({ position: { x: 600, y: 10 } }).catch(() => {});
  await win.keyboard.press('F1');
  await win.waitForSelector('.quick-input-widget:not([style*="display: none"]) input');
  await win.keyboard.type(cmd);
  await sleep(600);
  await win.keyboard.press('Enter');
}
/** Sichtbarer Frame einer Webview, der `sel` enthält. */
async function webviewFrame(sel, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const f of win.frames()) {
      try { if (await f.locator(sel).count()) return f; } catch {}
    }
    await sleep(300);
  }
  return null;
}
const modal = () => win.locator('.monaco-dialog-box');

try {
  await sleep(4000);
  // Aktivitätsleiste: TableVault
  const ab = win.locator('.activitybar .action-item a[aria-label*="TableVault"]');
  rec('Aktivitätsleisten-Symbol TableVault sichtbar', (await ab.count()) > 0);
  await ab.first().click().catch(() => {});
  await sleep(1500);
  await shot('01-leer');
  rec('Willkommensinhalt (viewsWelcome) sichtbar', (await win.getByText('No connection yet').count()) > 0);

  // Verbindung anlegen über den echten Dialog
  await palette('TableVault: Add Connection');
  const f = await webviewFrame('input[name=host]');
  rec('Verbindungsdialog (Webview) öffnet', !!f);
  if (!f) throw new Error('kein Dialog');
  await shot('02-dialog');
  // Codicons: Schriftart tatsächlich geladen?
  const fontOk = await f.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((x) => /codicon/i.test(x.family) && x.status === 'loaded'); });
  rec('Codicons im Dialog geladen (CSP font-src)', fontOk);
  await f.fill('input[name=host]', '127.0.0.1');
  await f.fill('input[name=port]', '3307');
  await f.fill('input[name=user]', 'test');
  await f.fill('input[name=password]', 'test');
  await f.fill('input[name=name]', 'Maria Test');
  await f.getByRole('button', { name: 'Test connection' }).click();
  await sleep(2500);
  await shot('03-test');
  await f.getByRole('button', { name: 'Save and connect' }).click();
  await sleep(4000);
  await shot('04-verbunden');
  const treeItem = win.locator('.monaco-list-row', { hasText: 'Maria Test' });
  rec('Verbindung im Baum', (await treeItem.count()) > 0);
  rec('Baum klappt nach "Save and connect" auf (Datenbank vsc_real sichtbar)', (await win.locator('.monaco-list-row', { hasText: 'vsc_real' }).count()) > 0);

  // Tabelle öffnen
  await win.locator('.monaco-list-row', { hasText: 'vsc_real' }).first().click();
  await sleep(1500);
  const tbl = win.locator('.monaco-list-row', { hasText: 'personen' });
  rec('Datenbank aufklappbar, Tabelle sichtbar', (await tbl.count()) > 0);
  await tbl.first().click();
  const g = await webviewFrame('table, .grid, td', 15000);
  await sleep(2500);
  await shot('05-raster');
  const gf = await webviewFrame('td');
  rec('Raster-Tab zeigt Zeilen', !!gf && (await gf.locator('td', { hasText: 'Anna' }).count()) > 0);
  if (gf) {
    const fontGrid = await gf.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((x) => /codicon/i.test(x.family) && x.status === 'loaded'); });
    rec('Codicons im Raster geladen', fontGrid);
    // Kopieren und Einfügen mit echter Zwischenablage von VS Code/Electron
    await app.evaluate(({ clipboard }) => clipboard.writeText('leer'));
    await gf.locator('td.cell', { hasText: /^Anna/ }).first().click();
    await win.keyboard.press('Control+C');
    await sleep(800);
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    rec('Strg+C kopiert die Zelle in die Zwischenablage', copied === 'Anna', JSON.stringify(copied));
    await app.evaluate(({ clipboard }) => clipboard.writeText('Eingefuegt'));
    await gf.locator('td.cell', { hasText: /^Bernd/ }).first().click();
    await win.keyboard.press('Control+V');
    await sleep(1000);
    await shot('05a-eingefuegt');
    rec('Strg+V merkt den Text als Änderung vor', (await gf.locator('td.changed', { hasText: 'Eingefuegt' }).count()) === 1);
    await gf.locator('td.cell', { hasText: /^Anna/ }).first().click({ button: 'right' });
    await sleep(500);
    rec('Rechtsklick öffnet Kontextmenü mit Kopieren/Einfügen', (await gf.getByRole('menuitem', { name: /Copy/ }).count()) === 1);
    await shot('05a2-kontextmenue');
    await gf.getByRole('menuitem', { name: /Copy/ }).click();
    await gf.getByRole('button', { name: 'Discard all changes' }).click();
    await sleep(500);
    rec('Kein CSP-Verstoß durch Inline-Styles im Raster', !consoleMsgs.some((m) => /inline style/i.test(m)));
    // Doppelklick: Text im Editor ist markiert, Strg+C kopiert ihn, Strg+V fügt in den Editor ein
    await app.evaluate(({ clipboard }) => clipboard.writeText('leer'));
    await gf.locator('td.cell', { hasText: /^Anna/ }).first().dblclick();
    await sleep(600);
    await win.keyboard.press('Control+C');
    await sleep(800);
    const copiedEdit = await app.evaluate(({ clipboard }) => clipboard.readText());
    rec('Doppelklick, Strg+C im Zelleditor kopiert den markierten Text', copiedEdit === 'Anna', JSON.stringify(copiedEdit));
    await app.evaluate(({ clipboard }) => clipboard.writeText('Eingefuegt2'));
    await win.keyboard.press('Control+A');
    await win.keyboard.press('Control+V');
    await sleep(600);
    const editorValue = await gf.locator('textarea.editor').inputValue().catch(() => null);
    rec('Strg+V im Zelleditor fügt den Text ein', editorValue === 'Eingefuegt2', JSON.stringify(editorValue));
    await win.keyboard.press('Escape');
    await sleep(500);
    // Nicht bearbeitbare Zelle (Zeile zum Löschen markiert): markierter Text hat Vorrang vor „ganze Zelle“
    await gf.locator('td.cell', { hasText: /^Anna/ }).first().click();
    await gf.getByRole('button', { name: 'Delete row' }).click();
    await gf.evaluate(() => {
      const td = [...document.querySelectorAll('td.cell')].find((t) => (t.textContent || '').startsWith('Anna'));
      const r = document.createRange(); r.setStart(td.firstChild, 1); r.setEnd(td.firstChild, 3);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    });
    await app.evaluate(({ clipboard }) => clipboard.writeText('leer'));
    await win.keyboard.press('Control+C');
    await sleep(800);
    const copiedSel = await app.evaluate(({ clipboard }) => clipboard.readText());
    rec('Markierter Text in nicht bearbeitbarer Zelle: Strg+C kopiert die Markierung', copiedSel === 'nn', JSON.stringify(copiedSel));
    await gf.getByRole('button', { name: 'Discard all changes' }).click();
    await sleep(500);
    // Bearbeiten: Zelle doppelklicken, Wert ändern, prüfen, ausführen
    await gf.locator('td', { hasText: /^Bernd/ }).first().dblclick();
    await sleep(800);
    await shot('05b-editor');
    await win.keyboard.press('Control+A');
    await win.keyboard.type('Bernd' + String(Date.now()).slice(-3));
    await win.keyboard.press('Enter');
    await sleep(800);
    await shot('05c-nach-enter');
    await gf.getByRole('button', { name: /Review changes/ }).click();
    await sleep(1500);
    await shot('06-vorschau');
    const exec = gf.getByRole('button', { name: /Execute/ });
    rec('SQL-Vorschau mit "Ausführen…"', (await exec.count()) > 0);
    if (await exec.count()) {
      await exec.first().click();
      await sleep(1000);
      await shot('07-modal');
      const m = modal();
      rec('Modaler Bestätigungsdialog erscheint', (await m.count()) > 0, (await m.count()) ? (await m.first().innerText()).replace(/s+/g, ' ').slice(0, 150) : '');
      if (await m.count()) {
        // Abbrechen zuerst: es darf nichts passieren
        await win.keyboard.press('Escape');
        await sleep(800);
        rec('Modal abbrechbar (Escape)', (await modal().count()) === 0);
        await exec.first().click().catch(() => {});
        await sleep(800);
        if (await modal().count()) {
          await modal().getByRole('button', { name: /Execute|Continue/ }).first().click();
          await sleep(2500);
          await shot('08-ausgefuehrt');
        }
      }
    }
  }

  // Protokoll öffnen
  await palette('TableVault: Open Change Log');
  await sleep(1500);
  await shot('09-protokoll');
  rec('Protokolldatei als Editor offen (nur ein Monat, kein QuickPick)', (await win.locator('.tab', { hasText: 'changes-' }).count()) > 0);

  // Zeitlimit: Tabelle sperren (nur Testserver), Seite laden -> Meldung nach 2 s erwartet
  const lock = spawn('docker', ['exec', 'test-mariadb-1', 'mariadb', '-utest', '-ptest', '-e', 'LOCK TABLES vsc_real.sperre WRITE; SELECT SLEEP(25);'], { stdio: 'ignore' });
  await sleep(2000);
  await win.locator('.monaco-list-row', { hasText: 'sperre' }).first().click();
  await sleep(7000);
  await shot('09b-zeitlimit');
  const tf = await webviewFrame('.status, .error, .banner, td, [role=alert]');
  const alltext = (await Promise.all(win.frames().map((fr) => fr.locator('body').innerText().catch(() => '')))).join(' | ');
  const tm = /time limit|timeout/i.exec(alltext);
  const notif = await win.locator('.notifications-toasts').innerText().catch(() => '');
  rec('Zeitlimit-Meldung nach Sperre', !!tm || /time limit/i.test(notif), (tm ? alltext.slice(Math.max(0, tm.index - 60), tm.index + 160) : notif).replace(/s+/g, ' '));
  lock.kill();
  await spawn('docker', ['exec', 'test-mariadb-1', 'mariadb', '-utest', '-ptest', '-e', 'UNLOCK TABLES;'], { stdio: 'ignore' });

  // Einstellungen
  await palette('Preferences: Open Settings (UI)');
  await sleep(1500);
  const sf = win.locator('.settings-editor .suggest-input-container input, .settings-editor input[aria-label*="settings"], .settings-editor .monaco-editor textarea').first();
  await win.locator('.settings-editor .suggest-input-container, .settings-editor .search-container').first().click().catch(() => {}); await win.keyboard.type('@ext:maik-kluwe.tablevault');
  await sleep(2000);
  await shot('11-einstellungen');
  const settingsText = await win.locator('.settings-editor').innerText().catch(() => '');
  rec('Einstellungen tablevault.* sichtbar (4 Stück)', /Page Size|Query Timeout/i.test(settingsText) || /tablevault/i.test(settingsText), settingsText.replace(/s+/g, ' ').slice(0, 100));

  await win.keyboard.press('Escape'); await win.locator('.settings-editor .codicon-close, [aria-label="Close"]').first().click().catch(() => {}); await sleep(500);
  // Trennen mit offenem Tab
  await win.locator('.monaco-list-row', { hasText: 'Maria Test' }).first().click({ button: 'right' });
  await sleep(600);
  await shot('12-kontext');
  const dis = win.locator('.context-view .action-label', { hasText: 'Disconnect' });
  rec('Kontextmenü: Trennen vorhanden', (await dis.count()) > 0);
  if (await dis.count()) {
    await dis.first().click();
    await sleep(1000);
    await shot('13-trennen-modal');
    const m = modal();
    rec('Trennen mit offenem Tab: Rückfrage', (await m.count()) > 0, (await m.count()) ? (await m.first().innerText()).replace(/s+/g, ' ').slice(0, 160) : '');
    if (await m.count()) {
      await m.getByRole('button', { name: 'Continue' }).click();
      await sleep(1500);
      await shot('14-getrennt');
      rec('Tabs der Verbindung geschlossen', (await win.locator('.tab[aria-label*="personen"]').count()) === 0);
      rec('Verbindung zeigt "Getrennt" im Baum', (await win.locator('.monaco-list-row', { hasText: 'Maria Test' }).first().innerText()).includes('MySQL') && !(await win.locator('.monaco-list-row', { hasText: 'Maria Test' }).first().innerText()).includes('· connected'));
    }
  }
} catch (e) {
  rec('Abbruch im Skript', false, String(e).slice(0, 300));
  await shot('99-fehler');
}

// Zeitlimit: Tabelle sperren wird extern gemacht (siehe Teil 2), hier nur Logs sammeln
const logsDir = path.join(userData, 'logs');
const errs = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.log$/.test(e.name)) { const t = fs.readFileSync(p, 'utf8'); for (const l of t.split('\n')) if (/\[error\]|\[warning\]/i.test(l) && /tablevault/i.test(l + p)) errs.push(`${path.relative(logsDir, p)}: ${l.slice(0, 300)}`); } } };
try { walk(logsDir); } catch {}
console.log('\n--- Renderer-Konsole (error/warning) ---\n' + consoleMsgs.slice(0, 40).join('\n'));
console.log('\n--- Logdateien mit tablevault/local. [error|warning] ---\n' + errs.slice(0, 40).join('\n'));
console.log('\nScreenshots:', shots, ' Arbeitsverzeichnis:', work);
await app.close().catch(() => {});
fs.writeFileSync(path.join(work, 'result.json'), JSON.stringify({ results, consoleMsgs, errs }, null, 1));
process.exit(results.some((r) => !r.ok) ? 1 : 0);
