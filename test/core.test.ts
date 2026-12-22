/* Integrationstests der Sicherheitslogik gegen echte Server (MariaDB/MySQL und PostgreSQL).
   Aufruf:  node out-test/core.test.js [mysql|postgres]
   Umgebungsvariablen: MYSQL_HOST/PORT/USER/PASSWORD, PG_HOST/PORT/USER/PASSWORD */
import assert from 'node:assert/strict';
import { createDriver } from '../src/drivers';
import { Driver } from '../src/drivers/driver';
import { buildPlan } from '../src/writePlan';
import { executePlan } from '../src/executor';
import { createUserAdmin } from '../src/users';
import { ConnectionConfig, DbKind, Row, TableMeta, TableRef } from '../src/types';
import { expiredLogFiles, logFileName, sortedLogFiles } from '../src/logFiles';
import { connectionFromForm, copyName } from '../src/connectionForm';
import { assertSafeTestTarget } from './guard';

const env = process.env;
const cfgFor = (kind: DbKind, database?: string): ConnectionConfig =>
  kind === 'mysql'
    ? { id: 'm', name: 'm', kind, host: env.MYSQL_HOST ?? '127.0.0.1', port: Number(env.MYSQL_PORT ?? 3306), user: env.MYSQL_USER ?? 'test' }
    : { id: 'p', name: 'p', kind, host: env.PG_HOST ?? '127.0.0.1', port: Number(env.PG_PORT ?? 5432), user: env.PG_USER ?? 'test', database };
const pwFor = (kind: DbKind) => (kind === 'mysql' ? env.MYSQL_PASSWORD : env.PG_PASSWORD) ?? 'test';

let failures = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log('ok   ', name);
  } catch (e: any) {
    failures++;
    console.log('FAIL ', name, '\n     ', e?.stack ?? e);
  }
}

const DB = 'tablevault_test';

async function rulesSuite() {
  console.log('\n=== Regeln ===');
  await test('Verbindungsformular: Prüfung, Standardwerte, Fehlermeldungen', async () => {
    const f = { kind: 'postgres', name: '', host: ' db.local ', port: '', user: 'anna', database: '' };
    assert.deepEqual(connectionFromForm('x', f), { id: 'x', name: 'anna@db.local', kind: 'postgres', host: 'db.local', port: 5432, user: 'anna', database: undefined });
    assert.equal(connectionFromForm('x', { ...f, kind: 'mysql' }).port, 3306);
    assert.equal(connectionFromForm('x', { ...f, name: 'Shop', port: '6543', database: 'shop' }).database, 'shop');
    assert.throws(() => connectionFromForm('x', { ...f, kind: 'oracle' }), /server type/);
    assert.throws(() => connectionFromForm('x', { ...f, host: '  ' }), /Host is missing/);
    assert.throws(() => connectionFromForm('x', { ...f, user: '' }), /User is missing/);
    assert.throws(() => connectionFromForm('x', { ...f, port: '70000' }), /port must be/);
    assert.throws(() => connectionFromForm('x', { ...f, port: '12a' }), /port must be/);
    assert.throws(() => connectionFromForm('x', { ...f, host: 'a\nb' }), /invalid characters/);
    assert.throws(() => connectionFromForm('x', { ...f, host: { evil: 1 } }), /invalid input/);
  });

  await test('Duplizieren: Name der Kopie', async () => {
    assert.equal(copyName('Shop', ['Shop']), 'Shop (copy)');
    assert.equal(copyName('Shop', ['Shop', 'Shop (copy)']), 'Shop (copy 2)');
    assert.equal(copyName('Shop', ['Shop', 'Shop (copy)', 'Shop (copy 2)']), 'Shop (copy 3)');
  });

  await test('Protokolldateien: Monatsname und Aufbewahrung', async () => {
    assert.equal(logFileName(new Date(2026, 0, 5)), 'changes-2026-01.sql');
    const names = ['changes-2025-11.sql', 'changes-2025-12.sql', 'changes-2026-01.sql', 'changes-2026-12.sql', 'notiz.txt', 'changes.sql'];
    const now = new Date(2026, 11, 8); // Dezember 2026
    assert.deepEqual(expiredLogFiles(names, now, 12), ['changes-2025-11.sql', 'changes-2025-12.sql']);
    assert.deepEqual(expiredLogFiles(names, now, 0), [], '0 = nie löschen');
    assert.deepEqual(expiredLogFiles(names, now, 1), ['changes-2025-11.sql', 'changes-2025-12.sql', 'changes-2026-01.sql']);
    assert.deepEqual(sortedLogFiles(names), ['changes-2026-12.sql', 'changes-2026-01.sql', 'changes-2025-12.sql', 'changes-2025-11.sql']);
  });
}

