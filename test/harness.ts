/* Gemeinsamer Rahmen für die UI-Tests: lädt ein Webview-Skript wie in VS Code (common.js + Skript + Styles)
   in Chromium und verbindet es mit einem Test-Host. */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
const { chromium } = require(process.env.PW_PATH ?? 'playwright');
import { DARK } from './theme';

export async function openWebview(
  script: string,
  styles: string[],
  onMessage: (m: any, send: (msg: any) => Promise<void>) => Promise<void>,
  opts: { theme?: string; width?: number; height?: number } = {},
) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: opts.width ?? 1300, height: opts.height ?? 800 } });
  const errors: string[] = [];
  page.on('pageerror', (e: any) => errors.push(String(e)));
  const send = (m: any) => page.evaluate((msg: any) => window.postMessage(msg, '*'), JSON.parse(JSON.stringify(m)));
  await page.exposeFunction('hostPost', async (m: any) => {
    try {
      await onMessage(m, send);
    } catch (e: any) {
      await send({ type: 'error', message: e.message });
    }
  });
  const media = (f: string) => readFileSync(path.join(__dirname, '../media', f), 'utf8');
  // Ersatz für die Theme-Variablen von VS Code
  const theme = `body{${opts.theme ?? DARK}}`;
  // Codicons: Schrift als data-URL einbetten (setContent hat keinen Basis-Pfad für relative URLs)
  const font = readFileSync(path.join(__dirname, '../media/codicon.ttf')).toString('base64');
  const codicons = media('codicon.css').replace(/url\("\.\/codicon\.ttf[^"]*"\)/, `url("data:font/ttf;base64,${font}")`);
  const css = [codicons, ...['common.css', ...styles].map(media)].join('\n');
  await page.setContent(`<html><head><style>${theme}${css}</style></head><body><div id="app"></div>
    <script>window.acquireVsCodeApi = () => ({ postMessage: (m) => window.hostPost(m) });</script>
    <script>${media('common.js')}</script><script>${media(script)}</script></body></html>`);
  return { page, send, errors, close: () => browser.close() };
}

export const shot = (name: string) => path.join(__dirname, '../out-test', name);
