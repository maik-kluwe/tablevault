import { pgLiteral, pgQuoteId } from '../dialect';
import { PgDriver } from '../drivers/pgDriver';
import {
  AdminExecError, AdminStatement, assertNotSelf, checkPrivLists, grantRevoke, MASK, ownPasswordNote, PrivDef, PrivState,
  joinWarnings, requireUser, runSequential, Scope, SELF_PROTECTION, selfViaRoleWarning, sortChanges, UserAdmin, UserChange, UserInfo, validateName, validatePassword,
} from './types';
import { t } from '../i18n';

// Functions: the translation is only wired up on activation. `group` is a stable id the webview translates.
const attrs = (): PrivDef[] => [
  { key: 'LOGIN', label: t('Log in (LOGIN)'), group: 'attributes' },
  { key: 'CREATEDB', label: t('Create databases (CREATEDB)'), group: 'attributes' },
  { key: 'CREATEROLE', label: t('Manage roles (CREATEROLE)'), group: 'attributes', dangerous: true },
  { key: 'SUPERUSER', label: t('Superuser (SUPERUSER)'), group: 'attributes', dangerous: true },
];
const ATTR_COLUMN: Record<string, string> = { LOGIN: 'rolcanlogin', CREATEDB: 'rolcreatedb', CREATEROLE: 'rolcreaterole', SUPERUSER: 'rolsuper' };

const TABLE_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const SEQUENCE_PRIVS = ['USAGE', 'SELECT', 'UPDATE'];
const dbDefs = (): PrivDef[] => [
  { key: 'CONNECT', label: 'CONNECT', group: 'database' },
  { key: 'CREATE', label: t('CREATE (create schemas)'), group: 'database' },
  { key: 'TEMPORARY', label: 'TEMPORARY', group: 'database' },
];
const schemaDefs = (): PrivDef[] => [
  { key: 'schema:USAGE', label: 'USAGE', group: 'schema' },
  { key: 'schema:CREATE', label: t('CREATE (create objects)'), group: 'schema' },
  ...TABLE_PRIVS.map((p) => ({ key: `tables:${p}`, label: p, group: 'tables', dangerous: p === 'TRUNCATE' })),
  ...SEQUENCE_PRIVS.map((p) => ({ key: `sequences:${p}`, label: p, group: 'sequences' })),
];
/** Objektarten, die GRANT … ON ALL TABLES bzw. ALL SEQUENCES IN SCHEMA erfasst. */
const TABLE_KINDS = ['r', 'p', 'v', 'm', 'f'];
const SEQUENCE_KINDS = ['S'];

const isTrue = (v: unknown) => v === true || v === 't';

export class PgUserAdmin implements UserAdmin {
  get attributeDefs() {
    return attrs();
  }
  readonly supportsHosts = false;

  constructor(private d: PgDriver) {}

  private async current(): Promise<string> {
    const [r] = await this.d.query(null, 'SELECT current_user AS u');
    return String(r.u);
  }

  async listUsers(): Promise<UserInfo[]> {
    const rows = await this.d.query(
      null,
      // Tatsächliche (auch indirekte) Mitgliedschaften des angemeldeten Benutzers. Nicht pg_has_role:
      // das meldet für Superuser jede Rolle und würde überall warnen.
      `WITH RECURSIVE mine AS (
         SELECT roleid FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
         UNION
         SELECT a.roleid FROM pg_auth_members a JOIN mine ON a.member = mine.roleid
       )
       SELECT rolname, rolcanlogin, rolcreatedb, rolcreaterole, rolsuper, oid IN (SELECT roleid FROM mine) AS via
         FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY rolname`,
    );
    const cur = await this.current();
    return rows.map((r) => {
      const attributes: Record<string, boolean> = {};
      for (const a of this.attributeDefs) attributes[a.key] = isTrue(r[ATTR_COLUMN[a.key]]);
      return {
        id: String(r.rolname), label: String(r.rolname), name: String(r.rolname), attributes,
        isRole: !attributes.LOGIN, isCurrent: r.rolname === cur, usedBySelf: isTrue(r.via),
      };
    });
  }

