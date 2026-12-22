import { t } from '../i18n';

export interface UserInfo {
  /** Eindeutige ID (MySQL: JSON [user, host]; Postgres: Rollenname). */
  id: string;
  label: string;
  name: string;
  host?: string;
  isCurrent: boolean;
  /** Postgres: Rollen-Attribute (LOGIN, SUPERUSER, …). */
  attributes?: Record<string, boolean>;
  /** Postgres-Rolle ohne LOGIN bzw. MariaDB-Rolle. */
  isRole?: boolean;
  /** Der angemeldete Benutzer erhält über diese Rolle (direkt oder indirekt) Rechte. */
  usedBySelf?: boolean;
}

export interface PrivDef {
  key: string;
  label: string;
  group: string;
  /** Weitreichendes Recht – wird in der Prüfung hervorgehoben. */
  dangerous?: boolean;
}

export type PrivState = Record<string, boolean | 'mixed'>;

export type Scope =
  | { level: 'global' }
  | { level: 'database'; database: string }
  | { level: 'schema'; database: string; schema: string };

export type UserChange =
  | { op: 'create'; name: string; host?: string; password: string; login?: boolean }
  | { op: 'drop'; id: string }
  | { op: 'password'; id: string; password: string }
  | { op: 'attributes'; id: string; set: Record<string, boolean> }
  | { op: 'privileges'; id: string; scope: Scope; grant: string[]; revoke: string[] };

export interface AdminStatement {
  description: string;
  /** Wird ausgeführt (kann Passwörter enthalten – nie anzeigen oder protokollieren). */
  sql: string;
  /** Anzeige- und Protokollversion, Passwörter maskiert. */
  preview: string;
  /** Datenbank, in der die Anweisung laufen muss (Postgres: Schema-/Tabellenrechte). */
  database: string | null;
  warning?: string;
  /** Ändert das Passwort des angemeldeten Benutzers → gespeichertes Passwort nachziehen. */
  newOwnPassword?: string;
}

export interface UserAdmin {
  readonly attributeDefs: PrivDef[];
  readonly supportsHosts: boolean;
  listUsers(): Promise<UserInfo[]>;
  describe(id: string): Promise<string[]>;
  /** MySQL: global + Datenbanken; Postgres: Datenbanken (Schemata über listSchemas). */
  scopes(): Promise<Scope[]>;
  listSchemas(database: string): Promise<string[]>;
  loadPrivileges(id: string, scope: Scope): Promise<{ defs: PrivDef[]; state: PrivState; note?: string; disabled?: string[] }>;
  /** Prüft alle Wünsche und baut die Anweisungen. Wirft bei allem, was unzulässig ist. */
  plan(changes: UserChange[]): Promise<AdminStatement[]>;
  /** Führt die Anweisungen aus. Liefert die Anzahl erfolgreich ausgeführter Anweisungen; wirft mit `done` im Fehler. */
  execute(statements: AdminStatement[]): Promise<{ atomic: boolean }>;
}

export class AdminExecError extends Error {
  constructor(message: string, readonly done: number, readonly atomic: boolean) {
    super(message);
  }
}

export const MASK = "'********'";

export function validateName(name: unknown, what: string): string {
  if (typeof name !== 'string' || name.trim() === '') throw new Error(t('{0} is missing.', what));
  if (name.length > 80) throw new Error(t('{0} is too long.', what));
  if (/[\u0000-\u001f]/.test(name)) throw new Error(t('{0} contains invalid characters.', what));
  return name;
}

export function validatePassword(pw: unknown): string {
  if (typeof pw !== 'string' || pw === '') throw new Error(t('Password is missing.'));
  if (/[\u0000]/.test(pw)) throw new Error(t('The password contains invalid characters.'));
  return pw;
}

/** Prüft, dass nur bekannte Rechte vorkommen und nichts gleichzeitig vergeben und entzogen wird. */
export function checkPrivLists(defs: PrivDef[], grant: unknown, revoke: unknown): { grant: string[]; revoke: string[] } {
  const keys = new Set(defs.map((d) => d.key));
  const g = Array.isArray(grant) ? grant : [];
  const r = Array.isArray(revoke) ? revoke : [];
  for (const k of [...g, ...r]) if (typeof k !== 'string' || !keys.has(k)) throw new Error(t('Unknown privilege: {0}', String(k)));
  for (const k of g) if (r.includes(k)) throw new Error(t('Privilege {0} is to be granted and revoked at the same time.', k));
  return { grant: [...new Set(g as string[])], revoke: [...new Set(r as string[])] };
}

