// @ts-check
(function () {
  // @ts-ignore – gemeinsame Bausteine aus common.js
  const { t, el, icon, tbtn, header, reviewDialog, replaceApp, vscode } = window.TV;
  const app = document.getElementById('app');

  /** @type {any[]} */ let cols = [];
  let mode = { canWrite: false, reason: '', connName: '' };
  let title = '';
  /** @type {any[][]} */ let rows = [];
  let pageToken = 0, offset = 0, hasMore = false, loading = true;
  /** @type {{column:string,dir:'ASC'|'DESC'}|null} */ let sort = null;
  /** Angewendete Filter (vom Server bestätigt) und der Entwurf in der Filterleiste. */
  /** @type {{column:string,text:string}[]} */ let filters = [];
  /** @type {{column:string,text:string}[]} */ let draft = [];
  let pageSize = 0;

  /** Ausstehende Änderungen: nur lokal, bis sie geprüft und bestätigt wurden. */
  /** @type {Map<number, Record<string, string|null>>} */ let updates = new Map();
  /** @type {Set<number>} */ let deletes = new Set();
  /** @type {{values: Record<string, string|null>}[]} */ let inserts = [];

  /** @type {{type:'row'|'new', idx:number, col:number}|null} */ let selected = null;
  /** @type {{type:'row'|'new', idx:number, col:number}|null} */ let editing = null;
  /** @type {{planId:string, statements:any[]}|null} */ let review = null;
  let status = { text: '', kind: '' };
  /** @type {{ta: HTMLTextAreaElement, finish: () => void}|null} */ let activeEditor = null;
  let pendingRender = false;

  // ---------- Hilfsfunktionen ----------
  const pendingCount = () => [...updates.values()].reduce((n, u) => n + Object.keys(u).length, 0) + deletes.size + inserts.length;
  const setStatus = (text, kind = '') => { status = { text, kind }; render(); };
  const short = (s) => { const line = s.replace(/\r?\n/g, ' ⏎ '); return line.length > 200 ? line.slice(0, 200) + '…' : line; };

  function guardPending() {
    if (pendingCount() > 0) {
      setStatus(t('There are unsaved changes. Please review and execute them, or discard them first.'), 'error');
      return false;
    }
    return true;
  }
  function requestPage(newOffset, newSort = sort, newFilters = filters) {
    if (!guardPending()) return;
    loading = true;
    selected = null;
    render();
    vscode.postMessage({ type: 'load', request: { offset: newOffset, sort: newSort, filters: newFilters } });
  }

  /** Aktueller (ggf. geänderter) Wert einer Zelle. */
  function cellValue(type, idx, c) {
    const name = cols[c].name;
    if (type === 'new') return name in inserts[idx].values ? inserts[idx].values[name] : undefined;
    const u = updates.get(idx);
    if (u && name in u) return u[name];
    return rows[idx][c];
  }
  function isChanged(type, idx, c) {
    if (type === 'new') return cols[c].name in inserts[idx].values;
    const u = updates.get(idx);
    return !!u && cols[c].name in u;
  }
  function canEditCell(type, idx, c) {
    if (!mode.canWrite || !cols[c].editable) return false;
    if (type === 'row' && deletes.has(idx)) return false;
    return true;
  }

  function setCell(type, idx, c, value) {
    const name = cols[c].name;
    if (type === 'new') {
      inserts[idx].values[name] = value;
      return;
    }
    const original = rows[idx][c];
    const u = updates.get(idx) || {};
    if (value === original) delete u[name];
    else u[name] = value;
    if (Object.keys(u).length) updates.set(idx, u); else updates.delete(idx);
  }
  function resetCell(type, idx, c) {
    const name = cols[c].name;
    if (type === 'new') { delete inserts[idx].values[name]; return; }
    const u = updates.get(idx);
    if (u) { delete u[name]; if (!Object.keys(u).length) updates.delete(idx); }
  }

  // ---------- Aktionen ----------
  /** Warum die Zelle nicht bearbeitet werden darf (null = darf). */
  function whyNotEditable(type, idx, c) {
    if (canEditCell(type, idx, c)) return null;
    const col = cols[c];
    return !mode.canWrite ? t('Read-only: {0}', mode.reason)
      : col.binary ? t('Binary columns cannot be edited in the grid.')
      : col.generated ? t('Generated columns cannot be edited.')
      : t('This row is marked for deletion.');
  }
  function startEdit() {
    if (!selected) return;
    const why = whyNotEditable(selected.type, selected.idx, selected.col);
    if (why) { setStatus(why, 'error'); return; }
    editing = { ...selected };
    render();
  }
  /** Text der gewählten Zelle (geänderter Wert, falls vorhanden). NULL und noch leere Felder ergeben ''. */
  function selectedText() {
    if (!selected) return '';
    const v = cellValue(selected.type, selected.idx, selected.col);
    return v === null || v === undefined ? '' : typeof v === 'object' ? v.bin : v;
  }
  function copySelected() {
    if (!selected) return;
    vscode.postMessage({ type: 'copy', text: selectedText() });
    setStatus(t('Cell copied.'));
  }
  function requestPaste() {
    if (!selected) return;
    const why = whyNotEditable(selected.type, selected.idx, selected.col);
    if (why) { setStatus(why, 'error'); return; }
    vscode.postMessage({ type: 'pasteRequest' });
  }
  /** Eingefügten Text als neuen Zellwert vormerken (wie eine Eingabe; geschrieben wird erst nach Prüfen und Bestätigen). */
  function applyPaste(text) {
    if (!selected || editing || review || typeof text !== 'string') return;
    const { type, idx, col } = selected;
    const why = whyNotEditable(type, idx, col);
    if (why) { status = { text: why, kind: 'error' }; return; }
    const current = cellValue(type, idx, col);
    if (text === '' && (current === null || current === undefined)) { status = { text: t('The clipboard is empty.'), kind: '' }; return; }
    setCell(type, idx, col, text);
    status = { text: t('Pasted.'), kind: '' };
  }

  // ---------- Kontextmenü ----------
  /** @type {HTMLElement|null} */ let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function openMenu(x, y) {
    closeMenu();
    const canPaste = !!selected && !whyNotEditable(selected.type, selected.idx, selected.col);
    const item = (iconName, label, key, enabled, run) => el('button', {
      class: 'item', role: 'menuitem', disabled: !enabled,
      onclick: () => { closeMenu(); run(); },
    }, icon(iconName), el('span', { class: 'lbl' }, label), el('span', { class: 'key' }, key));
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    menu = el('div', { class: 'ctxmenu', role: 'menu' },
      item('copy', t('Copy'), mac ? '⌘C' : t('Ctrl+C'), true, copySelected),
      item('clippy', t('Paste'), mac ? '⌘V' : t('Ctrl+V'), canPaste, requestPaste));
    document.body.append(menu);
    // im sichtbaren Bereich halten
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(0, Math.min(x, window.innerWidth - r.width - 2)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, window.innerHeight - r.height - 2)) + 'px';
  }
  function commitEdit(value, doRender = true) {
    if (!editing) return;
    const { type, idx, col } = editing;
    const current = cellValue(type, idx, col);
    // Leere Eingabe in einer NULL-Zelle ändert nichts (NULL bleibt NULL).
    if (!(value === '' && (current === null || current === undefined))) setCell(type, idx, col, value);
    editing = null;
    activeEditor = null;
    if (doRender) render();
  }
  function setNull() {
    if (!selected || !canEditCell(selected.type, selected.idx, selected.col)) return;
    if (!cols[selected.col].nullable) { setStatus(t('Column {0} must not be NULL.', cols[selected.col].name), 'error'); return; }
    setCell(selected.type, selected.idx, selected.col, null);
    render();
  }
  function resetSelected() {
    if (!selected) return;
    resetCell(selected.type, selected.idx, selected.col);
    render();
  }
  function toggleDelete() {
    if (!selected || !mode.canWrite) return;
    if (selected.type === 'new') {
      inserts.splice(selected.idx, 1);
      selected = null;
    } else if (deletes.has(selected.idx)) {
      deletes.delete(selected.idx);
    } else {
      updates.delete(selected.idx);
      deletes.add(selected.idx);
    }
    render();
  }
  function addRow() {
    if (!mode.canWrite) return;
    inserts.push({ values: {} });
    const firstEditable = Math.max(0, cols.findIndex((c) => c.editable && !c.autoIncrement));
    selected = { type: 'new', idx: inserts.length - 1, col: firstEditable };
    render();
  }
  function discardAll() {
    updates = new Map(); deletes = new Set(); inserts = []; review = null; editing = null;
    setStatus(t('All changes discarded.'));
  }
  function sendReview() {
    if (editing) return;
    if (pendingCount() === 0) { setStatus(t('There are no changes.')); return; }
    vscode.postMessage({
      type: 'review',
      pageToken,
      changes: {
        updates: [...updates.entries()].map(([row, values]) => ({ row, values })),
        inserts,
        deletes: [...deletes],
      },
    });
  }

  // ---------- Darstellung ----------
  /** Spaltenbreiten in px (per Maus änderbar, sonst aus Inhalt geschätzt). */
  /** @type {Map<string, number>} */ const widths = new Map();
  const ROWNUM_WIDTH = 52;
  let lastResize = 0;

  /** Vom Nutzer per Maus gesetzte Breiten bleiben; alle anderen werden geschätzt, sobald Daten da sind. */
  /** @type {Set<string>} */ const manualWidths = new Set();
  let autoSized = false;

  /** Breite aus Spaltenname, Typ und den ersten Werten schätzen. */
  function estimateWidth(c, i) {
    let chars = Math.max(c.name.length + (c.key ? 3 : 0) + (sort && sort.column === c.name ? 3 : 0) + 1, Math.ceil(c.type.length * 0.85));
    for (const r of rows.slice(0, 60)) {
      const v = r[i];
      const len = v === null ? 4 : typeof v === 'object' ? v.bin.length : v.length;
      chars = Math.max(chars, Math.min(len, 40));
    }
    return Math.round(Math.min(380, Math.max(60, chars * 7.8 + 20)));
  }
  function ensureWidths() {
    // Erst mit der ersten Seite mit Daten schätzen; danach bleiben die Breiten beim Blättern stabil.
    const recompute = !autoSized && rows.length > 0;
    cols.forEach((c, i) => {
      if (manualWidths.has(c.name)) return;
      if (recompute || !widths.has(c.name)) widths.set(c.name, estimateWidth(c, i));
    });
    if (recompute) autoSized = true;
  }

  function renderCellContent(type, idx, c) {
    const v = cellValue(type, idx, c);
    const col = cols[c];
    if (type === 'new' && v === undefined) {
      if (col.autoIncrement) return el('span', { class: 'hint' }, t('automatic'));
      if (col.generated) return el('span', { class: 'hint' }, t('computed'));
      if (!col.hasDefault) return el('span', { class: 'hint required' }, t('required'));
      return el('span', { class: 'hint' }, col.defaultValue !== null ? t('Default: {0}', col.defaultValue) : t('Default'));
    }
    if (v === null) return el('span', { class: 'null' }, 'NULL');
    if (typeof v === 'object') return el('span', { class: 'bin' }, v.bin);
    if (v === '') return el('span', { class: 'hint' }, t('empty'));
    return short(v);
  }

  function renderEditor(type, idx, c) {
    const v = cellValue(type, idx, c);
    const ta = /** @type {HTMLTextAreaElement} */ (el('textarea', { class: 'editor', rows: String(Math.min(6, Math.max(1, String(v ?? '').split('\n').length))) }));
    ta.value = typeof v === 'string' ? v : '';
    let done = false;
    activeEditor = { ta, finish: () => { if (!done) { done = true; commitEdit(ta.value, false); } } };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done = true; commitEdit(ta.value); }
      else if (e.key === 'Escape') { e.preventDefault(); done = true; editing = null; activeEditor = null; render(); }
      // Kopieren, Ausschneiden, Einfügen müssen bis zum Fenster durchlaufen: VS Code leitet sie in Webviews selbst weiter
      // (nötig auf macOS). Alle anderen Tasten bleiben im Editor – sonst gehen beim Tippen Zeichen verloren.
      const clipboardKey = (e.ctrlKey || e.metaKey) && !e.altKey && ['c', 'x', 'v'].includes(e.key.toLowerCase());
      if (!clipboardKey) e.stopPropagation();
    });
    ta.addEventListener('blur', () => { if (!done) { done = true; commitEdit(ta.value); } });
    return ta;
  }

  function renderRow(type, idx) {
    const isDel = type === 'row' && deletes.has(idx);
    const isUpd = type === 'row' && updates.has(idx);
    const isSelRow = selected && selected.type === type && selected.idx === idx;
    const state = type === 'new' ? 'new' : isDel ? 'deleted' : isUpd ? 'modified' : '';
    const tr = el('tr', { class: [state, isSelRow ? 'selrow' : ''].join(' ') });
    tr.append(el('td', { class: 'rownum', title: { new: t('New row'), deleted: t('Will be deleted'), modified: t('Changed') }[state] || null },
      type === 'new' ? icon('add') : String(offset + idx + 1)));
    cols.forEach((col, c) => {
      const sel = isSelRow && selected.col === c;
      const isEdit = editing && editing.type === type && editing.idx === idx && editing.col === c;
      const v = cellValue(type, idx, c);
      const td = el('td', {
        class: ['cell', col.numeric ? 'num' : '', sel ? 'selected' : '', isChanged(type, idx, c) ? 'changed' : '', col.editable ? '' : 'readonly', isEdit ? 'editing' : ''].join(' '),
        title: typeof v === 'string' && (v.length > 40 || v.includes('\n')) ? v.slice(0, 2000) : null,
        'data-t': type, 'data-i': idx, 'data-c': c,
      });
      td.append(isEdit ? renderEditor(type, idx, c) : renderCellContent(type, idx, c));
      tr.append(td);
    });
    return tr;
  }

  function renderToolbar() {
    const pending = pendingCount();
    const w = mode.canWrite;
    const selDeleted = selected && selected.type === 'row' && deletes.has(selected.idx);
    const sep = () => el('span', { class: 'sep' });
    return el('div', { class: 'toolbar' },
      tbtn({ icon: 'refresh', title: t('Reload'), onclick: () => requestPage(offset) }),
      sep(),
      tbtn({ icon: 'chevron-left', title: t('Previous page'), disabled: offset === 0, onclick: () => requestPage(Math.max(0, offset - pageSize)) }),
      el('span', { class: 'pageinfo' }, rows.length ? `${offset + 1}–${offset + rows.length}` : '0'),
      tbtn({ icon: 'chevron-right', title: t('Next page'), disabled: !hasMore, onclick: () => requestPage(offset + pageSize) }),
      sep(),
      tbtn({ icon: 'filter', label: t('Filter'), cls: filters.length ? 'active' : '', badge: filters.length || null, title: t('Add filter row'), onclick: () => addFilter() }),
      w ? sep() : null,
      w ? tbtn({ icon: 'add', label: t('Row'), title: t('New row'), onclick: addRow }) : null,
      w ? tbtn({ icon: selDeleted ? 'discard' : 'trash', title: selDeleted ? t('Undo delete') : t('Delete row'), disabled: !selected, onclick: toggleDelete }) : null,
      w ? tbtn({ icon: 'circle-slash', title: t('Set cell to NULL'), disabled: !selected, onclick: setNull }) : null,
      w ? tbtn({ icon: 'discard', title: t('Reset cell'), disabled: !selected || !isChanged(selected.type, selected.idx, selected.col), onclick: resetSelected }) : null,
      el('span', { class: 'spacer' }),
      pending ? tbtn({ label: t('Discard'), title: t('Discard all changes'), onclick: discardAll }) : null,
      w ? tbtn({ icon: 'check', label: t('Review changes'), badge: pending || null, cls: 'primary', disabled: pending === 0, onclick: sendReview }) : null,
    );
  }

  // ---------- Filter ----------
  const FILTER_HELP = [
    t('Plain text = the column contains the text (case-insensitive).'),
    t('=value equals · !=value differs · >value, <value, >=value, <=value compare'),
    t('NULL = is NULL · !NULL = is not NULL'),
    t('Several filters are combined with AND.'),
  ].join('\n');
  const sameFilters = (a, b) => JSON.stringify(a.filter((f) => f.text.trim())) === JSON.stringify(b.filter((f) => f.text.trim()));
  function addFilter(column) {
    draft.push({ column: column || (selected && cols[selected.col] ? cols[selected.col].name : (cols[0] && cols[0].name)) || '', text: '' });
    render();
    const inputs = document.querySelectorAll('.filters input.ftext');
    const last = /** @type {HTMLInputElement|undefined} */ (inputs[inputs.length - 1]);
    if (last) last.focus();
  }
  function applyFilters() {
    requestPage(0, sort, draft.filter((f) => f.text.trim() !== '').map((f) => ({ column: f.column, text: f.text })));
  }
  function renderFilters() {
    if (draft.length === 0) return null;
    const dirty = !sameFilters(draft, filters);
    return el('div', { class: 'filters' },
      el('div', { class: 'frows' }, draft.map((f, i) => {
        const sel = /** @type {HTMLSelectElement} */ (el('select', { class: 'fcol', onchange: (e) => { draft[i].column = e.target.value; } },
          cols.map((c) => el('option', { value: c.name, selected: f.column === c.name }, c.name))));
        const inp = /** @type {HTMLInputElement} */ (el('input', { class: 'ftext', type: 'text', placeholder: t('contains…  (or =, >, <, NULL)'), title: FILTER_HELP }));
        inp.value = f.text;
        inp.addEventListener('input', () => { draft[i].text = inp.value; });
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
          e.stopPropagation();
        });
        return el('div', { class: 'frow' }, icon('filter', 'ficon'), sel, inp,
          tbtn({ icon: 'close', title: t('Remove filter'), onclick: () => { draft.splice(i, 1); if (draft.length === 0 && filters.length) applyFilters(); else render(); } }));
      })),
      el('div', { class: 'factions' },
        tbtn({ icon: 'add', label: t('Filter'), title: t('Another filter row'), onclick: () => addFilter() }),
        tbtn({ label: t('Apply'), cls: dirty ? 'primary' : '', onclick: applyFilters }),
        tbtn({ label: t('Remove all'), onclick: () => { draft = []; if (filters.length) requestPage(0, sort, []); else render(); } }),
        el('span', { class: 'fhelp', title: FILTER_HELP }, icon('info'), ' ' + (dirty ? t('Not applied yet: press Enter to apply') : t('Plain text = contains · =, >, <, NULL possible'))),
      ),
    );
  }

  function renderReview() {
    if (!review) return null;
    const counts = { update: 0, insert: 0, delete: 0 };
    review.statements.forEach((s) => counts[s.kind]++);
    return reviewDialog({
      intro: [t('{0} change(s), {1} new row(s), {2} deletion(s) in {3}.', counts.update, counts.insert, counts.delete, title) + ' ',
        t('All statements run in one transaction. If a statement does not match exactly one row, or the server reports a warning, everything is rolled back.')],
      statements: review.statements,
      onBack: () => { vscode.postMessage({ type: 'cancelReview' }); review = null; render(); },
      onApply: () => vscode.postMessage({ type: 'apply', planId: review && review.planId }),
    });
  }

  /** Statusleiste unten: Meldung links, Kennzahlen rechts. */
  function renderStatusbar() {
    const pending = pendingCount();
    const selCol = selected ? cols[selected.col] : null;
    const msg = loading
      ? el('span', { class: 'msg' }, icon('loading', 'codicon-modifier-spin'), ' ' + t('Loading…'))
      : status.text
        ? el('span', { class: 'msg ' + status.kind }, icon(status.kind === 'error' ? 'error' : status.kind === 'success' ? 'pass' : 'info'), ' ', status.text)
        : el('span', { class: 'msg' });
    const item = (...c) => el('span', { class: 'item' }, ...c);
    const rowCount = () => {
      const count = rows.length === 1 ? t('1 row') : t('{0} rows', rows.length);
      return hasMore || offset ? t('{0} (from {1})', count, offset + 1) : count;
    };
    return el('div', { class: 'statusbar' },
      msg,
      el('span', { class: 'spacer' }),
      selCol ? item(selCol.key ? icon('key') : null, ` ${selCol.name}: ${selCol.type}${selCol.nullable ? '' : ' NOT NULL'}`) : null,
      sort ? item(icon(sort.dir === 'ASC' ? 'arrow-up' : 'arrow-down'), ` ${sort.column}`) : null,
      filters.length ? item(icon('filter'), ` ${filters.length}`) : null,
      item(rowCount()),
      pending ? el('span', { class: 'item pending' }, icon('edit'), ' ' + t('{0} pending', pending)) : null,
    );
  }

  function render() {
    pendingRender = false;
    ensureWidths();

    const colgroup = el('colgroup', {}, el('col', { style: `width:${ROWNUM_WIDTH}px` }),
      cols.map((c) => el('col', { 'data-col': c.name, style: `width:${widths.get(c.name)}px` })));
    const totalWidth = ROWNUM_WIDTH + cols.reduce((n, c) => n + (widths.get(c.name) || 100), 0);

    const thead = el('thead', {}, el('tr', {},
      el('th', { class: 'rownum' }, '#'),
      cols.map((c) => {
        const sorted = sort && sort.column === c.name;
        const resizer = el('span', { class: 'resizer', title: t('Change width') });
        resizer.addEventListener('mousedown', (e) => startResize(e, c.name));
        resizer.addEventListener('click', (e) => e.stopPropagation());
        return el('th', {
          class: [c.numeric ? 'num' : '', sorted ? 'sorted' : ''].join(' '),
          title: `${c.name}\n${c.type}${c.nullable ? '' : ' NOT NULL'}${c.key ? '\n' + t('Key') : ''}${c.autoIncrement ? '\n' + t('assigned automatically') : ''}${c.generated ? '\n' + t('computed') : ''}\n\n${t('Click to sort')}`,
          onclick: () => {
            if (Date.now() - lastResize < 300) return; // Loslassen nach dem Ziehen ist kein Sortierklick
            const next = !sort || sort.column !== c.name ? { column: c.name, dir: 'ASC' } : sort.dir === 'ASC' ? { column: c.name, dir: 'DESC' } : null;
            requestPage(0, /** @type {any} */ (next), filters);
          },
        },
          el('div', { class: 'cname' },
            c.key ? icon('key', 'keyicon') : null,
            el('span', { class: 'label' }, c.name),
            sorted ? icon(sort.dir === 'ASC' ? 'arrow-up' : 'arrow-down', 'sorticon') : null),
          el('div', { class: 'ctype' }, c.type),
          resizer);
      }),
    ));
    const tbody = el('tbody', {},
      inserts.map((_, i) => renderRow('new', i)),
      rows.map((_, i) => renderRow('row', i)),
    );
    const empty = !loading && rows.length === 0 && inserts.length === 0
      ? el('div', { class: 'empty' }, icon(filters.length ? 'filter' : 'inbox'), ' ' + (filters.length ? t('No rows for these filters.') : t('The table is empty.')))
      : null;

    replaceApp(app, [
      header(title, mode, 'table'),
      renderToolbar(),
      renderFilters(),
      el('div', { class: 'tablewrap' }, el('table', { class: 'grid', style: `width:${totalWidth}px` }, colgroup, thead, tbody), empty),
      renderStatusbar(),
      renderReview(),
    ], '.tablewrap');
    if (activeEditor && document.activeElement !== activeEditor.ta) { activeEditor.ta.focus(); activeEditor.ta.select(); }
  }

  /** Spaltenbreite per Maus ändern – nur die betroffenen Elemente anpassen, nicht alles neu zeichnen. */
  function startResize(e, name) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widths.get(name) || 100;
    const col = /** @type {HTMLElement|null} */ (document.querySelector(`col[data-col="${CSS.escape(name)}"]`));
    const table = /** @type {HTMLElement|null} */ (document.querySelector('table.grid'));
    const startTable = table ? table.offsetWidth : 0;
    document.body.classList.add('resizing');
    const move = (ev) => {
      const w = Math.max(40, Math.min(1200, startW + ev.clientX - startX));
      widths.set(name, w);
      manualWidths.add(name);
      if (col) col.style.width = w + 'px';
      if (table) table.style.width = startTable + (w - startW) + 'px';
    };
    const up = () => {
      lastResize = Date.now();
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up, true);
      document.body.classList.remove('resizing');
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up, true);
  }

  // Klick außerhalb des Editors: Eingabe übernehmen, ohne den Klick selbst zu verlieren.
  document.addEventListener('mousedown', (e) => {
    if (activeEditor && !activeEditor.ta.contains(/** @type {Node} */ (e.target))) {
      activeEditor.finish();
      pendingRender = true;
    }
  }, true);
  document.addEventListener('mouseup', () => {
    if (pendingRender) setTimeout(() => { if (pendingRender) render(); }, 0);
  });

  /** @returns {{type:'row'|'new', idx:number, col:number}|null} */
  function cellFromEvent(e) {
    const td = /** @type {HTMLElement} */ (e.target).closest && /** @type {HTMLElement} */ (e.target).closest('td.cell');
    if (!td || td.querySelector('textarea')) return null;
    return { type: /** @type {any} */ (td.getAttribute('data-t')), idx: Number(td.getAttribute('data-i')), col: Number(td.getAttribute('data-c')) };
  }
  document.addEventListener('click', (e) => {
    const cell = cellFromEvent(e);
    if (!cell) return;
    const same = selected && selected.type === cell.type && selected.idx === cell.idx && selected.col === cell.col;
    selected = cell;
    if (!same || pendingRender) render();
  });
  document.addEventListener('dblclick', (e) => {
    const cell = cellFromEvent(e);
    if (!cell) return;
    selected = cell;
    startEdit();
  });

  document.addEventListener('contextmenu', (e) => {
    const cell = cellFromEvent(e);
    if (!cell) { closeMenu(); return; }
    e.preventDefault();
    selected = cell;
    render();
    openMenu(e.clientX, e.clientY);
  });
  document.addEventListener('mousedown', (e) => {
    if (menu && !menu.contains(/** @type {Node} */ (e.target))) closeMenu();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); }, true);
  window.addEventListener('blur', closeMenu);

  // ---------- Tastatur ----------
  document.addEventListener('keydown', (e) => {
    if (review || editing || !selected) return;
    const target = /** @type {HTMLElement} */ (e.target);
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    const maxIdx = selected.type === 'new' ? inserts.length - 1 : rows.length - 1;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    const key = e.key.toLowerCase();
    // Markierter Text (z. B. Doppelklick in eine nicht bearbeitbare Zelle) hat Vorrang: normales Kopieren statt ganzer Zelle.
    const textSel = window.getSelection();
    const hasTextSelection = !!textSel && !textSel.isCollapsed && String(textSel).length > 0;
    if (mod && key === 'c' && hasTextSelection) return;
    if (mod && key === 'c') { e.preventDefault(); copySelected(); }
    else if (mod && key === 'v') { e.preventDefault(); requestPaste(); }
    else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(); }
    else if (e.key === 'ArrowRight') { selected.col = Math.min(cols.length - 1, selected.col + 1); render(); }
    else if (e.key === 'ArrowLeft') { selected.col = Math.max(0, selected.col - 1); render(); }
    else if (e.key === 'ArrowDown') { selected.idx = Math.min(maxIdx, selected.idx + 1); render(); }
    else if (e.key === 'ArrowUp') { selected.idx = Math.max(0, selected.idx - 1); render(); }
  });

  // ---------- Nachrichten vom Erweiterungsprozess ----------
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    switch (m.type) {
      case 'init':
        cols = m.columns; mode = m.mode; activeEditor = null; title = m.title;
        break;
      case 'page':
        rows = m.rows; pageToken = m.pageToken; offset = m.offset; hasMore = m.hasMore;
        sort = m.sort; loading = false;
        filters = m.filters || [];
        // Filterleiste zeigt die angewendeten Filter; leere Zeilen bleiben zum Weiterschreiben stehen.
        draft = [...filters.map((f) => ({ ...f })), ...draft.filter((f) => !f.text.trim())];
        pageSize = m.limit;
        updates = new Map(); deletes = new Set(); inserts = []; selected = null; editing = null; activeEditor = null;
        status = status.kind === 'success' ? status : { text: '', kind: '' };
        break;
      case 'mode':
        mode = m.mode;
        review = null;
        if (!mode.canWrite) editing = null;
        break;
      case 'review':
        review = { planId: m.planId, statements: m.statements };
        status = { text: '', kind: '' };
        break;
      case 'applied':
        review = null;
        status = { text: m.message, kind: 'success' };
        break;
      case 'paste':
        applyPaste(m.text);
        break;
      case 'info':
        status = { text: m.message, kind: '' };
        break;
      case 'error':
        review = null; loading = false;
        status = { text: m.message, kind: 'error' };
        break;
    }
    render();
  });

  vscode.postMessage({ type: 'ready' });
})();
