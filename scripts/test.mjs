// Baut und startet alle Tests. Plattformunabhängig (Windows/PowerShell, macOS, Linux).
//   npm test                -> alles
//   npm test -- core        -> nur Integrationstests (Sicherheitslogik, Benutzerverwaltung)
//   npm test -- ui          -> nur UI-Tests (Webviews in Chromium)
//   npm test -- shots       -> Screenshots nach out-test/ (Optik prüfen)
// Standard-Ziel: die Docker-Testserver aus test/docker-compose.yml (Ports 3307/5433).
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';

const which = process.argv[2] ?? 'all';
const env = {
  MYSQL_HOST: '127.0.0.1', MYSQL_PORT: '3307', MYSQL_USER: 'test', MYSQL_PASSWORD: 'test',
  PG_HOST: '127.0.0.1', PG_PORT: '5433', PG_USER: 'test', PG_PASSWORD: 'test',
  ...process.env,
  TABLEVAULT_TEST_DESTRUCTIVE: '1', // Tests verändern den Server – nur lokale Wegwerf-Server (prüft test/guard.ts)
};

const bundles = {
  core: ['core.test'],
  ui: ['ui-harness', 'users-ui', 'connection-ui'],
  shots: ['screenshot-grid', 'screenshot-admin'],
};
const runs = {
  core: [['core.test']],
  ui: [['ui-harness'], ['users-ui', 'postgres'], ['users-ui', 'mysql'], ['connection-ui']],
  shots: [['screenshot-grid', 'nachher'], ['screenshot-admin', 'nachher']],
};
const groups = which === 'all' ? ['core', 'ui'] : [which];

for (const g of groups) {
  for (const name of bundles[g]) {
    await build({ entryPoints: [`test/${name}.ts`], bundle: true, platform: 'node', outfile: `out-test/${name}.js`, external: ['playwright'], logLevel: 'warning' });
  }
}
let failed = 0;
if (which !== 'shots' && spawnSync(process.execPath, ['test/l10n.test.mjs'], { stdio: 'inherit' }).status !== 0) failed++;
for (const g of groups) {
  for (const [name, ...args] of runs[g]) {
    console.log(`\n▶ ${name} ${args.join(' ')}`);
    const r = spawnSync(process.execPath, [`out-test/${name}.js`, ...args], { stdio: 'inherit', env });
    if (r.status !== 0) failed++;
  }
}
// Rauchtest der gebauten Erweiterung (nachgebildete VS-Code-API)
if (groups.includes('core')) {
  console.log('\n▶ Rauchtest Erweiterung');
  const b = spawnSync('npm', ['run', 'build'], { stdio: 'inherit', shell: true });
  const r = spawnSync(process.execPath, ['test/activate.smoke.js'], { stdio: 'inherit', env });
  if (b.status !== 0 || r.status !== 0) failed++;
}
console.log(failed ? `\n✖ ${failed} Testlauf/-läufe fehlgeschlagen` : '\n✔ Alle Testläufe bestanden');
process.exit(failed ? 1 : 0);