async function setup(kind: DbKind): Promise<{ rw: Driver; ref: TableRef; exec: (sql: string) => Promise<any[]> }> {
  if (kind === 'mysql') {
    const rw = createDriver(cfgFor(kind), pwFor(kind));
    const exec = (sql: string) => rw.query(null, sql);
    await exec(`DROP DATABASE IF EXISTS ${DB}`);
    await exec(`CREATE DATABASE ${DB}`);
    await exec(`CREATE TABLE ${DB}.items (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(20) NOT NULL,
        price DECIMAL(20,4) NULL,
        ratio FLOAT NULL,
        created DATETIME(6) NULL,
        note TEXT NULL,
        uid BINARY(4) NULL,
        calc INT AS (CHAR_LENGTH(name)) VIRTUAL
      ) ENGINE=InnoDB`);
    await exec(`INSERT INTO ${DB}.items (id, name, price, ratio, created, note, uid) VALUES
        (9007199254740993, 'groß', 12345678901234.5678, 0.1, '2024-02-29 13:14:15.123456', NULL, 0x01020304),
        (2, 'b', NULL, NULL, '2001-01-01 00:00:00', 'x', NULL),
        (3, 'c', 1, 1, NULL, NULL, NULL)`);
    await exec(`CREATE TABLE ${DB}.nokey (a INT, b INT) ENGINE=InnoDB`);
    await exec(`CREATE TABLE ${DB}.myi (id INT PRIMARY KEY, v INT) ENGINE=MyISAM`);
    await exec(`CREATE TABLE ${DB}.uqnull (code VARCHAR(10) NULL, v INT, UNIQUE KEY (code)) ENGINE=InnoDB`);
    await exec(`CREATE VIEW ${DB}.v_items AS SELECT id, name FROM ${DB}.items`);
    await exec(`CREATE VIEW ${DB}.v_slow AS SELECT id, SLEEP(0.5) AS s FROM ${DB}.items`);
    await exec(`CREATE TABLE ${DB}.latin (id INT PRIMARY KEY, t VARCHAR(10) CHARACTER SET latin1) ENGINE=InnoDB`);
    await exec(`INSERT INTO ${DB}.latin VALUES (1, 'Äpfel')`);
    return { rw, ref: { database: DB, schema: DB, table: 'items' }, exec };
  }
  const admin = createDriver(cfgFor(kind, 'postgres'), pwFor(kind));
  await admin.query(null, `DROP DATABASE IF EXISTS ${DB}`);
  await admin.query(null, `CREATE DATABASE ${DB}`);
  await admin.end();
  const rw = createDriver(cfgFor(kind, DB), pwFor(kind));
  const exec = (sql: string) => rw.query(DB, sql);
  await exec(`CREATE SCHEMA app`);
  await exec(`CREATE TABLE app.items (
      id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      name VARCHAR(20) NOT NULL,
      price NUMERIC(20,4) NULL,
      ratio REAL NULL,
      created TIMESTAMP(6) NULL,
      note TEXT NULL,
      uid BYTEA NULL,
      calc INT GENERATED ALWAYS AS (char_length(name)) STORED,
      tags TEXT[] NULL,
      doc JSONB NULL
    )`);
  await exec(`INSERT INTO app.items (id, name, price, ratio, created, note, uid, tags, doc) VALUES
      (9007199254740993, 'groß', 12345678901234.5678, 0.1, '2024-02-29 13:14:15.123456', NULL, '\\x01020304', '{a,"b c"}', '{"x": 1}'),
      (2, 'b', NULL, NULL, '2001-01-01 00:00:00', 'x', NULL, NULL, NULL),
      (3, 'c', 1, 1, NULL, NULL, NULL, NULL, NULL)`);
  await exec(`SELECT setval(pg_get_serial_sequence('app.items','id'), 100)`);
  await exec(`CREATE TABLE app.nokey (a INT, b INT)`);
  await exec(`CREATE TABLE app.uqnull (code VARCHAR(10) NULL UNIQUE, v INT)`);
  await exec(`CREATE TABLE app.always (id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, v TEXT)`);
  await exec(`CREATE VIEW app.v_items AS SELECT id, name FROM app.items`);
  await exec(`CREATE VIEW app.v_slow AS SELECT id, pg_sleep(0.5)::text AS s FROM app.items`);
  return { rw, ref: { database: DB, schema: 'app', table: 'items' }, exec };
}