  async describe(id: string): Promise<string[]> {
    const role = await this.requireRole(id);
    const out: string[] = [];
    const own = this.attributeDefs.filter((a) => role.attributes![a.key]).map((a) => a.key);
    out.push(t('Attributes: {0}', own.length ? own.join(', ') : t('(none)')));
    const m = await this.d.query(
      null,
      `SELECT b.rolname FROM pg_auth_members m JOIN pg_roles b ON b.oid = m.roleid JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = $1 ORDER BY 1`,
      [id],
    );
    out.push(t('Member of: {0}', m.length ? m.map((x) => x.rolname).join(', ') : t('(no role)')));
    const dbs = await this.d.query(
      null,
      `SELECT d.datname, string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type) AS privs
         FROM pg_database d, aclexplode(d.datacl) a
        WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)
        GROUP BY d.datname ORDER BY d.datname`,
      [id],
    );
    for (const r of dbs) out.push(t('Database {0}: {1}', r.datname, r.privs));
    const owned = await this.d.query(null, `SELECT datname FROM pg_database WHERE datdba = (SELECT oid FROM pg_roles WHERE rolname = $1) ORDER BY 1`, [id]);
    if (owned.length) out.push(t('Owner of database(s): {0}', owned.map((x) => x.datname).join(', ')));
    return out;
  }

  async scopes(): Promise<Scope[]> {
    return (await this.d.listDatabases()).map((database) => ({ level: 'database' as const, database }));
  }

  listSchemas(database: string): Promise<string[]> {
    return this.d.listSchemas(database);
  }

  private async requireRole(id: string): Promise<UserInfo> {
    return requireUser(await this.listUsers(), id);
  }

  private async requireScope(scope: Scope) {
    if (!scope || (scope.level !== 'database' && scope.level !== 'schema')) throw new Error(t('Invalid scope.'));
    const dbs = await this.d.listDatabases();
    if (!dbs.includes(scope.database)) throw new Error(t('Unknown database.'));
    if (scope.level === 'schema' && !(await this.d.listSchemas(scope.database)).includes(scope.schema)) throw new Error(t('Unknown schema.'));
  }

  async loadPrivileges(id: string, scope: Scope) {
    await this.requireRole(id);
    await this.requireScope(scope);
    const PUBLIC_NOTE = t('Only directly granted privileges are shown, not those from PUBLIC or role memberships.');
    if (scope.level === 'database') {
      const rows = await this.d.query(
        null,
        `SELECT a.privilege_type AS p FROM pg_database d, aclexplode(d.datacl) a
          WHERE d.datname = $1 AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)`,
        [scope.database, id],
      );
      const have = new Set(rows.map((r) => String(r.p)));
      const state: PrivState = {};
      const defs = dbDefs();
      for (const d of defs) state[d.key] = have.has(d.key);
      return { defs, state, note: PUBLIC_NOTE };
    }
    const s = scope as { database: string; schema: string };
    const sch = await this.d.query(
      s.database,
      `SELECT a.privilege_type AS p FROM pg_namespace n, aclexplode(n.nspacl) a
        WHERE n.nspname = $1 AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)`,
      [s.schema, id],
    );
    const haveSchema = new Set(sch.map((r) => String(r.p)));
    const state: PrivState = { 'schema:USAGE': haveSchema.has('USAGE'), 'schema:CREATE': haveSchema.has('CREATE') };
    const tables = await this.objectPrivileges(s.database, s.schema, id, TABLE_KINDS, TABLE_PRIVS, 'tables', state);
    const sequences = await this.objectPrivileges(s.database, s.schema, id, SEQUENCE_KINDS, SEQUENCE_PRIVS, 'sequences', state);
    const disabled = [
      ...(tables === 0 ? TABLE_PRIVS.map((p) => `tables:${p}`) : []),
      ...(sequences === 0 ? SEQUENCE_PRIVS.map((p) => `sequences:${p}`) : []),
    ];
    const note =
      (tables === 0
        ? t('The schema contains no tables.')
        : t('Table privileges apply to the existing tables/views ({0}); "partly" means not to all of them. Tables created later do not get them automatically.', tables)) +
      ' ' +
      (sequences > 0 ? t('To insert rows with an automatic ID, USAGE on the sequences is needed; it is added automatically when INSERT is granted.') + ' ' : '') +
      PUBLIC_NOTE;
    return { defs: schemaDefs(), state, note, disabled };
  }

