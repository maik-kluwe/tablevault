import * as vscode from 'vscode';
import { ConnectionStore } from './connections';
import { ConnectionTree, Node } from './tree';
import { TablePanel } from './tablePanel';
import { ChangeLog } from './changeLog';
import { UserPanel } from './userPanel';
import { ConnectionDialog } from './connectionDialog';
import { closePanelsFor, panelsFor } from './ui/panel';
import { setTranslator, t } from './i18n';

let store: ConnectionStore | undefined;

export function activate(ctx: vscode.ExtensionContext) {
  setTranslator((message, ...args) => vscode.l10n.t(message, ...args));
  store = new ConnectionStore(ctx);
  const s = store;
  const log = new ChangeLog(ctx);
  const tree = new ConnectionTree(s);
  const view = vscode.window.createTreeView('tablevault.connections', { treeDataProvider: tree, showCollapseAll: true });

  const connNode = (n?: Node) => (n?.kind === 'connection' ? n : undefined);

  /** Verbinden und die Verbindung im Baum aufklappen. */
  const connect = async (id: string) => {
    const cfg = s.get(id);
    if (!cfg) return;
    try {
      await vscode.window.withProgress({ location: { viewId: 'tablevault.connections' }, title: t('Connecting to {0}…', cfg.name) }, () => s.connect(id));
    } catch (e: any) {
      vscode.window.showErrorMessage(t('Connection to "{0}" failed: {1}', cfg.name, e?.message ?? String(e)), t('Edit Connection')).then((c) => {
        if (c) ConnectionDialog.open(ctx, s, 'edit', id, afterSave);
      });
      return;
    }
    reveal(id);
  };
  const reveal = (id: string) => {
    const node = tree.connectionNode(id);
    if (node) view.reveal(node, { expand: true, select: true }).then(undefined, () => undefined);
  };
  const afterSave = (id: string, connected: boolean) => {
    if (connected) setTimeout(() => reveal(id), 100); // dem Baum Zeit für das Neuladen geben
  };

  /** Trennen; geöffnete Tabs der Verbindung werden nach Rückfrage geschlossen. */
  const disconnect = async (id: string, removing = false): Promise<boolean> => {
    const cfg = s.get(id);
    const open = panelsFor(id).length;
    if (open > 0) {
      const name = cfg?.name ?? '';
      const proceed = t('Continue');
      const ok = await vscode.window.showWarningMessage(
        removing ? t('Remove connection "{0}"?', name) : t('Disconnect "{0}"?', name),
        { modal: true, detail: t('Open tabs of this connection: {0}. They will be closed, and unsaved changes in them are lost.', open) },
        proceed,
      );
      if (ok !== proceed) return false;
    }
    closePanelsFor(id);
    await s.disconnect(id);
    return true;
  };

  ctx.subscriptions.push(
    log.output,
    view,
    s.onDidChange((id) => {
      TablePanel.connectionUpdated(id);
      UserPanel.connectionUpdated(id);
    }),

    vscode.commands.registerCommand('tablevault.addConnection', () => ConnectionDialog.open(ctx, s, 'new', null, afterSave)),
    vscode.commands.registerCommand('tablevault.editConnection', (n?: Node) => {
      const c = connNode(n);
      if (c) ConnectionDialog.open(ctx, s, 'edit', c.cfg.id, afterSave);
    }),
    vscode.commands.registerCommand('tablevault.duplicateConnection', (n?: Node) => {
      const c = connNode(n);
      if (c) ConnectionDialog.open(ctx, s, 'duplicate', c.cfg.id, afterSave);
    }),
    vscode.commands.registerCommand('tablevault.connect', (n?: Node) => {
      const c = connNode(n);
      if (c) return connect(c.cfg.id);
    }),
    vscode.commands.registerCommand('tablevault.disconnect', (n?: Node) => {
      const c = connNode(n);
      if (c) return disconnect(c.cfg.id);
    }),
    vscode.commands.registerCommand('tablevault.removeConnection', async (n?: Node) => {
      const c = connNode(n);
      if (!c) return;
      const remove = t('Remove');
      const ok = await vscode.window.showWarningMessage(t('Remove connection "{0}"?', c.cfg.name), { modal: true }, remove);
      if (ok !== remove) return;
      if (s.isConnected(c.cfg.id) && !(await disconnect(c.cfg.id, true))) return;
      await s.remove(c.cfg.id);
    }),
    vscode.commands.registerCommand('tablevault.refresh', (n?: Node) => tree.refresh(n)),
    vscode.commands.registerCommand('tablevault.openTable', (n?: Node) => {
      if (n?.kind === 'table') TablePanel.open(ctx, s, log, n.connId, n.ref);
    }),
    vscode.commands.registerCommand('tablevault.manageUsers', (n?: Node) => {
      const c = connNode(n);
      if (c) UserPanel.open(ctx, s, log, c.cfg.id);
    }),
    vscode.commands.registerCommand('tablevault.showLog', () => log.open()),
  );
}

export async function deactivate() {
  await store?.dispose();
}