async function suite(kind: DbKind) {
  console.log(`\n=== ${kind} ===`);
  const { rw, ref, exec } = await setup(kind);
  const d = rw.dialect;
  const T = d.table(ref);
  const meta: TableMeta = await rw.loadTableMeta(ref);
  const page = async (drv: Driver = rw) => (await drv.fetchPage(meta, { offset: 0, limit: 100 })).rows;
  const byId = (rows: Row[], id: string) => rows.findIndex((r) => r[0] === id);
  const one = async (sql: string) => (await exec(sql))[0];
  const otherRef = (table: string): TableRef => ({ ...ref, table });

  await test('Werte werden exakt als Text gelesen (BIGINT, DECIMAL, Zeitstempel, Binär)', async () => {
    const rows = await page();
    const r = rows[byId(rows, '9007199254740993')];
    assert.equal(r[0], '9007199254740993');
    assert.equal(r[2], '12345678901234.5678');
    assert.equal(r[4], '2024-02-29 13:14:15.123456');
    assert.ok(Buffer.isBuffer(r[6]) && r[6].toString('hex') === '01020304');
    if (kind === 'postgres') {
      assert.equal(r[8], '{a,"b c"}');
      assert.equal(r[9], '{"x": 1}');
    }
  });

  await test('Schreibschutz-Gründe werden erkannt', async () => {
    assert.match((await rw.loadTableMeta(otherRef('nokey'))).readOnlyReason ?? '', /key/);
    assert.match((await rw.loadTableMeta(otherRef('v_items'))).readOnlyReason ?? '', /View/);
    assert.match((await rw.loadTableMeta(otherRef('uqnull'))).readOnlyReason ?? '', /key/);
    if (kind === 'mysql') assert.match((await rw.loadTableMeta(otherRef('myi'))).readOnlyReason ?? '', /MyISAM/);
    assert.equal(meta.readOnlyReason, null);
    assert.deepEqual(meta.keyColumns, ['id']);
    assert.ok(!meta.columns.find((c) => c.name === 'uid')!.editable);
    assert.ok(!meta.columns.find((c) => c.name === 'calc')!.editable);
    assert.ok(!meta.columns.find((c) => c.name === 'ratio')!.comparable);
    assert.ok(meta.columns.find((c) => c.name === 'id')!.autoIncrement);
  });

  await test('UPDATE einer Zeile mit großer ID ändert genau diese Zeile; Rückgängig-SQL stimmt', async () => {
    const rows = await page();
    const plan = buildPlan(d, meta, rows, { updates: [{ row: byId(rows, '9007199254740993'), values: { note: 'neu' } }], inserts: [], deletes: [] });
    const done = await executePlan(rw, meta, plan);
    assert.equal((await one(`SELECT note FROM ${T} WHERE id = 9007199254740993`)).note, 'neu');
    assert.equal(Number((await one(`SELECT COUNT(*) AS n FROM ${T} WHERE note = 'neu'`)).n), 1);
    await exec(done[0].revert!);
    assert.equal((await one(`SELECT note FROM ${T} WHERE id = 9007199254740993`)).note, null);
  });

  await test('UPDATE auf denselben Wert gilt nicht als Fehler', async () => {
    const rows = await page();
    await executePlan(rw, meta, buildPlan(d, meta, rows, { updates: [{ row: byId(rows, '3'), values: { name: 'c' } }], inserts: [], deletes: [] }));
  });

  await test('Zeitstempel, Zahl und (Postgres) Array/JSON werden als Text geschrieben', async () => {
    const rows = await page();
    const values: Record<string, string> = { created: '2030-12-31 23:59:58.000001', price: '0.0001' };
    if (kind === 'postgres') Object.assign(values, { tags: '{x,y}', doc: '{"a": [1, 2]}' });
    await executePlan(rw, meta, buildPlan(d, meta, rows, { updates: [{ row: byId(rows, '3'), values }], inserts: [], deletes: [] }));
    const r = (await page())[byId(await page(), '3')];
    assert.equal(r[4], '2030-12-31 23:59:58.000001');
    assert.equal(r[2], '0.0001');
    if (kind === 'postgres') {
      assert.equal(r[8], '{x,y}');
      assert.equal(r[9], '{"a": [1, 2]}');
    }
  });

  await test('Fremde Änderung wird erkannt → Rollback auch der übrigen Anweisungen', async () => {
    const rows = await page();
    const plan = buildPlan(d, meta, rows, {
      updates: [
        { row: byId(rows, '3'), values: { note: 'mein Wert' } },
        { row: byId(rows, '2'), values: { note: 'auch meins' } },
      ],
      inserts: [],
      deletes: [],
    });
    await exec(`UPDATE ${T} SET note = 'fremd' WHERE id = 2`);
    await assert.rejects(executePlan(rw, meta, plan), /matched no row/);
    const r = await exec(`SELECT id, note FROM ${T} WHERE id IN (2,3) ORDER BY id`);
    assert.equal(r[0].note, 'fremd');
    assert.equal(r[1].note, null);
  });

  await test('Fremde Änderung an FLOAT-Spalte wird erkannt (Vergleich über Textform)', async () => {
    const rows = await page();
    const i = byId(rows, '9007199254740993');
    assert.equal(rows[i][3], '0.1');
    const plan = buildPlan(d, meta, rows, { updates: [{ row: i, values: { ratio: '0.5' } }], inserts: [], deletes: [] });
    await exec(`UPDATE ${T} SET ratio = 0.25 WHERE id = 9007199254740993`);
    await assert.rejects(executePlan(rw, meta, plan), /matched no row/);
    const asText = kind === 'mysql' ? 'CAST(ratio AS CHAR)' : 'ratio::text';
    assert.equal(String((await one(`SELECT ${asText} AS r FROM ${T} WHERE id = 9007199254740993`)).r), '0.25');
    // ohne fremde Änderung klappt es
    const rows2 = await page();
    await executePlan(rw, meta, buildPlan(d, meta, rows2, { updates: [{ row: i, values: { ratio: '0.1' } }], inserts: [], deletes: [] }));
  });

  await test('Fremde Änderung nur an Groß-/Kleinschreibung wird erkannt', async () => {
    const rows = await page();
    const i = byId(rows, '2');
    const plan = buildPlan(d, meta, rows, { updates: [{ row: i, values: { name: 'neu' } }], inserts: [], deletes: [] });
    await exec(`UPDATE ${T} SET name = 'B' WHERE id = 2`);
    try {
      await assert.rejects(executePlan(rw, meta, plan), /matched no row/);
    } finally {
      await exec(`UPDATE ${T} SET name = 'b' WHERE id = 2`);
    }
  });

  if (kind === 'mysql') {
    await test('MySQL: Vergleich mit binärer Sortierregel klappt auch bei latin1-Spalten mit Umlauten', async () => {
      const lm = await rw.loadTableMeta(otherRef('latin'));
      assert.equal(lm.columns[1].binaryCollation, 'latin1_bin');
      const lrows = (await rw.fetchPage(lm, { offset: 0, limit: 10 })).rows;
      assert.equal(lrows[0][1], 'Äpfel');
      await executePlan(rw, lm, buildPlan(d, lm, lrows, { updates: [{ row: 0, values: { t: 'Äpfelchen' } }], inserts: [], deletes: [] }));
      const lrows2 = (await rw.fetchPage(lm, { offset: 0, limit: 10 })).rows;
      await exec(`UPDATE ${DB}.latin SET t = 'äpfelchen' WHERE id = 1`);
      await assert.rejects(executePlan(rw, lm, buildPlan(d, lm, lrows2, { updates: [{ row: 0, values: { t: 'x' } }], inserts: [], deletes: [] })), /matched no row/);
    });
  }

  await test('Zeitlimit für Lese-Abfragen greift; normale Abfragen mit Zeitlimit laufen', async () => {
    const slow = await rw.loadTableMeta(otherRef('v_slow'));
    await assert.rejects(rw.fetchPage(slow, { offset: 0, limit: 10, timeoutMs: 300 }), /time limit/);
    const ok = await rw.fetchPage(meta, { offset: 0, limit: 10, timeoutMs: 30000, filters: [{ column: 'name', text: 'b' }] });
    assert.ok(ok.rows.length >= 1);
    // Danach ist die Verbindung weiter normal nutzbar (kein hängengebliebenes Limit in der Sitzung)
    assert.equal((await rw.fetchPage(slow, { offset: 0, limit: 1 })).rows.length, 1);
  });

  await test('Ungültiger Wert → Abbruch und Rollback', async () => {
    const rows = await page();
    const plan = buildPlan(d, meta, rows, {
      updates: [
        { row: byId(rows, '2'), values: { note: 'vorher' } },
        { row: byId(rows, '3'), values: { name: 'x'.repeat(50) } },
      ],
      inserts: [],
      deletes: [],
    });
    await assert.rejects(executePlan(rw, meta, plan));
    assert.equal((await one(`SELECT note FROM ${T} WHERE id = 2`)).note, 'fremd');
  });

  if (kind === 'mysql') {
    await test('MySQL nicht-strikter Modus: Warnung (abgeschnittener Wert) → Rollback', async () => {
      await exec(`SET GLOBAL sql_mode = ''`);
      const fresh = createDriver(cfgFor(kind), pwFor(kind));
      try {
        const rows = (await fresh.fetchPage(meta, { offset: 0, limit: 100 })).rows;
        const plan = buildPlan(d, meta, rows, { updates: [{ row: byId(rows, '3'), values: { name: 'x'.repeat(50) } }], inserts: [], deletes: [] });
        await assert.rejects(executePlan(fresh, meta, plan), /produced warnings/);
        assert.equal((await one(`SELECT name FROM ${T} WHERE id = 3`)).name, 'c');
      } finally {
        await exec(`SET GLOBAL sql_mode = DEFAULT`);
        await fresh.end();
      }
    });
  }

  await test('DELETE nur, wenn die Zeile noch unverändert ist; Rückgängig stellt sie wieder her', async () => {
    const rows = await page();
    const plan = buildPlan(d, meta, rows, { updates: [], inserts: [], deletes: [byId(rows, '3')] });
    await exec(`UPDATE ${T} SET price = 2 WHERE id = 3`);
    await assert.rejects(executePlan(rw, meta, plan), /matched no row/);
    const rows2 = await page();
    const done = await executePlan(rw, meta, buildPlan(d, meta, rows2, { updates: [], inserts: [], deletes: [byId(rows2, '3')] }));
    assert.equal(Number((await one(`SELECT COUNT(*) AS n FROM ${T} WHERE id = 3`)).n), 0);
    await exec(done[0].revert!);
    const r = await one(`SELECT name, price FROM ${T} WHERE id = 3`);
    assert.equal(r.name, 'c');
    assert.equal(String(r.price), '2.0000');
  });

  await test('Löschen und Wiederherstellen einer Zeile mit Binär-, FLOAT- und (PG) Array/JSON-Spalten', async () => {
    const rows = await page();
    const done = await executePlan(rw, meta, buildPlan(d, meta, rows, { updates: [], inserts: [], deletes: [byId(rows, '9007199254740993')] }));
    await exec(done[0].revert!);
    const rows2 = await page();
    const r = rows2[byId(rows2, '9007199254740993')];
    assert.equal(r[2], '12345678901234.5678');
    assert.equal((r[6] as Buffer).toString('hex'), '01020304');
  });

  await test('INSERT mit Auto-ID und Rückgängig-SQL', async () => {
    const rows = await page();
    const done = await executePlan(rw, meta, buildPlan(d, meta, rows, { updates: [], inserts: [{ values: { name: 'neu', price: '1.5' } }], deletes: [] }));
    assert.match(done[0].revert!, /^DELETE FROM .*items.* WHERE .id. = '\d+';$/);
    await exec(done[0].revert!);
    assert.equal(Number((await one(`SELECT COUNT(*) AS n FROM ${T} WHERE name = 'neu'`)).n), 0);
  });

  await test('Plan-Prüfungen: NULL in NOT NULL, Binärspalte, unbekannte Spalte, Pflichtfeld, Zeilennummer', async () => {
    const rows = await page();
    const i = byId(rows, '2');
    const bp = (c: any) => buildPlan(d, meta, rows, { updates: [], inserts: [], deletes: [], ...c });
    assert.throws(() => bp({ updates: [{ row: i, values: { name: null } }] }), /NULL/);
    assert.throws(() => bp({ updates: [{ row: i, values: { uid: 'x' } }] }), /not editable/);
    assert.throws(() => bp({ updates: [{ row: i, values: { 'x"; DROP TABLE items; --': 'x' } }] }), /Unknown column/);
    assert.throws(() => bp({ inserts: [{ values: { price: '1' } }] }), /name needs a value/);
    assert.throws(() => bp({ updates: [{ row: 999, values: { note: 'x' } }] }), /row number/);
    assert.throws(() => bp({ updates: [{ row: i, values: { note: 'x' } }], deletes: [i] }), /same time/);
  });

  await test('Werte mit Sonderzeichen werden als Parameter übergeben', async () => {
    const rows = await page();
    const evil = `'); DELETE FROM items; -- \\ "`;
    const done = await executePlan(rw, meta, buildPlan(d, meta, rows, { updates: [{ row: byId(rows, '2'), values: { note: evil } }], inserts: [], deletes: [] }));
    assert.equal((await one(`SELECT note FROM ${T} WHERE id = 2`)).note, evil);
    assert.ok(Number((await one(`SELECT COUNT(*) AS n FROM ${T}`)).n) >= 3);
    // Das Rückgängig-SQL arbeitet mit Literalen – es muss trotzdem exakt passen
    await exec(done[0].revert!);
    assert.equal((await one(`SELECT note FROM ${T} WHERE id = 2`)).note, 'fremd');
  });

  await test('Schemaänderung zwischen Laden und Ausführen → Abbruch', async () => {
    const rows = await page();
    const plan = buildPlan(d, meta, rows, { updates: [{ row: byId(rows, '2'), values: { note: 'y' } }], inserts: [], deletes: [] });
    await exec(`ALTER TABLE ${T} ADD COLUMN extra INT NULL`);
    try {
      await assert.rejects(executePlan(rw, meta, plan), /table structure/);
    } finally {
      await exec(`ALTER TABLE ${T} DROP COLUMN extra`);
    }
  });

  await test('Mehrere Spaltenfilter (enthält, =, >, NULL, !NULL) und Sortierung', async () => {
    const f = async (filters: any[]) => (await rw.fetchPage(meta, { offset: 0, limit: 100, filters })).rows.map((r) => r[0]).sort();
    assert.deepEqual(await f([{ column: 'name', text: 'GRO' }]), ['9007199254740993']); // ohne Groß-/Kleinschreibung
    assert.deepEqual(await f([{ column: 'id', text: '=2' }]), ['2']);
    assert.deepEqual(await f([{ column: 'id', text: '>2' }, { column: 'name', text: 'c' }]), ['3']);
    assert.deepEqual(await f([{ column: 'price', text: 'NULL' }]), ['2']);
    assert.deepEqual(await f([{ column: 'price', text: '!null' }]), ['3', '9007199254740993']);
    assert.deepEqual(await f([{ column: 'note', text: '%' }]), []); // % ist hier ein normales Zeichen
    assert.deepEqual(await f([{ column: 'created', text: '2024-02' }]), ['9007199254740993']); // auch Nicht-Text-Spalten
    assert.deepEqual(await f([{ column: 'name', text: '   ' }]), ['2', '3', '9007199254740993']);
    const s = await rw.fetchPage(meta, { offset: 0, limit: 1, sort: { column: 'id', dir: 'DESC' } });
    assert.equal(s.rows[0][0], '9007199254740993');
    assert.equal(s.hasMore, true);
    await assert.rejects(rw.fetchPage(meta, { offset: 0, limit: 1, filters: [{ column: 'id; DROP', text: '1' }] }), /Unknown column/);
  });

  if (kind === 'mysql') {
    await test('MySQL: ungenutzte Verbindungen werden geschlossen', async () => {
      const drv = createDriver(cfgFor(kind), pwFor(kind));
      const core = (drv as any).pool.pool;
      assert.equal(core.config.idleTimeout, 60000);
      core.config.idleTimeout = 500; // im Test verkürzt
      try {
        await drv.version();
        assert.equal(core._allConnections.length, 1);
        await new Promise((r) => setTimeout(r, 2500));
        assert.equal(core._allConnections.length, 0, 'Verbindung sollte geschlossen sein');
        assert.ok((await drv.version()).length > 0, 'danach automatisch neu verbunden');
      } finally {
        await drv.end();
      }
    });

    await test('MySQL: Zwischenspeicher für vorbereitete Anweisungen ist begrenzt', async () => {
      assert.equal((rw as any).pool.pool.config.connectionConfig.maxPreparedStatements, 50);
    });
  }

  if (kind === 'postgres') {
    await test('Postgres: GENERATED ALWAYS Identity nicht editierbar, INSERT nutzt RETURNING', async () => {
      const m2 = await rw.loadTableMeta(otherRef('always'));
      assert.equal(m2.columns[0].editable, false);
      const done = await executePlan(rw, m2, buildPlan(d, m2, [], { updates: [], inserts: [{ values: { v: 'a' } }], deletes: [] }));
      assert.match(done[0].revert!, /DELETE FROM "app"."always" WHERE "id" = '1';/);
    });
  }

  await usersSuite(kind, rw);

  if (kind === 'mysql') await exec(`DROP DATABASE ${DB}`);
  await rw.end();
  if (kind === 'postgres') {
    const admin = createDriver(cfgFor(kind, 'postgres'), pwFor(kind));
    await admin.query(null, `DROP DATABASE ${DB} WITH (FORCE)`);
    await admin.end();
  }
}

