import * as vscode from 'vscode';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { ExecutedStatement } from './executor';
import { ConnectionConfig } from './types';
import { t } from './i18n';
import { expiredLogFiles, logFileName, sortedLogFiles } from './logFiles';

const settings = () => vscode.workspace.getConfiguration('tablevault.changeLog');

/**
 * Protokolliert jede ausgeführte Änderung mit passendem Rückgängig-SQL.
 * Eine Datei pro Monat; ältere Dateien werden nach der eingestellten Frist gelöscht.
 * Hinweis: Die Datei enthält geänderte Werte im Klartext (Passwörter sind maskiert).
 */
export class ChangeLog {
  readonly output = vscode.window.createOutputChannel('TableVault');
  private readonly dir: string;

  constructor(ctx: vscode.ExtensionContext) {
    this.dir = ctx.globalStorageUri.fsPath;
  }

  private get enabled() {
    return settings().get<boolean>('enabled', true);
  }

  async write(cfg: ConnectionConfig, target: string, done: ExecutedStatement[]) {
    const lines = [
      `-- ${new Date().toISOString()} | ${cfg.name} (${cfg.user}@${cfg.host}:${cfg.port}) | ${target} | ${t('Statements: {0}', done.length)} | COMMIT`,
      ...done.flatMap((d) => [d.preview, `--   ${t('Undo')}: ${d.revert ?? t('(cannot be determined)')}`]),
      '',
    ];
    await this.append(lines.join('\n'));
  }

  async writeFailure(cfg: ConnectionConfig, target: string, message: string) {
    await this.append(`-- ${new Date().toISOString()} | ${cfg.name} | ${target} | ROLLBACK: ${message.replace(/\n/g, ' ')}\n`);
  }

  private async append(text: string) {
    this.output.appendLine(text);
    if (!this.enabled) return;
    try {
      await fs.mkdir(this.dir, { recursive: true });
      await fs.appendFile(path.join(this.dir, logFileName(new Date())), text + '\n', 'utf8');
      await this.cleanup();
    } catch (e: any) {
      this.output.appendLine(`!! ${t('The log file could not be written: {0}', e?.message ?? String(e))}`);
    }
  }

  /** Löscht Protokolldateien, die älter als die eingestellte Frist sind. */
  async cleanup() {
    const months = settings().get<number>('retentionMonths', 12);
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    for (const n of expiredLogFiles(names, new Date(), months)) {
      await fs.unlink(path.join(this.dir, n)).catch(() => undefined);
    }
  }

  async open() {
    if (!this.enabled) {
      vscode.window.showInformationMessage(t('The change log is turned off (setting tablevault.changeLog.enabled). Changes only appear in the "TableVault" output channel.'));
      this.output.show();
      return;
    }
    const files = sortedLogFiles(await fs.readdir(this.dir).catch(() => [] as string[]));
    let file = files[0];
    if (files.length > 1) {
      const pick = await vscode.window.showQuickPick(files, { placeHolder: t('Which month?') });
      if (!pick) return;
      file = pick;
    }
    if (!file) {
      vscode.window.showInformationMessage(t('No changes have been logged yet.'));
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(this.dir, file)));
    await vscode.window.showTextDocument(doc, { preview: false });
  }
}