  /**
   * Zählt, auf wie vielen Objekten (Tabellen bzw. Sequenzen) des Schemas die Rolle jedes Recht direkt hat,
   * und trägt true/false/'mixed' in `state` ein. Liefert die Anzahl der Objekte.
   */
  private async objectPrivileges(database: string, schema: string, role: string, kinds: string[], privs: string[], prefix: string, state: PrivState) {
    const rows = await this.d.query(
      database,
      `SELECT p.priv,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM aclexplode(c.relacl) a
                                              WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)
                                                AND a.privilege_type = p.priv)) AS n,
              count(*) AS total
         FROM pg_class c
         JOIN pg_namespace ns ON ns.oid = c.relnamespace
         CROSS JOIN unnest($3::text[]) AS p(priv)
        WHERE ns.nspname = $1 AND c.relkind = ANY($4::"char"[])
        GROUP BY p.priv`,
      [schema, role, privs, kinds],
    );
    let total = 0;
    for (const p of privs) state[`${prefix}:${p}`] = false;
    for (const r of rows) {
      const n = Number(r.n);
      total = Number(r.total);
      state[`${prefix}:${r.priv}`] = n === 0 ? false : n === total ? true : 'mixed';
    }
    return total;
  }

  async plan(changes: UserChange[]): Promise<AdminStatement[]> {
    if (!Array.isArray(changes) || changes.length === 0) throw new Error(t('There are no changes.'));
    const users = await this.listUsers();
    const q = pgQuoteId;
    const out: AdminStatement[] = [];

    for (const c of sortChanges(changes)) {
      switch (c.op) {
        case 'create': {
          const name = validateName(c.name, t('Role name'));
          if (users.some((u) => u.id === name)) throw new Error(t('Role {0} already exists.', name));
          if (/^pg_/i.test(name)) throw new Error(t('Role names starting with "pg_" are reserved.'));
          const login = c.login !== false;
          const pw = login ? validatePassword(c.password) : c.password ? validatePassword(c.password) : null;
          const base = `CREATE ROLE ${q(name)} WITH ${login ? 'LOGIN' : 'NOLOGIN'}`;
          out.push({
            description: login ? t('Create user {0}', name) : t('Create role {0}', name),
            sql: base + (pw ? ` PASSWORD ${pgLiteral(pw)}` : ''),
            preview: base + (pw ? ` PASSWORD ${MASK}` : '') + ';',
            database: null,
          });
          break;
        }
        case 'drop': {
          const u = requireUser(users, c.id);
          assertNotSelf(u, true, SELF_PROTECTION.drop);
          out.push({
            description: t('Delete role {0}', u.name),
            sql: `DROP ROLE ${q(u.name)}`,
            preview: `DROP ROLE ${q(u.name)};`,
            database: null,
            warning: joinWarnings(t('Deleting cannot be undone. The server refuses if the role still owns objects or privileges.'), selfViaRoleWarning(u, true)),
          });
          break;
        }
        case 'password': {
          const u = requireUser(users, c.id);
          const pw = validatePassword(c.password);
          out.push({
            description: t('Change password of {0}', u.name),
            sql: `ALTER ROLE ${q(u.name)} WITH PASSWORD ${pgLiteral(pw)}`,
            preview: `ALTER ROLE ${q(u.name)} WITH PASSWORD ${MASK};`,
            database: null,
            warning: u.isCurrent ? ownPasswordNote() : undefined,
            newOwnPassword: u.isCurrent ? pw : undefined,
          });
          break;
        }
        case 'attributes': {
          const u = requireUser(users, c.id);
          const parts: string[] = [];
          const danger: string[] = [];
          for (const [k, v] of Object.entries(c.set ?? {})) {
            if (!ATTR_COLUMN[k] || typeof v !== 'boolean') throw new Error(t('Unknown attribute: {0}', k));
            if (u.attributes![k] === v) continue;
            assertNotSelf(u, !v, SELF_PROTECTION.attributes);
            parts.push(v ? k : `NO${k}`);
            if (v && this.attributeDefs.find((a) => a.key === k)?.dangerous) danger.push(k);
          }
          if (!parts.length) break;
          const sql = `ALTER ROLE ${q(u.name)} WITH ${parts.join(' ')}`;
          const removes = parts.some((x) => x.startsWith('NO'));
          out.push({
            description: t('Attributes of {0}: {1}', u.name, parts.join(', ')), sql, preview: sql + ';', database: null,
            warning: joinWarnings(danger.length ? t('Far-reaching: {0}', danger.join(', ')) : undefined, selfViaRoleWarning(u, removes)),
          });
          break;
        }
        case 'privileges': {
          const u = requireUser(users, c.id);
          await this.requireScope(c.scope);
          const scope = c.scope;
          const grantee = q(u.name);
          if (scope.level === 'database') {
            const { grant, revoke } = checkPrivLists(dbDefs(), c.grant, c.revoke);
            assertNotSelf(u, revoke.length > 0, SELF_PROTECTION.revoke);
            out.push(...grantRevoke({ grant, revoke, on: `DATABASE ${q(scope.database)}`, grantee, label: t('{0} on database {1}', u.name, scope.database), database: null, warnRevoke: selfViaRoleWarning(u, true) }));
          } else if (scope.level === 'schema') {
            const { grant, revoke } = checkPrivLists(schemaDefs(), c.grant, c.revoke);
            assertNotSelf(u, revoke.length > 0, SELF_PROTECTION.revoke);
            // INSERT in Tabellen mit serial/identity braucht USAGE auf die Sequenzen – sonst schlägt jedes INSERT fehl.
            if (grant.includes('tables:INSERT') && !grant.includes('sequences:USAGE') && !revoke.includes('sequences:USAGE')) {
              const [{ n }] = await this.d.query(
                scope.database,
                `SELECT count(*) AS n FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = $1 AND c.relkind = 'S'`,
                [scope.schema],
              );
              if (Number(n) > 0) grant.push('sequences:USAGE');
            }
            const pick = (list: string[], prefix: string) => list.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
            const where = `${scope.database}.${scope.schema}`;
            const schemaStmts = grantRevoke({
              grant: pick(grant, 'schema:'), revoke: pick(revoke, 'schema:'), on: `SCHEMA ${q(scope.schema)}`, grantee,
              label: t('{0}: schema {1}', u.name, where), database: scope.database, warnRevoke: selfViaRoleWarning(u, true),
            });
            const tableStmts = grantRevoke({
              grant: pick(grant, 'tables:'), revoke: pick(revoke, 'tables:'), on: `ALL TABLES IN SCHEMA ${q(scope.schema)}`, grantee,
              label: t('{0}: all tables in {1}', u.name, where), database: scope.database,
              warnGrant: (privs) => (privs.includes('TRUNCATE') ? t('TRUNCATE empties tables completely.') : undefined),
              warnRevoke: selfViaRoleWarning(u, true),
            });
            const sequenceStmts = grantRevoke({
              grant: pick(grant, 'sequences:'), revoke: pick(revoke, 'sequences:'), on: `ALL SEQUENCES IN SCHEMA ${q(scope.schema)}`, grantee,
              label: t('{0}: all sequences in {1}', u.name, where), database: scope.database, warnRevoke: selfViaRoleWarning(u, true),
            });
            // Reihenfolge: Schema-Zugriff zuerst vergeben, zuletzt entziehen
            const isGrant = (st: AdminStatement) => st.sql.startsWith('GRANT');
            out.push(...schemaStmts.filter(isGrant), ...tableStmts, ...sequenceStmts, ...schemaStmts.filter((st) => !isGrant(st)));
          } else {
            throw new Error(t('Invalid scope.'));
          }
          break;
        }
        default:
          throw new Error(t('Unknown change.'));
      }
    }
    if (out.length === 0) throw new Error(t('There are no changes.'));
    return out;
  }

  async execute(statements: AdminStatement[]) {
    // Postgres kann Rollen- und Rechteänderungen transaktional ausführen – sofern alles in derselben Datenbank läuft.
    const dbs = new Set(statements.map((s) => s.database ?? this.d.loginDb));
    if (dbs.size === 1) {
      try {
        await this.d.transaction([...dbs][0], (tx) => runSequential(statements, async (s) => void (await tx.exec(s.sql, [])), true));
      } catch (e: any) {
        throw e instanceof AdminExecError ? e : new AdminExecError(e?.message ?? String(e), 0, true);
      }
      return { atomic: true };
    }
    await runSequential(statements, (s) => this.d.execAdmin(s.database, s.sql));
    return { atomic: false };
  }
}
