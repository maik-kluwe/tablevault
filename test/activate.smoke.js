/* Rauchtest der gebauten Erweiterung mit nachgebildeter VS-Code-API: Verbinden, Baum, Trennen. */
const Module = require('module');
const assert = require('node:assert/strict');
const env = process.env;
const commands = new Map();
let treeProvider;
const ee = () => { const l = []; return { event: (f) => { l.push(f); return { dispose() {} }; }, fire: (x) => l.forEach((f) => f(x)) }; };
const vscode = {
  l10n: { t: (m, ...a) => m.replace(/\{(\d+)\}/g, (x, i) => String(a[i] ?? x)) },
  env: { language: 'en' },
  EventEmitter: function () { const e = ee(); this.event = e.event; this.fire = e.fire; this.dispose = () => {}; },
  window: {
    createOutputChannel: () => ({ appendLine() {}, dispose() {}, show() {} }),
    createTreeView: (id, o) => { treeProvider = o.treeDataProvider; return { reveal: async () => {}, dispose() {} }; },
    withProgress: (_o, fn) => fn(),
    showErrorMessage: async (m) => { console.log('Fehlermeldung:', m); return undefined; },
    showWarningMessage: async () => 'Continue',
  },
  commands: { registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; } },
  workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
  TreeItem: function (label, s) { this.label = label; this.collapsibleState = s; },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
  ThemeIcon: function (id, color) { this.id = id; this.color = color; }, ThemeColor: function (c) { this.c = c; },
  ProgressLocation: { Notification: 15 },
};
const orig = Module._load;
Module._load = function (req, ...a) { return req === 'vscode' ? vscode : orig.call(this, req, ...a); };
const ext = require('../dist/extension.js');
const state = new Map([['tablevault.connections', [
  { id: 'm', name: 'Maria', kind: 'mysql', host: env.MYSQL_HOST ?? '127.0.0.1', port: Number(env.MYSQL_PORT ?? 3306), user: env.MYSQL_USER ?? 'test', readOnly: true, production: true },
  { id: 'p', name: 'Pg', kind: 'postgres', host: env.PG_HOST ?? '127.0.0.1', port: Number(env.PG_PORT ?? 5432), user: env.PG_USER ?? 'test' },
  { id: 'x', name: 'Kaputt', kind: 'mysql', host: '127.0.0.1', port: 1, user: 'test' },
]]]);
const ctx = { subscriptions: [], globalState: { get: (k, d) => state.get(k) ?? d, update: async (k, v) => state.set(k, v) },
  // Passwort je Verbindung (Rauchtest geht davon aus, dass beide Testserver dasselbe Passwort haben)
  secrets: { get: async () => env.MYSQL_PASSWORD ?? 'test', store: async () => {}, delete: async () => {} },
  globalStorageUri: { fsPath: require('node:path').join(require('node:os').tmpdir(), 'tablevault-smoke') }, extensionUri: {} };

(async () => {
  ext.activate(ctx);
  for (const c of ['tablevault.connect', 'tablevault.disconnect', 'tablevault.duplicateConnection', 'tablevault.addConnection', 'tablevault.editConnection']) assert.ok(commands.has(c), c);
  assert.ok(!commands.has('tablevault.enableWrite'));
  const t = treeProvider;
  let conns = await t.getChildren();
  assert.deepEqual(conns.map((c) => c.cfg.name), ['Maria', 'Pg', 'Kaputt']);
  assert.equal(conns[0].cfg.readOnly, undefined, 'alte Felder werden ignoriert');
  // Anfangs getrennt: Kind ist der Hinweis zum Verbinden, kein Serverkontakt
  let item = t.getTreeItem(conns[0]);
  assert.equal(item.contextValue, 'connection.disconnected');
  const kids = await t.getChildren(conns[0]);
  assert.equal(kids.length, 1);
  assert.equal(kids[0].command.command, 'tablevault.connect');
  // Verbinden
  for (const c of conns.slice(0, 2)) await commands.get('tablevault.connect')(c);
  conns = await t.getChildren();
  item = t.getTreeItem(conns[0]);
  assert.equal(item.contextValue, 'connection.connected');
  assert.match(item.description, /· connected/);
  assert.ok((await t.getChildren(conns[0])).some((d) => d.db === 'demo' || d.kind === 'database'));
  const pgDbs = await t.getChildren(conns[1]);
  assert.ok(pgDbs.some((d) => d.db === 'postgres'));
  // Verbindung mit falschem Port: Fehlermeldung, bleibt getrennt
  await commands.get('tablevault.connect')(conns[2]);
  assert.equal(t.getTreeItem(conns[2]).contextValue, 'connection.disconnected');
  // Trennen
  await commands.get('tablevault.disconnect')(conns[0]);
  assert.equal(t.getTreeItem(conns[0]).contextValue, 'connection.disconnected');
  assert.equal((await t.getChildren(conns[0]))[0].command.command, 'tablevault.connect');
  await ext.deactivate();
  console.log('Rauchtest Erweiterung bestanden');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
