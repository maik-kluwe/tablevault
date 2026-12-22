/* Die Integrationstests verändern den Server (SET GLOBAL, Datenbanken und Benutzer anlegen/löschen).
   Sie laufen deshalb nur mit ausdrücklicher Freigabe und nur gegen lokale Server. */
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);

/** Verbindungsdaten der Testserver aus den Umgebungsvariablen (Standard: lokale Server auf den Standardports). */
export function testServer(kind: 'mysql' | 'postgres') {
  const e = process.env;
  return kind === 'mysql'
    ? { host: e.MYSQL_HOST ?? '127.0.0.1', port: Number(e.MYSQL_PORT ?? 3306), user: e.MYSQL_USER ?? 'test', password: e.MYSQL_PASSWORD ?? 'test' }
    : { host: e.PG_HOST ?? '127.0.0.1', port: Number(e.PG_PORT ?? 5432), user: e.PG_USER ?? 'test', password: e.PG_PASSWORD ?? 'test' };
}

export function assertSafeTestTarget(hosts: string[]) {
  if (process.env.TABLEVAULT_TEST_DESTRUCTIVE !== '1') {
    console.error('Abbruch: Die Tests verändern den Datenbankserver. Nur auf einem Wegwerf-Testserver ausführen und dazu TABLEVAULT_TEST_DESTRUCTIVE=1 setzen.');
    process.exit(2);
  }
  const remote = hosts.filter((h) => !LOCAL.has(h));
  if (remote.length) {
    console.error(`Abbruch: Tests laufen nur gegen lokale Server, nicht gegen ${remote.join(', ')}.`);
    process.exit(2);
  }
}
