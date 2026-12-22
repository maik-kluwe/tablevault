import * as vscode from 'vscode';
import { ConnectionStore } from './connections';
import { ConnectionConfig, kindOf, TableRef } from './types';
import { t } from './i18n';

export type Node =
  | { kind: 'connection'; cfg: ConnectionConfig }
  | { kind: 'database'; connId: string; db: string; pg: boolean }
  | { kind: 'schema'; connId: string; db: string; schema: string }
  | { kind: 'table'; connId: string; ref: TableRef; isView: boolean; engine: string | null }
  | { kind: 'message'; text: string; error?: boolean; command?: vscode.Command };

export class ConnectionTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  /** Stabile Objekte je Verbindung – nötig, damit der Baum einen Knoten gezielt aufklappen kann (reveal). */
  private connNodes = new Map<string, { kind: 'connection'; cfg: ConnectionConfig }>();

  constructor(private store: ConnectionStore) {
    store.onDidChange(() => this.refresh());
  }

  refresh(node?: Node) {
    this.changed.fire(node);
  }

  /** Knoten der Verbindung (für reveal) – erst nach dem ersten Laden des Baums vorhanden. */
  connectionNode(id: string): Node | undefined {
    return this.connNodes.get(id);
  }

  getParent(): Node | undefined {
    return undefined; // nur Verbindungen werden gezielt aufgeklappt, und die liegen ganz oben
  }

  getTreeItem(n: Node): vscode.TreeItem {
    switch (n.kind) {
      case 'connection': {
        const connected = this.store.isConnected(n.cfg.id);
        const item = new vscode.TreeItem(n.cfg.name, vscode.TreeItemCollapsibleState.Collapsed);
        const type = kindOf(n.cfg) === 'postgres' ? 'PostgreSQL' : 'MySQL/MariaDB';
        item.id = `conn:${n.cfg.id}`;
        item.description = connected ? `${type} · ${t('connected')}` : type;
        item.tooltip = `${type}\n${n.cfg.user}@${n.cfg.host}:${n.cfg.port}\n${connected ? t('Connected') : t('Disconnected')}`;
        item.iconPath = new vscode.ThemeIcon(connected ? 'vm-running' : 'vm-outline', connected ? new vscode.ThemeColor('charts.green') : undefined);
        item.contextValue = connected ? 'connection.connected' : 'connection.disconnected';
        return item;
      }
      case 'database': {
        const item = new vscode.TreeItem(n.db, vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = new vscode.ThemeIcon('database');
        item.contextValue = 'database';
        return item;
      }
      case 'schema': {
        const item = new vscode.TreeItem(n.schema, vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = new vscode.ThemeIcon('symbol-namespace');
        item.contextValue = 'schema';
        return item;
      }
      case 'table': {
        const item = new vscode.TreeItem(n.ref.table, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon(n.isView ? 'eye' : 'table');
        item.description = n.isView ? t('View') : n.engine && n.engine.toLowerCase() !== 'innodb' ? n.engine : undefined;
        item.contextValue = 'table';
        item.command = { command: 'tablevault.openTable', title: t('Open'), arguments: [n] };
        return item;
      }
      case 'message': {
        const item = new vscode.TreeItem(n.text, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon(n.error ? 'error' : n.command ? 'plug' : 'info');
        item.tooltip = n.text;
        item.command = n.command;
        return item;
      }
    }
  }

  async getChildren(n?: Node): Promise<Node[]> {
    if (!n) {
      const list = this.store.list();
      const next = new Map<string, { kind: 'connection'; cfg: ConnectionConfig }>();
      for (const cfg of list) {
        const node = this.connNodes.get(cfg.id) ?? { kind: 'connection' as const, cfg };
        node.cfg = cfg;
        next.set(cfg.id, node);
      }
      this.connNodes = next;
      return [...next.values()];
    }
    try {
      if (n.kind === 'connection') {
        if (!this.store.isConnected(n.cfg.id)) {
          return [{ kind: 'message', text: t('Disconnected: click here to connect'), command: { command: 'tablevault.connect', title: t('Connect'), arguments: [n] } }];
        }
        const d = await this.store.getDriver(n.cfg.id);
        const dbs = await d.listDatabases();
        return dbs.map((db) => ({ kind: 'database', connId: n.cfg.id, db, pg: d.kind === 'postgres' }));
      }
      if (n.kind === 'database') {
        const d = await this.store.getDriver(n.connId);
        if (n.pg) {
          const schemas = await d.listSchemas(n.db);
          if (schemas.length === 0) return [{ kind: 'message', text: t('No schemas') }];
          return schemas.map((schema) => ({ kind: 'schema', connId: n.connId, db: n.db, schema }));
        }
        return this.tables(n.connId, n.db, n.db);
      }
      if (n.kind === 'schema') return this.tables(n.connId, n.db, n.schema);
    } catch (e: any) {
      return [{ kind: 'message', text: t('Error: {0}', e?.message ?? String(e)), error: true }];
    }
    return [];
  }

  private async tables(connId: string, database: string, schema: string): Promise<Node[]> {
    const d = await this.store.getDriver(connId);
    const tables = await d.listTables(database, schema);
    if (tables.length === 0) return [{ kind: 'message', text: t('No tables') }];
    return tables.map((t) => ({ kind: 'table', connId, ref: { database, schema, table: t.name }, isView: t.isView, engine: t.engine }));
  }
}
