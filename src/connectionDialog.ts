import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { ConnectionStore } from './connections';
import { createDriver } from './drivers';
import { connectionFromForm, copyName, DEFAULT_PORT } from './connectionForm';
import { BasePanel, closePanelsFor, PanelRegistry, panelsFor } from './ui/panel';
import { ConnectionConfig, kindOf } from './types';
import { t } from './i18n';

type Mode = 'new' | 'edit' | 'duplicate';

/** Dialog zum Anlegen, Bearbeiten und Duplizieren einer Verbindung. */
export class ConnectionDialog extends BasePanel {
  private static registry = new PanelRegistry<ConnectionDialog>();

  /**
   * @param sourceId bei „edit“ die zu bearbeitende, bei „duplicate“ die zu kopierende Verbindung
   * @param onSaved wird nach dem Speichern aufgerufen (z. B. um die Verbindung im Baum aufzuklappen)
   */
  static open(ctx: vscode.ExtensionContext, store: ConnectionStore, mode: Mode, sourceId: string | null, onSaved: (id: string, connected: boolean) => void) {
    const key = mode === 'new' ? 'new' : `${mode}:${sourceId}`;
    ConnectionDialog.registry.open(key, () => new ConnectionDialog(ctx, store, mode, sourceId, onSaved));
  }

  private constructor(
    ctx: vscode.ExtensionContext,
    private store: ConnectionStore,
    private mode: Mode,
    private sourceId: string | null,
    private onSaved: (id: string, connected: boolean) => void,
  ) {
    const src = sourceId ? store.get(sourceId) : undefined;
    super(ctx, {
      viewType: 'tablevault.connection',
      title: mode === 'new' ? t('New Connection') : mode === 'edit' ? t('Connection: {0}', src?.name ?? '') : t('Copy of {0}', src?.name ?? ''),
      icon: 'plug',
      script: 'connection.js',
      styles: ['connection.css'],
      retain: true,
    });
  }

  private get source(): ConnectionConfig | undefined {
    return this.sourceId ? this.store.get(this.sourceId) : undefined;
  }

  protected async handle(m: any) {
    switch (m?.type) {
      case 'ready':
        return this.sendInit();
      case 'test':
        return this.test(m);
      case 'save':
        return this.save(m);
      case 'cancel':
        return this.panel.dispose();
    }
  }

  private sendInit() {
    const src = this.source;
    if (this.mode !== 'new' && !src) throw new Error(t('The connection no longer exists.'));
    const values = src
      ? {
          kind: kindOf(src),
          name: this.mode === 'duplicate' ? copyName(src.name, this.store.list().map((c) => c.name)) : src.name,
          host: src.host,
          port: String(src.port),
          user: src.user,
          database: src.database ?? '',
        }
      : { kind: 'mysql', name: '', host: 'localhost', port: '', user: '', database: '' };
    this.post({ type: 'init', mode: this.mode, values, defaultPorts: DEFAULT_PORT, connected: !!src && this.mode === 'edit' && this.store.isConnected(src.id) });
  }

  /**
   * Passwort aus dem Formular: leer heißt bei „Bearbeiten“ unverändert, bei „Duplizieren“ vom Original übernehmen.
   * `clearPassword` erzwingt ein leeres Passwort.
   */
  private async resolvePassword(m: any): Promise<{ forConnect: string; toStore: string | undefined }> {
    const typed = typeof m.password === 'string' ? m.password : '';
    if (m.clearPassword === true) return { forConnect: '', toStore: '' };
    if (typed !== '' || this.mode === 'new') return { forConnect: typed, toStore: typed };
    const stored = this.sourceId ? await this.store.getPassword(this.sourceId) : '';
    return { forConnect: stored, toStore: this.mode === 'duplicate' ? stored : undefined };
  }

  private async test(m: any) {
    const cfg = connectionFromForm('test', m.form ?? {});
    const { forConnect } = await this.resolvePassword(m);
    const driver = createDriver(cfg, forConnect);
    try {
      this.post({ type: 'testResult', ok: true, message: t('Connection successful: {0}', await driver.version()) });
    } catch (e: any) {
      this.post({ type: 'testResult', ok: false, message: t('Connection failed: {0}', e?.message ?? String(e)) });
    } finally {
      await driver.end();
    }
  }

  private async save(m: any) {
    const id = this.mode === 'edit' ? this.sourceId! : randomUUID();
    const cfg = connectionFromForm(id, m.form ?? {});
    const { toStore } = await this.resolvePassword(m);

    // Beim Bearbeiten einer verbundenen Verbindung wird getrennt – offene Tabs würden sonst ins Leere greifen.
    if (this.mode === 'edit' && this.store.isConnected(id)) {
      const open = panelsFor(id).length;
      if (open > 0) {
        const saveButton = t('Save');
        const ok = await vscode.window.showWarningMessage(
          t('Save connection "{0}"?', cfg.name),
          { modal: true, detail: t('The connection will be disconnected. Open tabs: {0}. They will be closed, and unsaved changes in them are lost.', open) },
          saveButton,
        );
        if (ok !== saveButton) return this.post({ type: 'info', message: t('Not saved.') });
      }
      closePanelsFor(id);
    }
    await this.store.save(cfg, toStore);
    // Ab jetzt existiert die Verbindung: weitere Klicks in diesem Dialog bearbeiten sie.
    this.mode = 'edit';
    this.sourceId = id;
    this.panel.title = t('Connection: {0}', cfg.name);

    if (m.connect === true) {
      try {
        await this.store.connect(id);
      } catch (e: any) {
        this.post({ type: 'saved', mode: this.mode });
        throw new Error(t('Saved, but the connection failed: {0}', e?.message ?? String(e)));
      }
    }
    this.onSaved(id, m.connect === true);
    this.panel.dispose();
  }
}
