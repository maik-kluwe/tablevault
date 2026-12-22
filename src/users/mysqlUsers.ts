import { escape as mysqlEscape, escapeId } from 'mysql2';
import { MysqlDriver } from '../drivers/mysqlDriver';
import {
  AdminStatement, assertNotSelf, checkPrivLists, grantRevoke, joinWarnings, MASK, ownPasswordNote, PrivDef, PrivState, requireUser,
  runSequential, Scope, SELF_PROTECTION, selfViaRoleWarning, sortChanges, UserAdmin, UserChange, UserInfo, validateName, validatePassword,
} from './types';
import { t } from '../i18n';

/** Rechte auf Datenbankebene: [Recht, Spalte in mysql.db / mysql.user, gefährlich?] */
const DB_PRIVS: [string, string, boolean?][] = [
  ['SELECT', 'Select_priv'], ['INSERT', 'Insert_priv'], ['UPDATE', 'Update_priv'], ['DELETE', 'Delete_priv'],
  ['CREATE', 'Create_priv'], ['DROP', 'Drop_priv', true], ['ALTER', 'Alter_priv'], ['INDEX', 'Index_priv'],
  ['REFERENCES', 'References_priv'], ['CREATE TEMPORARY TABLES', 'Create_tmp_table_priv'], ['LOCK TABLES', 'Lock_tables_priv'],
  ['CREATE VIEW', 'Create_view_priv'], ['SHOW VIEW', 'Show_view_priv'], ['CREATE ROUTINE', 'Create_routine_priv'],
  ['ALTER ROUTINE', 'Alter_routine_priv'], ['EXECUTE', 'Execute_priv'], ['EVENT', 'Event_priv'], ['TRIGGER', 'Trigger_priv'],
  ['GRANT OPTION', 'Grant_priv', true],
];
const GLOBAL_ONLY: [string, string, boolean?][] = [
  ['SHOW DATABASES', 'Show_db_priv'], ['PROCESS', 'Process_priv', true], ['RELOAD', 'Reload_priv', true],
  ['CREATE USER', 'Create_user_priv', true], ['FILE', 'File_priv', true], ['SUPER', 'Super_priv', true],
  ['SHUTDOWN', 'Shutdown_priv', true], ['REPLICATION CLIENT', 'Repl_client_priv'], ['REPLICATION SLAVE', 'Repl_slave_priv', true],
];

// Stable group ids; the webview translates them into headings.
const group = (k: string) =>
  ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(k) ? 'data'
  : GLOBAL_ONLY.some((g) => g[0] === k) ? 'server'
  : k === 'GRANT OPTION' ? 'grant'
  : 'structure';
const toDefs = (list: [string, string, boolean?][]): PrivDef[] => list.map(([key, , dangerous]) => ({ key, label: key, group: group(key), dangerous: !!dangerous }));
const DB_DEFS = toDefs(DB_PRIVS);
const GLOBAL_DEFS = toDefs([...DB_PRIVS, ...GLOBAL_ONLY]);

/** In GRANT auf Datenbankebene sind _ und % Platzhalter – für einen exakten Namen müssen sie maskiert werden. */
export const escapeDbPattern = (db: string) => db.replace(/[\\_%]/g, (c) => '\\' + c);

export class MysqlUserAdmin implements UserAdmin {
  readonly attributeDefs: PrivDef[] = [];
  readonly supportsHosts = true;

  constructor(private d: MysqlDriver) {}

  private parseId(id: string): { user: string; host: string } {
    try {
      const v = JSON.parse(id);
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string') return { user: v[0], host: v[1] };
    } catch {
      /* unten */
    }
    throw new Error(t('Invalid user id.'));
  }

  /** String-Literal, das auch bei NO_BACKSLASH_ESCAPES korrekt ist. */
  private async literalFn(): Promise<(s: string) => string> {
    const [r] = await this.d.query(null, 'SELECT @@SESSION.sql_mode AS m');
    if (String(r.m ?? '').toUpperCase().includes('NO_BACKSLASH_ESCAPES')) return (s) => `'${s.replace(/'/g, "''")}'`;
    return (s) => mysqlEscape(s);
  }

  private async current(): Promise<{ user: string; host: string }> {
    const [r] = await this.d.query(null, 'SELECT CURRENT_USER() AS u');
    const s = String(r.u);
    const at = s.lastIndexOf('@');
    return { user: s.slice(0, at), host: s.slice(at + 1) };
  }

