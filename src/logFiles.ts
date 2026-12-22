/* Benennung und Aufbewahrung der Protokolldateien (ohne VS-Code-Abhängigkeit, damit testbar). */

const PATTERN = /^changes-(\d{4})-(\d{2})\.sql$/;

/** Eine Datei pro Monat: changes-JJJJ-MM.sql */
export function logFileName(d: Date): string {
  return `changes-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.sql`;
}

/**
 * Protokolldateien, die älter als `months` Monate sind (der laufende Monat zählt als 0).
 * `months` = 0 bedeutet: nichts löschen. Fremde Dateien werden nie angefasst.
 */
export function expiredLogFiles(names: string[], now: Date, months: number): string[] {
  if (!(months > 0)) return [];
  const current = now.getFullYear() * 12 + now.getMonth();
  return names.filter((n) => {
    const m = PATTERN.exec(n);
    if (!m) return false;
    const idx = Number(m[1]) * 12 + (Number(m[2]) - 1);
    return current - idx >= months;
  });
}

/** Protokolldateien, neueste zuerst. */
export function sortedLogFiles(names: string[]): string[] {
  return names.filter((n) => PATTERN.test(n)).sort().reverse();
}
