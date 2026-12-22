// @ts-check
/* Gemeinsame UI-Bausteine der Webviews (Tabellenraster, Benutzerverwaltung). Wird vor dem jeweiligen Skript geladen. */
(function () {
  // German strings handed over by the extension (vscode.l10n.bundle); English is the key and the fallback.
  const l10n = JSON.parse(document.getElementById('l10n')?.textContent || 'null') || {};
  /** @param {string} message @param {...(string|number)} args @returns {string} */
  const t = (message, ...args) => (l10n[message] ?? message).replace(/\{(\d+)\}/g, (m, i) => (+i < args.length ? String(args[+i]) : m));

  /** DOM-Element bauen. Text wird immer als Text eingefügt (nie als HTML). @returns {HTMLElement} */
  function el(tag, attrs, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      // Inline-Style nur über CSSOM: das Attribut `style=` blockiert die CSP (style-src ohne unsafe-inline).
      else if (k === 'style') e.style.cssText = String(v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return e;
  }

  /** VS-Code-Icon (Codicon), z. B. icon('refresh'). */
  function icon(name, cls = '') {
    return el('i', { class: `codicon codicon-${name} ${cls}`.trim(), 'aria-hidden': 'true' });
  }

  /**
   * Knopf für Werkzeugleisten: Icon, optional Text. Ohne Text ist der Titel der Tooltip und die Beschriftung für Screenreader.
   * @param {{icon?: string, label?: string, title?: string, onclick?: any, disabled?: boolean, cls?: string, badge?: string|number}} o
   */
  function tbtn(o) {
    return el('button', {
      class: ['tbtn', o.label ? 'with-label' : 'icon-only', o.cls || ''].join(' '),
      title: o.title || o.label, 'aria-label': o.title || o.label, onclick: o.onclick, disabled: !!o.disabled,
    }, o.icon ? icon(o.icon) : null, o.label ? el('span', {}, o.label) : null, o.badge ? el('span', { class: 'count' }, String(o.badge)) : null);
  }

  /** Kopfzeile mit Titel, Verbindung und – falls die Tabelle nicht sicher bearbeitbar ist – Hinweis NUR LESEN. */
  function header(title, mode, iconName) {
    const badge = mode.canWrite ? null : el('span', { class: 'badge ro', title: mode.reason }, icon('lock'), ' ' + t('READ ONLY'));
    return el('div', { class: 'header' },
      iconName ? icon(iconName, 'hicon') : null,
      el('span', { class: 'title' }, title), el('span', { class: 'conn' }, mode.connName), badge,
      !mode.canWrite && mode.reason ? el('span', { class: 'reason' }, mode.reason) : null);
  }

  function statusLine(status, loading) {
    return el('div', { class: 'status ' + (loading ? '' : status.kind) }, loading ? t('Loading…') : status.text);
  }

  /**
   * Prüfdialog: zeigt jede Anweisung, die ausgeführt würde. „Ausführen…“ löst erst die Bestätigung in VS Code aus.
   * @param {{intro: (string|Node)[], statements: any[], onBack: () => void, onApply: () => void}} o
   */
  function reviewDialog(o) {
    return el('div', { class: 'overlay' }, el('div', { class: 'dialog' },
      el('h2', {}, t('Review changes')),
      el('p', {}, ...o.intro),
      el('ol', { class: 'stmts' }, o.statements.map((s) =>
        el('li', { class: 'stmt ' + (s.kind || '') + (s.warning ? ' warned' : '') },
          el('div', { class: 'desc' }, s.description),
          s.warning ? el('div', { class: 'warn' }, '⚠ ' + s.warning) : null,
          el('pre', {}, s.preview)))),
      el('div', { class: 'actions' },
        el('button', { onclick: o.onBack }, t('Back to editing')),
        el('button', { class: 'primary', onclick: o.onApply }, t('Execute…')))));
  }

  /** Inhalt ersetzen und die Scrollposition des angegebenen Bereichs erhalten. */
  function replaceApp(app, parts, scrollSelector) {
    const old = scrollSelector ? document.querySelector(scrollSelector) : null;
    const pos = old ? { top: old.scrollTop, left: old.scrollLeft } : null;
    app.replaceChildren(...parts.filter((p) => !!p));
    const now = scrollSelector ? document.querySelector(scrollSelector) : null;
    if (pos && now) { now.scrollTop = pos.top; now.scrollLeft = pos.left; }
  }

  // acquireVsCodeApi darf nur einmal aufgerufen werden.
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  // @ts-ignore
  window.TV = { t, el, icon, tbtn, header, statusLine, reviewDialog, replaceApp, vscode };
})();
