/*
 * English is the source language; German comes from l10n/bundle.l10n.de.json (keyed by the English text).
 * No `vscode` import here: the core modules are tested without VS Code, where t() returns the English text.
 */
export type Translate = (message: string, ...args: (string | number)[]) => string;

const english: Translate = (message, ...args) => message.replace(/\{(\d+)\}/g, (m, i) => (+i < args.length ? String(args[+i]) : m));
let translate = english;

/** Wired to vscode.l10n.t on activation. */
export function setTranslator(fn?: Translate) {
  translate = fn ?? english;
}

export const t: Translate = (message, ...args) => translate(message, ...args);