async function usersSuite(kind: DbKind, rw: Driver) {
  const ua = createUserAdmin(rw);
  const NAME = "tv_user'; x";
  // '%': Bei Docker unter Windows kommt die Verbindung aus dem Netz des Containers, nicht von localhost.
  const host = '%';
  const idOf = (name: string) => (kind === 'mysql' ? JSON.stringify([name, host]) : name);
  const id = idOf(NAME);
  // Aufräumen aus früheren Läufen
  try {
    await rw.execAdmin(null, kind === 'mysql' ? `DROP USER IF EXISTS 'tv_user\\'; x'@'%'` : `DROP ROLE IF EXISTS "tv_user'; x"`);
  } catch { /* egal */ }

  await test('Benutzer anlegen (Name mit Sonderzeichen), Passwort ist in der Vorschau maskiert', async () => {
    const plan = await ua.plan([{ op: 'create', name: NAME, host, password: "geh'eim\\1" }]);
    assert.ok(plan[0].preview.includes("'********'"));
    assert.ok(!plan[0].preview.includes('geh'));
    await ua.execute(plan);
    assert.ok((await ua.listUsers()).some((u) => u.id === id));
  });

  await test('Anmelden mit dem neuen Benutzer und Passwort mit Sonderzeichen', async () => {
    const c = cfgFor(kind, kind === 'postgres' ? DB : undefined);
    const drv = createDriver({ ...c, user: NAME }, "geh'eim\\1");
    try {
      assert.ok((await drv.version()).length > 0);
    } finally {
      await drv.end();
    }
  });

  const scope: any = kind === 'mysql' ? { level: 'database', database: DB } : { level: 'schema', database: DB, schema: 'app' };
  const sel = kind === 'mysql' ? 'SELECT' : 'tables:SELECT';
  const upd = kind === 'mysql' ? 'UPDATE' : 'tables:UPDATE';

  await test('Rechte vergeben und wieder lesen', async () => {
    const extra = kind === 'postgres' ? ['schema:USAGE'] : [];
    await ua.execute(await ua.plan([{ op: 'privileges', id, scope, grant: [sel, upd, ...extra], revoke: [] }]));
    const p = await ua.loadPrivileges(id, scope);
    assert.equal(p.state[sel], true);
    assert.equal(p.state[upd], true);
    if (kind === 'postgres') {
      await ua.execute(await ua.plan([{ op: 'privileges', id, scope: { level: 'database', database: DB }, grant: ['CONNECT'], revoke: [] }]));
      assert.equal((await ua.loadPrivileges(id, { level: 'database', database: DB })).state.CONNECT, true);
    }
    const lines = await ua.describe(id);
    assert.ok(lines.length > 0);
    assert.ok(!lines.join('\n').match(/'\*[0-9A-F]{40}'/), 'Passwort-Hash darf nicht angezeigt werden');
  });

  if (kind === 'postgres') {
    await test('Postgres: INSERT ergänzt automatisch USAGE auf die Sequenzen', async () => {
      const plan = await ua.plan([{ op: 'privileges', id, scope, grant: ['tables:INSERT'], revoke: [] }]);
      assert.ok(plan.some((s) => /GRANT USAGE ON ALL SEQUENCES IN SCHEMA "app"/.test(s.sql)), plan.map((s) => s.sql).join('\n'));
      await ua.execute(plan);
      const st = (await ua.loadPrivileges(id, scope)).state;
      assert.equal(st['sequences:USAGE'], true);
      assert.equal(st['tables:INSERT'], true);
    });
    await test('Postgres: teilweise vergebene Tabellenrechte werden als „mixed“ erkannt', async () => {
      await rw.execAdmin(DB, `REVOKE SELECT ON app.nokey FROM "tv_user'; x"`);
      assert.equal((await ua.loadPrivileges(id, scope)).state[sel], 'mixed');
    });
    await test('Postgres: Attribute ändern', async () => {
      await ua.execute(await ua.plan([{ op: 'attributes', id, set: { CREATEDB: true } }]));
      assert.equal((await ua.listUsers()).find((u) => u.id === id)!.attributes!.CREATEDB, true);
    });
  }

  await test('Rechte entziehen', async () => {
    await ua.execute(await ua.plan([{ op: 'privileges', id, scope, grant: [], revoke: [upd] }]));
    assert.equal((await ua.loadPrivileges(id, scope)).state[upd], false);
  });

  await test('Unzulässiges wird abgelehnt (unbekanntes Recht, eigenen Benutzer löschen/entziehen, unbekannte DB)', async () => {
    await assert.rejects(ua.plan([{ op: 'privileges', id, scope, grant: ['ALL; DROP'], revoke: [] }]), /Unknown privilege/);
    const me = (await ua.listUsers()).find((u) => u.isCurrent)!;
    await assert.rejects(ua.plan([{ op: 'drop', id: me.id }]), /logged in/);
    await assert.rejects(ua.plan([{ op: 'privileges', id: me.id, scope, grant: [], revoke: [sel] }]), /logged in/);
    await assert.rejects(
      ua.plan([{ op: 'privileges', id, scope: kind === 'mysql' ? { level: 'database', database: 'gibtsnicht' } : { level: 'database', database: 'gibtsnicht' }, grant: [sel], revoke: [] }]),
      /nknown/,
    );
  });

  await test('Rolle, über die der angemeldete Benutzer Rechte hat: Warnung beim Löschen/Entziehen', async () => {
    const me = (await ua.listUsers()).find((u) => u.isCurrent)!;
    if (kind === 'mysql') {
      await rw.execAdmin(null, `DROP ROLE IF EXISTS tv_grp`);
      await rw.execAdmin(null, `CREATE ROLE tv_grp`);
      await rw.execAdmin(null, `GRANT tv_grp TO ${JSON.parse(me.id).map((x: string) => `'${x}'`).join('@')}`);
    } else {
      await rw.execAdmin(null, `DROP ROLE IF EXISTS tv_grp`);
      await rw.execAdmin(null, `CREATE ROLE tv_grp NOLOGIN`);
      await rw.execAdmin(null, `GRANT tv_grp TO ${me.name}`);
    }
    try {
      const role = (await ua.listUsers()).find((u) => u.name === 'tv_grp')!;
      assert.equal(role.usedBySelf, true);
      assert.ok(!(await ua.listUsers()).find((u) => u.id === id)!.usedBySelf, 'fremder Benutzer');
      const plan = await ua.plan([{ op: 'drop', id: role.id }]);
      assert.match(plan[0].warning ?? '', /lock you out/);
      const revokeScope: any = kind === 'mysql' ? { level: 'global' } : { level: 'database', database: DB };
      const rplan = await ua.plan([{ op: 'privileges', id: role.id, scope: revokeScope, grant: [], revoke: [kind === 'mysql' ? 'SELECT' : 'CONNECT'] }]);
      assert.match(rplan[0].warning ?? '', /lock you out/);
    } finally {
      await rw.execAdmin(null, `DROP ROLE IF EXISTS tv_grp`);
    }
  });

  if (kind === 'mysql') {
    await test('MySQL: Datenbankname mit _ wird in GRANT maskiert (kein Platzhalter)', async () => {
      const plan = await ua.plan([{ op: 'privileges', id, scope: { level: 'database', database: DB }, grant: ['INSERT'], revoke: [] }]);
      assert.ok(plan[0].sql.includes('`tablevault\\_test`.*'), plan[0].sql);
    });
  }

  await test('Passwort ändern und Benutzer löschen', async () => {
    await ua.execute(await ua.plan([{ op: 'password', id, password: 'neu-1234' }]));
    if (kind === 'postgres') {
      await rw.execAdmin(DB, `REVOKE ALL ON ALL TABLES IN SCHEMA app FROM "tv_user'; x"`);
      await rw.execAdmin(DB, `REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM "tv_user'; x"`);
      await rw.execAdmin(DB, `REVOKE ALL ON SCHEMA app FROM "tv_user'; x"`);
      await rw.execAdmin(null, `REVOKE ALL ON DATABASE ${DB} FROM "tv_user'; x"`);
    }
    await ua.execute(await ua.plan([{ op: 'drop', id }]));
    assert.ok(!(await ua.listUsers()).some((u) => u.id === id));
  });

  if (kind === 'postgres') {
    await test('Postgres: Fehler in einer Transaktion rollt alle Benutzeränderungen zurück', async () => {
      const plan = await ua.plan([
        { op: 'create', name: 'tv_tmp', password: 'x1', login: true },
        { op: 'privileges', id: (await ua.listUsers()).find((u) => u.isCurrent)!.id, scope: { level: 'database', database: DB }, grant: ['CONNECT'], revoke: [] },
      ]);
      plan.push({ ...plan[1], sql: 'GRANT NONSENSE', description: 'kaputt' });
      await assert.rejects(ua.execute(plan), /kaputt/);
      assert.ok(!(await ua.listUsers()).some((u) => u.id === 'tv_tmp'));
    });
  }
}

async function main() {
  const which = (process.argv[2] ?? 'mysql,postgres').split(',') as DbKind[];
  assertSafeTestTarget(which.map((k) => cfgFor(k).host));
  await rulesSuite();
  for (const k of which) await suite(k);
  console.log(failures ? `\n${failures} Test(s) fehlgeschlagen` : '\nAlle Tests bestanden');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
