// Every English string passed to t() needs a German translation, and every %key% in package.json an entry in both files.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const files = ['src', 'media'].flatMap((dir) =>
  readdirSync(dir, { recursive: true }).filter((f) => /\.(ts|js)$/.test(f)).map((f) => `${dir}/${f}`),
);
const used = new Set();
for (const file of files) {
  for (const [, , literal] of readFileSync(file, 'utf8').matchAll(/\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g)) {
    used.add(literal.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c)));
  }
}
const de = json('l10n/bundle.l10n.de.json');
const placeholders = (s) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort().join();
assert.deepEqual([...used].filter((k) => !(k in de)), [], 'missing in bundle.l10n.de.json');
assert.deepEqual(Object.keys(de).filter((k) => !used.has(k)), [], 'unused in bundle.l10n.de.json');
assert.deepEqual(Object.keys(de).filter((k) => placeholders(k) !== placeholders(de[k])), [], 'placeholders differ');

const en = json('package.nls.json');
const keys = [...readFileSync('package.json', 'utf8').matchAll(/"%([\w.]+)%"|\(command:[\w.]+\)/g)].map((m) => m[1]).filter(Boolean);
for (const nls of [en, json('package.nls.de.json')]) assert.deepEqual(Object.keys(nls).sort(), [...new Set(keys)].sort());
console.log(`Translations complete (${used.size} strings, ${Object.keys(en).length} manifest keys)`);