/** Reihenfolge: anlegen → Passwort/Attribute → Rechte → löschen. */
export function sortChanges(changes: UserChange[]): UserChange[] {
  const order = { create: 0, password: 1, attributes: 2, privileges: 3, drop: 4 } as const;
  return [...changes].sort((a, b) => order[a.op] - order[b.op]);
}

/** Benutzer aus der (frisch geladenen) Liste holen – nur bekannte Benutzer dürfen geändert werden. */
export function requireUser(users: UserInfo[], id: unknown): UserInfo {
  const u = typeof id === 'string' ? users.find((x) => x.id === id) : undefined;
  if (!u) throw new Error(t('User or role {0} does not exist.', String(id)));
  return u;
}

/** Schutz vor dem Aussperren: der angemeldete Benutzer darf sich nicht selbst löschen oder Rechte entziehen. */
export const SELF_PROTECTION = {
  get drop() {
    return t('The user you are logged in as cannot be deleted.');
  },
  get revoke() {
    return t('Privileges cannot be revoked here from the user you are logged in as (risk of locking yourself out).');
  },
  get attributes() {
    return t('Attributes cannot be removed from the user you are logged in as (risk of locking yourself out).');
  },
};
export function assertNotSelf(u: UserInfo, forbidden: boolean, message: string) {
  if (u.isCurrent && forbidden) throw new Error(message);
}

/**
 * Bekommt der angemeldete Benutzer seine Rechte über diese Rolle, wird Entziehen/Löschen nicht blockiert
 * (das kann gewollt sein), aber deutlich gewarnt.
 */
export function selfViaRoleWarning(u: UserInfo, risky: boolean): string | undefined {
  return u.usedBySelf && risky
    ? t('The user you are logged in as gets privileges through the role {0}: this can lock you out.', u.name)
    : undefined;
}
const joinWarnings = (...w: (string | undefined)[]) => w.filter(Boolean).join(' ') || undefined;
export { joinWarnings };

/** Hinweis bei Passwortänderung des angemeldeten Benutzers. */
export const ownPasswordNote = () => t('This is the user you are logged in as: the stored password of this connection is updated after success.');

/** Baut je eine GRANT- und REVOKE-Anweisung (sofern nötig) für dasselbe Objekt. */
export function grantRevoke(opts: {
  grant: string[];
  revoke: string[];
  on: string;
  grantee: string;
  /** Text für die Beschreibung, z. B. „anna auf Datenbank shop“. */
  label: string;
  database: string | null;
  /** Optional: GRANT-Liste und Zusatz (z. B. MySQL WITH GRANT OPTION) anpassen. */
  shapeGrant?: (privs: string[]) => { privs: string[]; suffix: string };
  warnGrant?: (privs: string[]) => string | undefined;
  warnRevoke?: string;
}): AdminStatement[] {
  const out: AdminStatement[] = [];
  if (opts.grant.length) {
    const { privs, suffix } = opts.shapeGrant ? opts.shapeGrant(opts.grant) : { privs: opts.grant, suffix: '' };
    const sql = `GRANT ${privs.join(', ')} ON ${opts.on} TO ${opts.grantee}${suffix}`;
    out.push({ description: t('Grant privileges to {0}: {1}', opts.label, opts.grant.join(', ')), sql, preview: sql + ';', database: opts.database, warning: opts.warnGrant?.(opts.grant) });
  }
  if (opts.revoke.length) {
    const sql = `REVOKE ${opts.revoke.join(', ')} ON ${opts.on} FROM ${opts.grantee}`;
    out.push({ description: t('Revoke privileges from {0}: {1}', opts.label, opts.revoke.join(', ')), sql, preview: sql + ';', database: opts.database, warning: opts.warnRevoke });
  }
  return out;
}

/** Führt Verwaltungsanweisungen einzeln aus und hält beim ersten Fehler an. */
export async function runSequential(statements: AdminStatement[], exec: (s: AdminStatement) => Promise<void>, atomic = false) {
  for (let i = 0; i < statements.length; i++) {
    try {
      await exec(statements[i]);
    } catch (e: any) {
      throw new AdminExecError(t('Statement {0} ({1}) failed: {2}', i + 1, statements[i].description, e?.message ?? String(e)), atomic ? 0 : i, atomic);
    }
  }
}
