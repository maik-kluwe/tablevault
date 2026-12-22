// @ts-check
(function () {
  // @ts-ignore – gemeinsame Bausteine aus common.js
  const { t, el, icon, tbtn, header, reviewDialog, replaceApp, vscode } = window.TV;
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));

  let mode = { canWrite: false, reason: '', connName: '', kind: 'mysql' };
  /** @type {any[]} */ let users = [];
  /** @type {any[]} */ let scopes = [];
  /** @type {any[]} */ let attributeDefs = [];
  let supportsHosts = true;
  let loaded = false;
  let search = '';

  /** @type {string|null} */ let selectedId = null;
  /** @type {Map<string, string[]>} */ const describeCache = new Map();
  /** @type {Map<string, string[]>} */ const schemaCache = new Map();
  /** @type {Map<string, any>} */ const privCache = new Map();
  /** Gewählte Ebene: MySQL '*' (global) oder Datenbankname; Postgres Datenbank + Schema ('' = Datenbank selbst). */
  let scopeDb = '';
  let scopeSchema = '';

  // Ausstehende Änderungen (werden erst nach Prüfung und Bestätigung ausgeführt)
  /** @type {{name:string, host:string, password:string, login:boolean}[]} */ let creates = [];
  /** @type {Set<string>} */ let drops = new Set();
  /** @type {Map<string,string>} */ let passwords = new Map();
  /** @type {Map<string, Record<string, boolean>>} */ let attrs = new Map();
  /** @type {Map<string, {id:string, scope:any, label:string, grant:Set<string>, revoke:Set<string>}>} */ let privEdits = new Map();

  /** @type {{planId:string, statements:any[]}|null} */ let review = null;
  let showCreate = false;
  let showPending = true;
  let status = { text: '', kind: '' };

  // ---------- Hilfen ----------
  const userById = (id) => users.find((u) => u.id === id);
  const setStatus = (text, kind = '') => { status = { text, kind }; render(); };
  const PRIV_PREFIX = { 'tables:': t('Tables') + ' ', 'schema:': t('Schema') + ' ', 'sequences:': t('Sequences') + ' ' };
  const prettyPriv = (k) => {
    for (const [p, label] of Object.entries(PRIV_PREFIX)) if (k.startsWith(p)) return label + k.slice(p.length);
    return k;
  };

  /** Passwort + Wiederholung. `check(required)` liefert das Passwort oder wirft eine lesbare Fehlermeldung. */
  function passwordPair(first = t('Password'), second = t('Repeat')) {
    const input = (placeholder) => /** @type {HTMLInputElement} */ (el('input', { type: 'password', placeholder, autocomplete: 'new-password' }));
    const p1 = input(first);
    const p2 = input(second);
    const check = (required = true) => {
      if (required && !p1.value) throw new Error(t('Please enter a password.'));
      if (p1.value !== p2.value) throw new Error(t('The passwords do not match.'));
      return p1.value;
    };
    return { p1, p2, check };
  }

  function currentScope() {
    if (!scopeDb) return null;
    if (mode.kind === 'postgres') {
      return scopeSchema ? { level: 'schema', database: scopeDb, schema: scopeSchema } : { level: 'database', database: scopeDb };
    }
    return scopeDb === '*' ? { level: 'global' } : { level: 'database', database: scopeDb };
  }
  const scopeKey = (s) => JSON.stringify(s);
  const scopeLabel = (s) =>
    s.level === 'global' ? t('global (*.*)') : s.level === 'database' ? t('Database {0}', s.database) : t('Schema {0}', `${s.database}.${s.schema}`);

  /** Hat der Benutzer vorgemerkte Änderungen? (für die Markierung in der Liste) */
  function userPending(id) {
    if (drops.has(id)) return 'deleted';
    if (passwords.has(id) || (attrs.get(id) && Object.keys(attrs.get(id)).length)) return 'modified';
    for (const p of privEdits.values()) if (p.id === id) return 'modified';
    return '';
  }

  function loadPrivs() {
    const s = currentScope();
    if (!selectedId || !s) return;
    const key = selectedId + '|' + scopeKey(s);
    if (!privCache.has(key)) {
      privCache.set(key, { loading: true });
      vscode.postMessage({ type: 'privileges', id: selectedId, scope: s, scopeKey: scopeKey(s) });
    }
  }

  function selectUser(id) {
    selectedId = id;
    if (!describeCache.has(id)) vscode.postMessage({ type: 'describe', id });
    loadPrivs();
    render();
  }

  // ---------- Rechte ----------
  function effective(id, sKey, key) {
    const p = privEdits.get(id + '|' + sKey);
    if (p && p.grant.has(key)) return true;
    if (p && p.revoke.has(key)) return false;
    const data = privCache.get(id + '|' + sKey);
    return data && data.state ? data.state[key] : false;
  }
  /** Recht auf einen Zielzustand setzen (true/false/'mixed' = unverändert lassen). */
  function setPriv(id, scope, key, next) {
    const sKey = scopeKey(scope);
    const orig = privCache.get(id + '|' + sKey).state[key];
    const mk = id + '|' + sKey;
    const p = privEdits.get(mk) || { id, scope, label: scopeLabel(scope), grant: new Set(), revoke: new Set() };
    p.grant.delete(key);
    p.revoke.delete(key);
    if (next !== orig && next !== 'mixed') (next === true ? p.grant : p.revoke).add(key);
    if (p.grant.size + p.revoke.size) privEdits.set(mk, p); else privEdits.delete(mk);
  }
  function togglePriv(id, scope, key) {
    const sKey = scopeKey(scope);
    const orig = privCache.get(id + '|' + sKey).state[key];
    const cur = effective(id, sKey, key);
    const next = orig === 'mixed' ? (cur === 'mixed' ? true : cur === true ? false : 'mixed') : !cur;
    setPriv(id, scope, key, next);
    render();
  }

  /** Schnellauswahl: setzt die betroffenen Rechte so, dass genau die Liste vergeben ist. Weitergabe-/Serverrechte bleiben unberührt. */
  function presetsFor(scope) {
    if (mode.kind === 'postgres') {
      if (scope.level === 'database') return [{ name: t('Connect'), keys: ['CONNECT'] }, { name: t('None'), keys: [] }];
      const rw = ['schema:USAGE', 'tables:SELECT', 'tables:INSERT', 'tables:UPDATE', 'tables:DELETE', 'sequences:USAGE'];
      return [
        { name: t('Read only'), keys: ['schema:USAGE', 'tables:SELECT'] },
        { name: t('Read & write'), keys: rw },
        { name: t('None'), keys: [] },
      ];
    }
    return [
      { name: t('Read only'), keys: ['SELECT', 'SHOW VIEW'] },
      { name: t('Read & write'), keys: ['SELECT', 'SHOW VIEW', 'INSERT', 'UPDATE', 'DELETE', 'EXECUTE'] },
      { name: t('None'), keys: [] },
    ];
  }
  // The host sends stable group ids; these are their headings.
  const GROUP_TITLES = {
    data: t('Data'), structure: t('Structure'), server: t('Server'), grant: t('Delegation'),
    database: t('Database'), schema: t('Schema'), tables: t('All tables and views in the schema'), sequences: t('All sequences in the schema (for automatic IDs)'),
  };
  const PRESET_GROUPS = new Set(['data', 'structure', 'database', 'schema', 'tables', 'sequences']);
  function presetTargets(data) {
    return data.defs.filter((d) => PRESET_GROUPS.has(d.group) && !(data.disabled || []).includes(d.key));
  }
  function applyPreset(u, scope, data, keys) {
    for (const d of presetTargets(data)) {
      const want = keys.includes(d.key);
      if (!want && u.isCurrent && data.state[d.key] === true) continue; // eigene Rechte werden nicht entzogen
      setPriv(u.id, scope, d.key, want);
    }
    render();
  }
  function presetActive(u, sKey, data, keys) {
    return presetTargets(data).every((d) => (effective(u.id, sKey, d.key) === true) === keys.includes(d.key));
  }

  // ---------- Aktionen ----------
  function markDrop(id) {
    if (drops.has(id)) drops.delete(id);
    else {
      drops.add(id);
      passwords.delete(id);
      attrs.delete(id);
      for (const k of [...privEdits.keys()]) if (k.startsWith(id + '|')) privEdits.delete(k);
    }
    render();
  }
  function discardAll() {
    creates = []; drops = new Set(); passwords = new Map(); attrs = new Map(); privEdits = new Map(); review = null;
    setStatus(t('All changes discarded.'));
  }
  function sendReview() {
    /** @type {any[]} */
    const changes = [
      ...creates.map((c) => ({ op: 'create', name: c.name, host: c.host, password: c.password, login: c.login })),
      ...[...passwords].map(([id, password]) => ({ op: 'password', id, password })),
      ...[...attrs].filter(([, set]) => Object.keys(set).length).map(([id, set]) => ({ op: 'attributes', id, set })),
      ...[...privEdits.values()].map((p) => ({ op: 'privileges', id: p.id, scope: p.scope, grant: [...p.grant], revoke: [...p.revoke] })),
      ...[...drops].map((id) => ({ op: 'drop', id })),
    ];
    if (!changes.length) { setStatus(t('There are no changes.')); return; }
    vscode.postMessage({ type: 'review', changes });
  }

  /** Alle vorgemerkten Änderungen als Liste – jede einzeln zurücknehmbar. */
  function pendingItems() {
    const label = (id) => userById(id)?.label ?? id;
    /** @type {{icon:string, kind:string, text:string, undo:() => void}[]} */
    const items = [];
    creates.forEach((c, i) => items.push({ icon: 'person-add', kind: 'new', text: t('Create {0}', `${c.name}${supportsHosts ? '@' + c.host : ''}`), undo: () => creates.splice(i, 1) }));
    for (const id of passwords.keys()) items.push({ icon: 'key', kind: 'modified', text: t('Change password of {0}', label(id)), undo: () => passwords.delete(id) });
    for (const [id, set] of attrs) {
      if (!Object.keys(set).length) continue;
      items.push({ icon: 'settings-gear', kind: 'modified', text: `${label(id)}: ${Object.entries(set).map(([k, v]) => (v ? '+' : '−') + k).join(', ')}`, undo: () => attrs.delete(id) });
    }
    for (const [k, p] of privEdits) {
      const parts = [...[...p.grant].map((x) => '+' + prettyPriv(x)), ...[...p.revoke].map((x) => '−' + prettyPriv(x))];
      items.push({ icon: 'shield', kind: 'modified', text: `${label(p.id)} · ${p.label}: ${parts.join(', ')}`, undo: () => privEdits.delete(k) });
    }
    for (const id of drops) items.push({ icon: 'trash', kind: 'deleted', text: t('Delete {0}', label(id)), undo: () => drops.delete(id) });
    return items;
  }

  // ---------- Darstellung ----------
  function renderToolbar(count) {
    const s = /** @type {HTMLInputElement} */ (el('input', { type: 'text', class: 'search', placeholder: t('Search users…'), 'aria-label': t('Search users') }));
    s.value = search;
    s.addEventListener('input', () => {
      search = s.value;
      const list = document.querySelector('.ulist .items');
      if (list) list.replaceWith(renderUserItems());
    });
    return el('div', { class: 'toolbar' },
      mode.canWrite ? tbtn({ icon: 'person-add', label: t('New user'), onclick: () => { showCreate = true; render(); } }) : null,
      tbtn({ icon: 'refresh', title: t('Reload'), onclick: () => vscode.postMessage({ type: 'ready' }) }),
      el('span', { class: 'sep' }),
      el('span', { class: 'searchbox' }, icon('search'), s),
      el('span', { class: 'spacer' }),
      count ? tbtn({ label: t('Discard'), title: t('Discard all changes'), onclick: discardAll }) : null,
      mode.canWrite ? tbtn({ icon: 'check', label: t('Review changes'), badge: count || null, cls: 'primary', disabled: !count, onclick: sendReview }) : null,
    );
  }

  function renderUserItems() {
    const q = search.trim().toLowerCase();
    const visible = users.filter((u) => !q || u.label.toLowerCase().includes(q));
    return el('div', { class: 'items' },
      creates.map((c, i) => el('div', { class: 'uitem new', title: t('Will be created on execution') },
        icon('person-add', 'uicon'),
        el('span', { class: 'uname' }, c.name, supportsHosts ? el('span', { class: 'uhost' }, '@' + c.host) : null),
        el('span', { class: 'tag' }, t('new')),
        tbtn({ icon: 'close', title: t('Undo'), onclick: (e) => { e.stopPropagation(); creates.splice(i, 1); render(); } }))),
      visible.map((u) => {
        const pend = userPending(u.id);
        return el('div', {
          class: ['uitem', u.id === selectedId ? 'selected' : '', pend].join(' '),
          onclick: () => selectUser(u.id), title: u.label,
        },
          icon(u.isRole ? 'organization' : 'account', 'uicon'),
          el('span', { class: 'uname' }, u.name, supportsHosts && u.host ? el('span', { class: 'uhost' }, '@' + u.host) : null),
          u.isCurrent ? el('span', { class: 'tag accent', title: t('You are logged in as this user') }, t('you')) : null,
          u.isRole ? el('span', { class: 'tag' }, t('Role')) : null,
          u.usedBySelf ? el('span', { class: 'tag warn', title: t('The user you are logged in as gets privileges through this role') }, t('own role')) : null);
      }),
      !visible.length && !creates.length ? el('div', { class: 'uempty' }, q ? t('No match.') : t('No users found.')) : null,
    );
  }

  function card(title, iconName, ...children) {
    return el('section', { class: 'card' }, el('h3', {}, icon(iconName), ' ', title), ...children);
  }

  function renderPassword(u) {
    if (!mode.canWrite || drops.has(u.id)) return null;
    if (passwords.has(u.id)) {
      return el('div', { class: 'row' }, el('span', { class: 'pendingnote' }, icon('check'), ' ' + t('New password queued')),
        tbtn({ icon: 'discard', label: t('Undo'), onclick: () => { passwords.delete(u.id); render(); } }));
    }
    const { p1, p2, check } = passwordPair(t('New password'));
    const take = () => {
      let pw;
      try { pw = check(); } catch (e) { return setStatus(e.message, 'error'); }
      passwords.set(u.id, pw);
      setStatus(pw.length < 10 ? t('Password queued. Note: shorter than 10 characters.') : t('Password queued.'));
    };
    p2.addEventListener('keydown', (e) => { if (e.key === 'Enter') take(); });
    return el('div', {},
      el('div', { class: 'row' }, p1, p2, tbtn({ label: t('Queue'), cls: 'secondary', onclick: take })),
      u.isCurrent ? el('div', { class: 'note' }, icon('info'), ' ' + t('This is the user you are logged in as: the stored password of this connection is updated after success.')) : null);
  }

  function renderAttributes(u) {
    if (!attributeDefs.length || !u.attributes) return null;
    const pend = attrs.get(u.id) || {};
    return el('div', { class: 'checks attrs' }, attributeDefs.map((a) => {
      const val = a.key in pend ? pend[a.key] : u.attributes[a.key];
      const lockSelf = u.isCurrent && u.attributes[a.key];
      const cb = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', disabled: !mode.canWrite || drops.has(u.id) || lockSelf }));
      cb.checked = !!val;
      cb.addEventListener('change', () => {
        const set = attrs.get(u.id) || {};
        if (cb.checked === u.attributes[a.key]) delete set[a.key]; else set[a.key] = cb.checked;
        attrs.set(u.id, set);
        render();
      });
      return el('label', { class: ['check', a.key in pend ? 'changed' : ''].join(' '), title: lockSelf ? t('This cannot be removed from the role you are logged in as.') : null },
        cb, el('span', {}, a.label), a.dangerous ? icon('warning', 'danger-icon') : null);
    }));
  }

  function renderScopeSelect() {
    const onDb = (e) => {
      scopeDb = e.target.value; scopeSchema = '';
      if (mode.kind === 'postgres' && scopeDb && !schemaCache.has(scopeDb)) vscode.postMessage({ type: 'schemas', database: scopeDb });
      loadPrivs(); render();
    };
    if (mode.kind === 'postgres') {
      const schemas = schemaCache.get(scopeDb) || [];
      return el('div', { class: 'row scope' },
        el('label', {}, t('Database')),
        el('select', { onchange: onDb }, el('option', { value: '' }, t('— choose —')),
          scopes.map((s) => el('option', { value: s.database, selected: s.database === scopeDb }, s.database))),
        scopeDb ? el('label', {}, t('Scope')) : null,
        scopeDb ? el('select', { onchange: (e) => { scopeSchema = e.target.value; loadPrivs(); render(); } },
          el('option', { value: '', selected: !scopeSchema }, t('The database itself')),
          schemas.map((s) => el('option', { value: s, selected: s === scopeSchema }, t('Schema {0}', s)))) : null);
    }
    return el('div', { class: 'row scope' },
      el('label', {}, t('Applies to')),
      el('select', { onchange: onDb }, el('option', { value: '' }, t('— choose scope —')),
        scopes.map((s) => s.level === 'global'
          ? el('option', { value: '*', selected: scopeDb === '*' }, t('All databases (global)'))
          : el('option', { value: s.database, selected: s.database === scopeDb }, t('Database {0}', s.database)))));
  }

  function renderPrivileges(u) {
    const s = currentScope();
    const body = [renderScopeSelect()];
    if (!s) {
      body.push(el('div', { class: 'note' }, icon('info'), ' ' + t('Choose a scope to see and change the privileges.')));
      return card(t('Privileges'), 'shield', ...body);
    }
    const sKey = scopeKey(s);
    const data = privCache.get(u.id + '|' + sKey);
    if (!data || data.loading) return card(t('Privileges'), 'shield', ...body, el('div', { class: 'note' }, icon('loading', 'codicon-modifier-spin'), ' ' + t('Loading privileges…')));
    if (data.error) return card(t('Privileges'), 'shield', ...body, el('div', { class: 'note error' }, icon('error'), ' ', data.error));

    if (mode.canWrite && !drops.has(u.id)) {
      body.push(el('div', { class: 'presets' }, el('span', { class: 'plabel' }, t('Presets')),
        presetsFor(s).map((p) => el('button', {
          class: 'chip' + (presetActive(u, sKey, data, p.keys) ? ' active' : ''),
          title: p.keys.length ? t('Grants exactly: {0}', p.keys.map(prettyPriv).join(', ')) : t('Revokes all privileges of this scope'),
          onclick: () => applyPreset(u, s, data, p.keys),
        }, p.name))));
    }
    const groups = new Map();
    for (const d of data.defs) { if (!groups.has(d.group)) groups.set(d.group, []); groups.get(d.group).push(d); }
    const edit = privEdits.get(u.id + '|' + sKey);
    const grid = el('div', { class: 'pgroups' });
    for (const [g, defs] of groups) {
      grid.append(el('div', { class: 'pgroup' + (defs.length > 6 ? ' wide' : '') }, el('div', { class: 'gtitle' }, GROUP_TITLES[g] || g),
        el('div', { class: 'checks' }, defs.map((d) => {
          const val = effective(u.id, sKey, d.key);
          const lockSelf = u.isCurrent && data.state[d.key] === true;
          const dis = !mode.canWrite || drops.has(u.id) || (data.disabled || []).includes(d.key) || lockSelf;
          const cb = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', disabled: dis }));
          cb.checked = val === true;
          cb.indeterminate = val === 'mixed';
          cb.addEventListener('click', (e) => { e.preventDefault(); togglePriv(u.id, s, d.key); });
          const changed = edit && (edit.grant.has(d.key) || edit.revoke.has(d.key));
          return el('label', {
            class: ['check', changed ? 'changed' : '', dis ? 'disabled' : ''].join(' '),
            title: lockSelf ? t('Privileges cannot be revoked here from the user you are logged in as.') : d.dangerous ? t('Far-reaching privilege') : val === 'mixed' ? t('Granted on only some of the tables') : null,
          }, cb, el('span', {}, d.label), val === 'mixed' ? el('span', { class: 'hint' }, t('partly')) : null, d.dangerous ? icon('warning', 'danger-icon') : null);
        }))));
    }
    body.push(grid);
    if (data.note) body.push(el('div', { class: 'note' }, icon('info'), ' ', data.note));
    return card(t('Privileges'), 'shield', ...body);
  }

  function renderDetails() {
    const u = selectedId && userById(selectedId);
    if (!u) {
      return el('div', { class: 'details empty' }, icon('account', 'bigicon'),
        el('div', {}, users.length ? t('Select a user on the left') : t('No users found')),
        mode.canWrite ? tbtn({ icon: 'person-add', label: t('New user'), cls: 'secondary', onclick: () => { showCreate = true; render(); } }) : null);
    }
    const lines = describeCache.get(u.id);
    const dropping = drops.has(u.id);
    return el('div', { class: 'details' },
      el('div', { class: 'dhead' + (dropping ? ' dropping' : '') },
        el('span', { class: 'avatar' }, icon(u.isRole ? 'organization' : 'account')),
        el('div', { class: 'dtitle' },
          el('h2', {}, u.name, supportsHosts && u.host ? el('span', { class: 'uhost' }, '@' + u.host) : null),
          el('div', { class: 'tags' },
            u.isRole ? el('span', { class: 'tag' }, t('Role')) : el('span', { class: 'tag' }, t('User')),
            u.isCurrent ? el('span', { class: 'tag accent' }, t('logged in')) : null,
            u.usedBySelf ? el('span', { class: 'tag warn' }, t('own role')) : null,
            dropping ? el('span', { class: 'tag danger' }, t('will be deleted')) : null)),
        el('span', { class: 'spacer' }),
        mode.canWrite && !u.isCurrent
          ? tbtn(dropping
            ? { icon: 'discard', label: t('Undo delete'), cls: 'secondary', onclick: () => markDrop(u.id) }
            : { icon: 'trash', label: t('Delete user…'), cls: 'danger', onclick: () => markDrop(u.id) })
          : null),
      card(t('Current privileges'), 'list-unordered', el('pre', { class: 'grants' }, lines ? lines.join('\n') : t('Loading…'))),
      mode.canWrite || attributeDefs.length ? card(t('Login'), 'key', renderPassword(u), renderAttributes(u)) : null,
      renderPrivileges(u),
    );
  }

  function renderPending(items) {
    if (!items.length || !mode.canWrite) return null;
    return el('div', { class: 'pendingpanel' + (showPending ? '' : ' collapsed') },
      el('div', { class: 'phead', onclick: () => { showPending = !showPending; render(); } },
        icon(showPending ? 'chevron-down' : 'chevron-right'), ' ' + t('Queued ({0}): only executed after "Review changes" and confirmation', items.length)),
      showPending ? el('div', { class: 'plist' }, items.map((it) =>
        el('div', { class: 'pitem ' + it.kind }, icon(it.icon), el('span', { class: 'ptext' }, it.text),
          tbtn({ icon: 'discard', title: t('Undo this change'), onclick: () => { it.undo(); render(); } })))) : null);
  }

  function renderStatusbar(items) {
    const msg = !loaded
      ? el('span', { class: 'msg' }, icon('loading', 'codicon-modifier-spin'), ' ' + t('Loading…'))
      : status.text
        ? el('span', { class: 'msg ' + status.kind }, icon(status.kind === 'error' ? 'error' : status.kind === 'success' ? 'pass' : 'info'), ' ', status.text)
        : el('span', { class: 'msg' });
    return el('div', { class: 'statusbar' }, msg, el('span', { class: 'spacer' }),
      el('span', { class: 'item' }, t('User count: {0}', users.length)),
      items.length ? el('span', { class: 'item pending' }, icon('edit'), ' ' + t('{0} queued', items.length)) : null);
  }

  function renderCreate() {
    if (!showCreate) return null;
    const name = /** @type {HTMLInputElement} */ (el('input', { type: 'text', name: 'newname', placeholder: t('e.g. shop_app') }));
    const host = /** @type {HTMLInputElement} */ (el('input', { type: 'text', name: 'newhost', value: 'localhost' }));
    const { p1, p2, check } = passwordPair(t('Password'), t('Repeat password'));
    const login = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox' }));
    login.checked = true;
    const err = el('div', { class: 'callout error hidden' });
    const fail = (message) => { err.textContent = message; err.classList.remove('hidden'); };
    const ok = () => {
      if (!name.value.trim()) return fail(t('Name is missing.'));
      if (supportsHosts && !host.value.trim()) return fail(t('Host is missing.'));
      let pw;
      try { pw = check(!(mode.kind === 'postgres' && !login.checked)); } catch (e) { return fail(e.message); }
      if (users.some((u) => u.name === name.value.trim() && (!supportsHosts || u.host === host.value.trim())) ||
          creates.some((c) => c.name === name.value.trim() && c.host === host.value.trim())) return fail(t('Already exists.'));
      creates.push({ name: name.value.trim(), host: host.value.trim(), password: pw, login: login.checked });
      showCreate = false;
      setStatus(t('New user queued. Privileges can be granted once it has been created.'));
    };
    const hostChip = (v, tip) => el('button', { class: 'chip', title: tip, onclick: () => { host.value = v; } }, v);
    for (const i of [name, host, p1, p2]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') { showCreate = false; render(); } });
    setTimeout(() => name.focus(), 0);
    return el('div', { class: 'overlay' }, el('div', { class: 'dialog small form' },
      el('h2', {}, icon('person-add'), ' ' + (mode.kind === 'postgres' ? t('New role / new user') : t('New user'))),
      el('label', { class: 'field' }, el('span', {}, t('Name')), name),
      supportsHosts ? el('label', { class: 'field' }, el('span', {}, t('Host')), host,
        el('div', { class: 'chips' }, hostChip('localhost', t('Only from the database server itself')), hostChip('%', t('From any machine (careful)')), hostChip('10.0.0.%', t('Example: a whole subnet')))) : null,
      mode.kind === 'postgres' ? el('label', { class: 'check' }, login, el('span', {}, t('May log in (LOGIN); otherwise a plain role'))) : null,
      el('div', { class: 'field' }, el('span', {}, t('Password')), el('div', { class: 'pwrow' }, p1, p2)),
      err,
      el('div', { class: 'actions' },
        tbtn({ label: t('Cancel'), cls: 'secondary', onclick: () => { showCreate = false; render(); } }),
        tbtn({ icon: 'check', label: t('Queue'), cls: 'primary', onclick: ok }))));
  }

  function renderReview() {
    if (!review) return null;
    return reviewDialog({
      intro: [mode.kind === 'postgres'
        ? t('If all statements run in the same database, they are executed in one transaction; on an error everything is rolled back.')
        : t('MySQL/MariaDB does not execute user and privilege changes in a transaction. Execution stops at an error; statements already executed remain in effect.')],
      statements: review.statements,
      onBack: () => { vscode.postMessage({ type: 'cancelReview' }); review = null; render(); },
      onApply: () => vscode.postMessage({ type: 'apply', planId: review && review.planId }),
    });
  }

  function render() {
    const items = pendingItems();
    replaceApp(app, [
      header(t('User management'), mode, 'person'),
      renderToolbar(items.length),
      el('div', { class: 'umain' }, el('div', { class: 'ulist' }, renderUserItems()), renderDetails()),
      renderPending(items),
      renderStatusbar(items),
      renderCreate(),
      renderReview(),
    ], '.details');
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    switch (m.type) {
      case 'init':
        mode = m.mode; users = m.users; scopes = m.scopes; attributeDefs = m.attributeDefs; supportsHosts = m.supportsHosts;
        loaded = true;
        describeCache.clear(); privCache.clear();
        if (selectedId && !userById(selectedId)) selectedId = null;
        if (selectedId) { vscode.postMessage({ type: 'describe', id: selectedId }); loadPrivs(); }
        if (!mode.canWrite) { creates = []; drops = new Set(); passwords = new Map(); attrs = new Map(); privEdits = new Map(); review = null; }
        break;
      case 'describe':
        describeCache.set(m.id, m.lines);
        break;
      case 'schemas':
        schemaCache.set(m.database, m.schemas);
        break;
      case 'privileges':
        privCache.set(m.id + '|' + m.scopeKey, { defs: m.defs, state: m.state, note: m.note, disabled: m.disabled });
        break;
      case 'review':
        review = { planId: m.planId, statements: m.statements };
        status = { text: '', kind: '' };
        break;
      case 'applied':
        review = null;
        creates = []; drops = new Set(); passwords = new Map(); attrs = new Map(); privEdits = new Map();
        status = { text: m.message, kind: 'success' };
        break;
      case 'info':
        status = { text: m.message, kind: '' };
        break;
      case 'error':
        review = null;
        loaded = true; // sonst verdeckt „Lade …“ die Fehlermeldung (z. B. fehlende Rechte auf mysql.user)
        // Fehlgeschlagene Rechteabfrage nicht dauerhaft als „lädt“ stehen lassen
        for (const [k, v] of privCache) if (v.loading) privCache.set(k, { error: m.message });
        status = { text: m.message, kind: 'error' };
        break;
    }
    render();
  });

  vscode.postMessage({ type: 'ready' });
})();
