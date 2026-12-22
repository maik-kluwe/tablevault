import * as vscode from 'vscode';
import { Driver } from './drivers/driver';
import { createDriver } from './drivers';
import { ConnectionConfig } from './types';
import { t } from './i18n';

const KEY = 'tablevault.connections';

/**
 * Gespeicherte Verbindungen und ihr Verbindungsstatus.
 * Verbunden wird nur auf ausdrücklichen Wunsch (Verbinden); nach einem Neustart von VS Code ist alles getrennt.
 * Auch im Status „verbunden“ werden ungenutzte Netzwerkverbindungen nach 60 s geschlossen und bei Bedarf neu aufgebaut.
 */
export class ConnectionStore {
  private pools = new Map<string, Driver>();
  private readonly changed = new vscode.EventEmitter<string | undefined>();
  /** Feuert mit der ID der geänderten Verbindung (oder undefined bei allgemeinen Änderungen). */
  readonly onDidChange = this.changed.event;

  constructor(private ctx: vscode.ExtensionContext) {}

  list(): ConnectionConfig[] {
    // Ältere Versionen speicherten zusätzlich readOnly/production – diese Felder werden nicht mehr verwendet.
    return this.ctx.globalState.get<any[]>(KEY, []).map(({ readOnly, production, ...cfg }) => cfg as ConnectionConfig);
  }

  get(id: string): ConnectionConfig | undefined {
    return this.list().find((c) => c.id === id);
  }

  isConnected(id: string): boolean {
    return this.pools.has(id);
  }

  /** Stellt die Verbindung her und prüft sie sofort (Fehler werden geworfen, Status bleibt dann „getrennt“). */
  async connect(id: string): Promise<string> {
    const cfg = this.get(id);
    if (!cfg) throw new Error(t('Connection not found.'));
    await this.closePool(id);
    const driver = createDriver(cfg, await this.getPassword(id));
    try {
      const version = await driver.version();
      this.pools.set(id, driver);
      this.changed.fire(id);
      return version;
    } catch (e) {
      await driver.end();
      throw e;
    }
  }

  async disconnect(id: string): Promise<void> {
    await this.closePool(id);
    this.changed.fire(id);
  }

  /** Speichert die Verbindung. Eine bestehende, verbundene Verbindung wird dabei getrennt (Ziel kann sich geändert haben). */
  async save(cfg: ConnectionConfig, password?: string): Promise<void> {
    const all = this.list().filter((c) => c.id !== cfg.id);
    all.push(cfg);
    all.sort((a, b) => a.name.localeCompare(b.name));
    await this.ctx.globalState.update(KEY, all);
    if (password !== undefined) {
      await this.ctx.secrets.store(this.secretKey(cfg.id), password);
    }
    await this.closePool(cfg.id);
    this.changed.fire(cfg.id);
  }

  async remove(id: string): Promise<void> {
    await this.ctx.globalState.update(KEY, this.list().filter((c) => c.id !== id));
    await this.ctx.secrets.delete(this.secretKey(id));
    await this.closePool(id);
    this.changed.fire(id);
  }

  async getPassword(id: string): Promise<string> {
    return (await this.ctx.secrets.get(this.secretKey(id))) ?? '';
  }

  async getDriver(id: string): Promise<Driver> {
    const existing = this.pools.get(id);
    if (existing) return existing;
    if (!this.get(id)) throw new Error(t('Connection not found.'));
    throw new Error(t('The connection is disconnected. Please connect first.'));
  }

  async closePool(id: string): Promise<void> {
    const p = this.pools.get(id);
    this.pools.delete(id);
    if (p) await p.end().catch(() => undefined);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.pools.keys()].map((id) => this.closePool(id)));
  }

  private secretKey(id: string) {
    return `tablevault.password.${id}`;
  }
}
