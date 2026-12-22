import * as vscode from 'vscode';
import { ConnectionStore } from './connections';
import { buildPlan } from './writePlan';
import { executePlan, SafetyAbort } from './executor';
import { ChangeLog } from './changeLog';
import { BasePanel, confirmChange, panelWritability, PanelRegistry, PendingPlan } from './ui/panel';
import { columnsForWebview, reviewStatements, toDisplay } from './ui/model';
import { t } from './i18n';
import { ChangeSet, ColumnFilter, PageRequest, PlannedStatement, Row, TableMeta, TableRef } from './types';

const setting = <T>(key: string, fallback: T) => vscode.workspace.getConfiguration('tablevault').get<T>(key, fallback);
const pageSize = () => setting('pageSize', 200);
const queryTimeoutMs = () => Math.max(0, setting('queryTimeoutSeconds', 30)) * 1000;

export class TablePanel extends BasePanel {
  private static registry = new PanelRegistry<TablePanel>();

  static open(ctx: vscode.ExtensionContext, store: ConnectionStore, log: ChangeLog, connId: string, ref: TableRef) {
    const key = [connId, ref.database, ref.schema, ref.table].join('\u0000');
    TablePanel.registry.open(key, () => new TablePanel(ctx, store, log, connId, ref));
  }

  /** Wird aufgerufen, wenn sich eine Verbindung geändert hat (gespeichert, verbunden, getrennt, entfernt): Vorschau verwerfen, Zustand neu melden. */
  static connectionUpdated(connId: string | undefined) {
    TablePanel.registry.forEach((p) => {
      if (!connId || p.conn === connId) {
        p.plan.clear();
        p.post({ type: 'mode', mode: p.mode() });
      }
    });
  }

  private meta: TableMeta | null = null;
  private rows: Row[] = [];
  private pageToken = 0;
  private lastRequest: PageRequest = { offset: 0, limit: 200 };
  private plan = new PendingPlan<{ pageToken: number; statements: PlannedStatement[] }>();

  private constructor(
    ctx: vscode.ExtensionContext,
    private store: ConnectionStore,
    private log: ChangeLog,
    private readonly conn: string,
    private ref: TableRef,
  ) {
    super(ctx, {
      viewType: 'tablevault.table',
      title: `${ref.table} – ${store.get(conn)?.name ?? ''}`,
      icon: 'table',
      script: 'grid.js',
      styles: ['grid.css'],
      connId: conn,
    });
  }

  /** Ohne Tabellenstruktur kann weder geladen noch geändert werden – das muss sichtbar sein, nicht still scheitern. */
  private requireMeta(): TableMeta {
    if (!this.meta) throw new Error(t('The table structure could not be loaded. Please close the tab and open the table again.'));
    return this.meta;
  }

  private mode() {
    return panelWritability(this.store.get(this.conn), this.meta?.readOnlyReason);
  }

  private get label() {
    const r = this.ref;
    return r.schema === r.database ? `${r.database}.${r.table}` : `${r.database}.${r.schema}.${r.table}`;
  }

  protected async handle(m: any) {
    switch (m?.type) {
      case 'ready':
        return this.init();
      case 'load':
        return this.load(m.request);
      case 'review':
        return this.review(m.pageToken, m.changes);
      case 'apply':
        return this.apply(m.planId);
      case 'cancelReview':
        return this.plan.clear();
      case 'copy':
        // Zwischenablage über VS Code: funktioniert unabhängig von den Rechten des Webviews.
        if (typeof m.text === 'string') await vscode.env.clipboard.writeText(m.text);
        return;
      case 'pasteRequest':
        // Der Text wird nur als neuer Zellwert vorgemerkt; geschrieben wird erst nach Prüfen und Bestätigen.
        return this.post({ type: 'paste', text: await vscode.env.clipboard.readText() });
    }
  }

  private async init() {
    const driver = await this.store.getDriver(this.conn);
    this.meta = await driver.loadTableMeta(this.ref);
    this.lastRequest = { offset: 0, limit: pageSize() };
    this.post({ type: 'init', title: this.label, columns: columnsForWebview(this.meta), mode: this.mode() });
    await this.load(this.lastRequest);
  }

  private async load(req: any) {
    const meta = this.requireMeta();
    const driver = await this.store.getDriver(this.conn);
    const filters: ColumnFilter[] = Array.isArray(req?.filters)
      ? req.filters.filter((f: any) => f && typeof f.column === 'string' && typeof f.text === 'string').map((f: any) => ({ column: f.column, text: f.text }))
      : [];
    const request: PageRequest = {
      offset: Math.max(0, Number(req?.offset) || 0),
      limit: pageSize(),
      sort: req?.sort ?? null,
      filters,
      timeoutMs: queryTimeoutMs(),
    };
    const { rows, hasMore } = await driver.fetchPage(meta, request);
    this.rows = rows;
    this.lastRequest = request;
    this.pageToken++;
    this.plan.clear();
    this.post({
      type: 'page',
      pageToken: this.pageToken,
      offset: request.offset,
      limit: request.limit,
      hasMore,
      rows: rows.map((r) => r.map(toDisplay)),
      sort: request.sort,
      filters: request.filters,
    });
  }

  private async review(pageToken: number, changes: ChangeSet) {
    const meta = this.requireMeta();
    const mode = this.mode();
    if (!mode.canWrite) throw new Error(mode.reason);
    if (pageToken !== this.pageToken) throw new Error(t('The data shown is out of date. Please reload.'));
    const driver = await this.store.getDriver(this.conn);
    const statements = buildPlan(driver.dialect, meta, this.rows, changes);
    const planId = this.plan.set({ pageToken, statements });
    this.post({ type: 'review', planId, statements: reviewStatements(statements) });
  }

  private async apply(planId: string) {
    const { pageToken, statements } = this.plan.get(planId);
    const meta = this.requireMeta();
    if (pageToken !== this.pageToken) throw new Error(t('The data shown is out of date. Please reload.'));
    const mode = this.mode();
    if (!mode.canWrite) throw new Error(mode.reason);
    const cfg = this.store.get(this.conn)!;

    const counts = { update: 0, insert: 0, delete: 0 };
    for (const s of statements) counts[s.kind]++;
    const summary = [
      counts.update && t('{0} updated', counts.update),
      counts.insert && t('{0} inserted', counts.insert),
      counts.delete && t('{0} deleted', counts.delete),
    ]
      .filter(Boolean)
      .join(', ');
    const target = this.label;

    const ok = await confirmChange({
      question: t('Execute changes to {0}? ({1})', target, summary),
      detail: t('Connection: {0}', cfg.name) + '\n' + t('Everything runs in one transaction and is rolled back completely on any problem.'),
    });
    if (!ok) return this.info(t('Not executed.'));
    // Bestätigungsdialog kann lange offen gewesen sein: Vorschau noch aktuell?
    this.plan.get(planId);

    const driver = await this.store.getDriver(this.conn);
    try {
      const done = await executePlan(driver, meta, statements);
      this.plan.clear();
      await this.log.write(cfg, target, done);
      this.post({ type: 'applied', message: t('Saved: {0}.', summary) });
      await this.load(this.lastRequest);
    } catch (e: any) {
      const prefix = e instanceof SafetyAbort ? t('Safety abort: nothing was saved') : t('Error: everything was rolled back, nothing was saved');
      await this.log.writeFailure(cfg, target, e?.message ?? String(e));
      throw new Error(`${prefix}: ${e?.message ?? e}`);
    }
  }
}
