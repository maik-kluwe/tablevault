/* Eingaben des Verbindungsdialogs prüfen (ohne VS-Code-Abhängigkeit, damit testbar). */
import { ConnectionConfig, DbKind } from './types';
import { t } from './i18n';

export const DEFAULT_PORT: Record<DbKind, number> = { mysql: 3306, postgres: 5432 };

export interface ConnectionForm {
  kind: unknown;
  name: unknown;
  host: unknown;
  port: unknown;
  user: unknown;
  database: unknown;
}

const text = (v: unknown, label: string, required: boolean, max = 255): string => {
  if (v !== undefined && v !== null && typeof v !== 'string') throw new Error(t('{0}: invalid input.', label));
  const s = String(v ?? '').trim();
  if (required && !s) throw new Error(t('{0} is missing.', label));
  if (s.length > max) throw new Error(t('{0} is too long.', label));
  if (/[\u0000-\u001f]/.test(s)) throw new Error(t('{0} contains invalid characters.', label));
  return s;
};

/** Prüft die Formularwerte und baut daraus die Verbindung. Wirft mit einer lesbaren Meldung. */
export function connectionFromForm(id: string, f: ConnectionForm): ConnectionConfig {
  if (f.kind !== 'mysql' && f.kind !== 'postgres') throw new Error(t('Please choose the server type.'));
  const host = text(f.host, t('Host'), true);
  const portText = text(f.port, t('Port'), false) || String(DEFAULT_PORT[f.kind]);
  if (!/^\d+$/.test(portText) || +portText < 1 || +portText > 65535) throw new Error(t('The port must be a number between 1 and 65535.'));
  const user = text(f.user, t('User'), true);
  const database = text(f.database, t('Database'), false) || undefined;
  const name = text(f.name, t('Name'), false, 120) || `${user}@${host}`;
  return { id, name, kind: f.kind, host, port: Number(portText), user, database };
}

/** Vorschlag für den Namen einer duplizierten Verbindung: „X (copy)“, „X (copy 2)“, … */
export function copyName(name: string, existing: string[]): string {
  const base = t('{0} (copy)', name);
  if (!existing.includes(base)) return base;
  for (let i = 2; ; i++) if (!existing.includes(t('{0} (copy {1})', name, i))) return t('{0} (copy {1})', name, i);
}