  async listUsers(): Promise<UserInfo[]> {
    let rows: any[];
    try {
      rows = await this.d.query(null, `SELECT User AS u, Host AS h, is_role AS r FROM mysql.user ORDER BY User, Host`);
    } catch {
      rows = await this.d.query(null, `SELECT User AS u, Host AS h FROM mysql.user ORDER BY User, Host`);
    }
    const cur = await this.current();
    const viaRoles = await this.applicableRoles();
    return rows.map((r) => {
      const user = String(r.u);
      const host = String(r.h);
      const isRole = r.r === 'Y';
      return {
        id: JSON.stringify([user, host]),
        label: isRole ? user : `${user}@${host}`,
        name: user,
        host,
        isRole,
        isCurrent: user === cur.user && host === cur.host,
        usedBySelf: viaRoles.has(JSON.stringify([user, host])),
      };
    });
  }

  /** Rollen, über die der angemeldete Benutzer Rechte erhält (MariaDB-Rollen, MySQL-8-Rollen). */
  private async applicableRoles(): Promise<Set<string>> {
    try {
      const rows = await this.d.query(null, 'SELECT * FROM information_schema.APPLICABLE_ROLES');
      // MariaDB: Rollen haben den Host ''; MySQL 8 liefert ROLE_HOST.
      return new Set(rows.map((r) => JSON.stringify([String(r.ROLE_NAME), String(r.ROLE_HOST ?? '')])));
    } catch {
      return new Set();
    }
  }

