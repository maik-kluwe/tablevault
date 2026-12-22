import * as vscode from 'vscode';
import { ConnectionStore } from './connections';
import { ChangeLog } from './changeLog';
import { createUserAdmin } from './users';
import { AdminExecError, AdminStatement, UserAdmin, UserChange } from './users/types';
import { BasePanel, confirmChange, panelWritability, PanelRegistry, PendingPlan } from './ui/panel';
import { reviewStatements, usersInit } from './ui/model';
import { kindOf } from './types';
import { t } from './i18n';

/** Benutzerverwaltung einer Verbindung. Änderungen werden gesammelt, geprüft und erst nach Bestätigung ausgeführt. */
export class UserPanel extends BasePanel {
  private static registry = new PanelRegistry<UserPanel>();

  static open(ctx: vscode.ExtensionContext, store: ConnectionStore, log: ChangeLog, connId: string) {
    UserPanel.registry.open(connId, () => new UserPanel(ctx, store, log, connId));
  }

  static connectionUpdated(connId: string | undefined) {
    UserPanel.registry.forEach((p) => {
      if (!connId || p.conn === connId) {
        p.plan.clear();
        p.sendInit().catch((e) => p.post({ type: 'error', message: e?.message ?? String(e) }));
      }
    });
  }

  private plan = new PendingPlan<AdminStatement[]>();

  private constructor(ctx: vscode.ExtensionContext, private store: ConnectionStore, private log: ChangeLog, private readonly conn: string) {
    super(ctx, {
      viewType: 'tablevault.users',
      title: t('Users: {0}', store.get(conn)?.name ?? ''),
      icon: 'person',
      script: 'users.js',
      styles: ['users.css'],
      connId: conn,
    });
  }

  private async admin(): Promise<UserAdmin> {
    return createUserAdmin(await this.store.getDriver(this.conn));
  }

  private mode() {
    return panelWritability(this.store.get(this.conn));
  }

  protected async handle(m: any) {
    const admin = await this.admin();
    switch (m?.type) {
      case 'ready':
        return this.sendInit();
      case 'describe':
        return this.post({ type: 'describe', id: m.id, lines: await admin.describe(m.id) });
      case 'schemas':
        return this.post({ type: 'schemas', database: m.database, schemas: await admin.listSchemas(m.database) });
      case 'privileges':
        return this.post({ type: 'privileges', id: m.id, scopeKey: m.scopeKey, ...(await admin.loadPrivileges(m.id, m.scope)) });
      case 'review': {
        const mode = this.mode();
        if (!mode.canWrite) throw new Error(mode.reason);
        const statements = await admin.plan(m.changes as UserChange[]);
        return this.post({ type: 'review', planId: this.plan.set(statements), statements: reviewStatements(statements) });
      }
      case 'cancelReview':
        return this.plan.clear();
      case 'apply':
        return this.apply(admin, m.planId);
    }
  }

  private async sendInit() {
    this.post(await usersInit(await this.admin(), this.mode()));
  }

  private async apply(admin: UserAdmin, planId: string) {
    const statements = this.plan.get(planId);
    const mode = this.mode();
    if (!mode.canWrite) throw new Error(mode.reason);
    const cfg = this.store.get(this.conn)!;
    const n = statements.length;

    const ok = await confirmChange({
      question: t('Execute {0} user/privilege change(s) on {1}?', n, cfg.name),
      detail:
        kindOf(cfg) === 'postgres'
          ? t('If all statements run in the same database, they are executed together in one transaction.')
          : t('MySQL/MariaDB executes user and privilege changes without a transaction. Execution stops at the first error; statements already executed remain in effect.'),
    });
    if (!ok) return this.info(t('Not executed.'));
    this.plan.get(planId);
    this.plan.clear();

    const target = t('User management {0}', cfg.name);
    const logged = (list: AdminStatement[]) => list.map((s) => ({ preview: s.preview, revert: null }));
    try {
      const res = await admin.execute(statements);
      await this.log.write(cfg, target, logged(statements));
      const own = statements.find((s) => s.newOwnPassword !== undefined);
      // Eigenes Passwort geändert: gespeichertes Passwort nachziehen, sonst schlägt die nächste Anmeldung fehl.
      if (own) {
        await this.store.save(cfg, own.newOwnPassword); // trennt die Verbindung …
        await this.store.connect(this.conn); // … und verbindet mit dem neuen Passwort wieder
      }
      this.post({ type: 'applied', message: res.atomic ? t('Executed in one transaction. Statements: {0}.', n) : t('Executed. Statements: {0}.', n) });
      await this.sendInit();
    } catch (e: any) {
      if (!(e instanceof AdminExecError)) throw e;
      const done = statements.slice(0, e.done);
      if (done.length) await this.log.write(cfg, target, logged(done));
      await this.log.writeFailure(cfg, target, e.message);
      const detail = e.atomic
        ? t('Everything was rolled back, nothing was changed.')
        : done.length
          ? t('Already executed (stays in effect): {0}.', done.map((s) => s.description).join('; '))
          : t('Nothing was changed.');
      await this.sendInit().catch(() => undefined);
      throw new Error(`${e.message} – ${detail}`);
    }
  }
}
