import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { ConnectionConfig, kindOf } from '../types';
import { t } from '../i18n';

/** Alle offenen Tabs – um beim Trennen einer Verbindung deren Tabs zu finden. */
const openPanels = new Set<BasePanel>();

/** Offene Tabs, die an der Verbindung hängen. */
export function panelsFor(connId: string): BasePanel[] {
  return [...openPanels].filter((p) => p.connId === connId);
}

/** Schließt alle Tabs der Verbindung (z. B. beim Trennen). */
export function closePanelsFor(connId: string) {
  for (const p of panelsFor(connId)) p.panel.dispose();
}

/** Gemeinsamer Unterbau für die Webview-Tabs (Tabellenraster, Benutzerverwaltung, Verbindungsdialog). */
export abstract class BasePanel {
  readonly panel: vscode.WebviewPanel;
  /** Verbindung, an der dieser Tab hängt (null = keine, z. B. Dialog für neue Verbindung). */
  readonly connId: string | null;
  /** Nachrichten werden nacheinander abgearbeitet – nie zwei Abfragen oder Ausführungen gleichzeitig. */
  private queue: Promise<void> = Promise.resolve();

  protected constructor(
    protected readonly ctx: vscode.ExtensionContext,
    opts: { viewType: string; title: string; icon: string; script: string; styles: string[]; connId?: string | null; retain?: boolean },
  ) {
    this.connId = opts.connId ?? null;
    this.panel = vscode.window.createWebviewPanel(opts.viewType, opts.title, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: opts.retain ?? true,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
    });
    openPanels.add(this);
    this.panel.onDidDispose(() => openPanels.delete(this));
    this.panel.iconPath = new vscode.ThemeIcon(opts.icon) as any;
    this.panel.webview.html = this.html(opts.script, opts.styles);
    this.panel.webview.onDidReceiveMessage((m) => {
      this.queue = this.queue.then(() => this.dispatch(m));
    });
  }

  /** Verarbeitet eine Nachricht des Webviews. Fehler landen automatisch als Meldung im Webview. */
  protected abstract handle(m: any): Promise<void>;

  protected post(msg: unknown) {
    void this.panel.webview.postMessage(msg);
  }

  protected info(message: string) {
    this.post({ type: 'info', message });
  }

  private async dispatch(m: any) {
    try {
      await this.handle(m);
    } catch (e: any) {
      this.post({ type: 'error', message: e?.message ?? String(e) });
    }
  }

  private html(script: string, styles: string[]): string {
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const uri = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f));
    // common.js stellt die gemeinsamen UI-Bausteine bereit und wird vor dem eigentlichen Skript geladen.
    const scripts = ['common.js', script].map((f) => `<script nonce="${nonce}" src="${uri(f)}"></script>`).join('\n');
    const links = ['codicon.css', 'common.css', ...styles].map((f) => `<link rel="stylesheet" href="${uri(f)}">`).join('');
    // German strings for the webview scripts (empty in English); `<` escaped so no value can end the element.
    const bundle = JSON.stringify(vscode.l10n.bundle ?? {}).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="${vscode.env.language}"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource}; font-src ${w.cspSource}; script-src 'nonce-${nonce}';">
${links}
</head><body>
<div id="app"><div class="status">${t('Loading…')}</div></div>
<script type="application/json" id="l10n">${bundle}</script>
${scripts}
</body></html>`;
  }
}

/** Ein Panel pro Schlüssel: vorhandenes nach vorn holen statt ein zweites öffnen. */
export class PanelRegistry<T extends BasePanel> {
  private panels = new Map<string, T>();

  open(key: string, create: () => T): T {
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal();
      return existing;
    }
    const p = create();
    this.panels.set(key, p);
    p.panel.onDidDispose(() => this.panels.delete(key));
    return p;
  }

  forEach(fn: (p: T) => void) {
    for (const p of this.panels.values()) fn(p);
  }
}

/** Darf in diesem Tab geschrieben werden? Nein bei entfernter Verbindung oder wenn die Tabelle nicht sicher bearbeitbar ist (View, kein Schlüssel …); mit Grund für die Anzeige. Kein Schreibschutz-Modus pro Verbindung. */
export function panelWritability(cfg: ConnectionConfig | undefined, ...extraReasons: (string | null | undefined)[]) {
  const reasons: string[] = [];
  if (!cfg) reasons.push(t('The connection has been removed.'));
  for (const r of extraReasons) if (r) reasons.push(r);
  return {
    canWrite: reasons.length === 0,
    reason: reasons.join(' '),
    connName: cfg?.name ?? '',
    kind: cfg ? kindOf(cfg) : 'mysql',
  };
}

/** Letzte Bestätigung vor einer Änderung (modaler Dialog). */
export async function confirmChange(opts: { question: string; detail: string; button?: string }): Promise<boolean> {
  const button = opts.button ?? t('Execute');
  const ok = await vscode.window.showWarningMessage(opts.question, { modal: true, detail: opts.detail }, button);
  return ok === button;
}

/** Hält genau eine geprüfte, noch nicht ausgeführte Vorschau. Die Ausführung ist nur mit ihrer ID möglich. */
export class PendingPlan<T> {
  private current: { id: string; value: T } | null = null;

  set(value: T): string {
    const id = randomBytes(8).toString('hex');
    this.current = { id, value };
    return id;
  }

  clear() {
    this.current = null;
  }

  /** Liefert die Vorschau, wenn die ID noch passt – sonst Fehler. */
  get(id: unknown): T {
    if (!this.current || this.current.id !== id) throw new Error(t('This preview is no longer valid. Please review again.'));
    return this.current.value;
  }
}