  async describe(id: string): Promise<string[]> {
    const { user, host } = this.parseId(id);
    const lit = await this.literalFn();
    const rows = await this.d.query(null, `SHOW GRANTS FOR ${lit(user)}@${lit(host)}`);
    // MariaDB zeigt in SHOW GRANTS den Passwort-Hash – der gehört nicht in die Oberfläche.
    return rows.map((r) => String(Object.values(r)[0]).replace(/((?:BY PASSWORD|USING)\s+)'[^']*'/gi, "$1'********'"));
  }

  async scopes(): Promise<Scope[]> {
    const dbs = await this.d.serverDatabases(true);
    return [{ level: 'global' }, ...dbs.map((database) => ({ level: 'database' as const, database }))];
  }

  async listSchemas(): Promise<string[]> {
    return [];
  }

  /** Findet den mysql.db-Eintrag für eine Datenbank: exakt maskiert oder (falls so vergeben) das Muster. */
  private async dbRow(user: string, host: string, db: string): Promise<{ row: any | null; pattern: string }> {
    const escaped = escapeDbPattern(db);
    const rows = await this.d.query(null, `SELECT * FROM mysql.db WHERE User = ? AND Host = ? AND Db IN (?, ?)`, [user, host, escaped, db]);
    const exact = rows.find((r) => r.Db === escaped);
    if (exact) return { row: exact, pattern: escaped };
    const raw = rows.find((r) => r.Db === db);
    if (raw) return { row: raw, pattern: db };
    return { row: null, pattern: escaped };
  }

  async loadPrivileges(id: string, scope: Scope) {
    const { user, host } = this.parseId(id);
    if (scope.level === 'global') {
      const rows = await this.d.query(null, `SELECT * FROM mysql.user WHERE User = ? AND Host = ?`, [user, host]);
      if (!rows.length) throw new Error(t('User not found.'));
      const state: PrivState = {};
      for (const [k, col] of [...DB_PRIVS, ...GLOBAL_ONLY]) state[k] = rows[0][col] === 'Y';
      return { defs: GLOBAL_DEFS, state, note: t('Global privileges apply to all databases (*.*).') };
    }
    if (scope.level !== 'database') throw new Error(t('Invalid scope.'));
    const { row, pattern } = await this.dbRow(user, host, scope.database);
    const state: PrivState = {};
    for (const [k, col] of DB_PRIVS) state[k] = !!row && row[col] === 'Y';
    const note =
      pattern !== escapeDbPattern(scope.database)
        ? t('These privileges are granted through the pattern "{0}" (_ and % are wildcards) and may also apply to other databases. Changes affect this pattern.', pattern)
        : t('Table and column privileges only appear above under "Current privileges".');
    return { defs: DB_DEFS, state, note };
  }

  async plan(changes: UserChange[]): Promise<AdminStatement[]> {
    if (!Array.isArray(changes) || changes.length === 0) throw new Error(t('There are no changes.'));
    const lit = await this.literalFn();
    const users = await this.listUsers();
    const acc = (u: UserInfo) => `${lit(u.name)}@${lit(u.host!)}`;
    const dbs = new Set(await this.d.serverDatabases(true));
    const out: AdminStatement[] = [];

    for (const c of sortChanges(changes)) {
      switch (c.op) {
        case 'create': {
          const name = validateName(c.name, t('User name'));
          const host = validateName(c.host ?? '%', t('Host'));
          const pw = validatePassword(c.password);
          if (users.some((u) => u.name === name && u.host === host)) throw new Error(t('User {0} already exists.', `${name}@${host}`));
          const account = acc({ name, host } as UserInfo);
          out.push({
            description: t('Create user {0}', `${name}@${host}`),
            sql: `CREATE USER ${account} IDENTIFIED BY ${lit(pw)}`,
            preview: `CREATE USER ${account} IDENTIFIED BY ${MASK};`,
            database: null,
            warning: host === '%' ? t('Host "%": login is possible from any machine.') : undefined,
          });
          break;
        }
        case 'drop': {
          const u = requireUser(users, c.id);
          assertNotSelf(u, true, SELF_PROTECTION.drop);
          out.push({ description: t('Delete user {0}', u.label), sql: `DROP USER ${acc(u)}`, preview: `DROP USER ${acc(u)};`, database: null, warning: joinWarnings(t('Deleting cannot be undone.'), selfViaRoleWarning(u, true)) });
          break;
        }
        case 'password': {
          const u = requireUser(users, c.id);
          const pw = validatePassword(c.password);
          out.push({
            description: t('Change password of {0}', u.label),
            sql: `ALTER USER ${acc(u)} IDENTIFIED BY ${lit(pw)}`,
            preview: `ALTER USER ${acc(u)} IDENTIFIED BY ${MASK};`,
            database: null,
            warning: u.isCurrent ? ownPasswordNote() : undefined,
            newOwnPassword: u.isCurrent ? pw : undefined,
          });
          break;
        }
        case 'attributes':
          throw new Error(t('Attributes are not supported for MySQL/MariaDB.'));
        case 'privileges': {
          const u = requireUser(users, c.id);
          let on: string;
          let defs: PrivDef[];
          let where: string;
          if (c.scope?.level === 'global') {
            [on, defs, where] = ['*.*', GLOBAL_DEFS, 'global'];
          } else if (c.scope?.level === 'database' && dbs.has(c.scope.database)) {
            const { pattern } = await this.dbRow(u.name, u.host!, c.scope.database);
            [on, defs, where] = [`${escapeId(pattern)}.*`, DB_DEFS, t('on {0}', c.scope.database)];
          } else {
            throw new Error(t('Invalid or unknown database.'));
          }
          const { grant, revoke } = checkPrivLists(defs, c.grant, c.revoke);
          assertNotSelf(u, revoke.length > 0, SELF_PROTECTION.revoke);
          out.push(
            ...grantRevoke({
              grant, revoke, on, grantee: acc(u), label: `${u.label} ${where}`, database: null,
              // GRANT OPTION ist kein normales Recht, sondern der Zusatz WITH GRANT OPTION
              shapeGrant: (privs) => {
                const plain = privs.filter((k) => k !== 'GRANT OPTION');
                return { privs: plain.length ? plain : ['USAGE'], suffix: privs.includes('GRANT OPTION') ? ' WITH GRANT OPTION' : '' };
              },
              warnRevoke: selfViaRoleWarning(u, true),
              warnGrant: (privs) => {
                const danger = privs.filter((k) => defs.find((x) => x.key === k)?.dangerous);
                return danger.length ? t('Far-reaching privileges: {0}', danger.join(', ')) : on === '*.*' ? t('Global privileges apply to all databases.') : undefined;
              },
            }),
          );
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
    // Benutzer- und Rechteanweisungen sind bei MySQL/MariaDB nicht transaktional: einzeln ausführen, beim ersten Fehler stoppen.
    await runSequential(statements, (s) => this.d.execAdmin(null, s.sql));
    return { atomic: false };
  }
}
