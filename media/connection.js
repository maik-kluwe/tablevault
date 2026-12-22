// @ts-check
(function () {
  // @ts-ignore – gemeinsame Bausteine aus common.js
  const { t, el, icon, tbtn, replaceApp, vscode } = window.TV;
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));

  let mode = 'new';
  let connected = false;
  /** @type {Record<string, number>} */ let defaultPorts = { mysql: 3306, postgres: 5432 };
  const values = { kind: 'mysql', name: '', host: '', port: '', user: '', database: '' };
  let password = '';
  let clearPassword = false;
  let showPassword = false;
  let busy = '';
  /** @type {{text:string, kind:string}|null} */ let result = null;
  /** @type {Record<string,string>} */ let errors = {};
  let loaded = false;

  const TITLES = { new: t('New Connection'), edit: t('Edit Connection'), duplicate: t('Duplicate Connection') };
  const SUBTITLES = {
    new: t('Login details for a MySQL, MariaDB or PostgreSQL server.'),
    edit: t('Changes apply after saving.'),
    duplicate: t('Copy of an existing connection; it is only created when you save.'),
  };
  const PASSWORD_HINT = { new: t('Password'), edit: t('leave empty = unchanged'), duplicate: t('leave empty = take over from the original') };
  const KINDS = [
    { kind: 'mysql', label: 'MySQL / MariaDB' },
    { kind: 'postgres', label: 'PostgreSQL' },
  ];

  /** Pflichtfelder und Port direkt im Dialog prüfen – Fehler erscheinen am Feld. */
  function validate() {
    errors = {};
    if (!values.host.trim()) errors.host = t('Host is missing.');
    if (!values.user.trim()) errors.user = t('User is missing.');
    const port = values.port.trim();
    if (port && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) errors.port = t('A number between 1 and 65535.');
    return Object.keys(errors).length === 0;
  }

  function send(type, extra = {}) {
    if (!validate()) {
      render();
      /** @type {HTMLElement|null} */ (document.querySelector('.field.invalid input'))?.focus();
      return;
    }
    busy = type === 'test' ? 'test' : 'save';
    result = null;
    render();
    vscode.postMessage({ type, form: { ...values }, password, clearPassword, ...extra });
  }

  /** Textfeld, das bei jeder Eingabe `values` aktualisiert (ohne neu zu zeichnen – der Fokus bleibt). */
  function field(key, label, opts = {}) {
    const input = /** @type {HTMLInputElement} */ (el('input', { type: 'text', name: key, placeholder: opts.placeholder || '', spellcheck: 'false', 'aria-invalid': errors[key] ? 'true' : null }));
    input.value = values[key];
    input.addEventListener('input', () => {
      values[key] = input.value;
      if (errors[key]) { delete errors[key]; input.closest('.field')?.classList.remove('invalid'); input.closest('.field')?.querySelector('.ferror')?.remove(); }
      if (key === 'user' || key === 'host') {
        const n = /** @type {HTMLInputElement|null} */ (document.querySelector('input[name=name]'));
        if (n) n.placeholder = autoName();
      }
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !busy) send('save', { connect: true }); });
    return el('label', { class: ['field', opts.cls || '', errors[key] ? 'invalid' : ''].join(' ') },
      el('span', {}, label), input,
      errors[key] ? el('small', { class: 'ferror' }, icon('error'), ' ', errors[key]) : opts.hint ? el('small', {}, opts.hint) : null);
  }
  const autoName = () => (values.user || values.host ? `${values.user || '…'}@${values.host || '…'}` : t('built from user@host'));

  function section(title, ...children) {
    return el('section', { class: 'csection' }, el('h3', {}, title), ...children);
  }

  function render() {
    if (!loaded) return replaceApp(app, [el('div', { class: 'cpage' }, el('div', { class: 'note' }, icon('loading', 'codicon-modifier-spin'), ' ' + t('Loading…')))]);
    const pg = values.kind === 'postgres';

    const seg = el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('Server type') },
      KINDS.map((k) => el('button', {
        class: values.kind === k.kind ? 'on' : '', role: 'radio', 'aria-checked': String(values.kind === k.kind), 'data-kind': k.kind,
        onclick: () => {
          const old = values.kind;
          values.kind = k.kind;
          // Port mitziehen, solange noch der Standard des alten Typs (oder nichts) eingetragen ist
          if (!values.port || values.port === String(defaultPorts[old])) values.port = String(defaultPorts[values.kind]);
          render();
        },
      }, icon('database'), ' ', k.label)));

    const pw = /** @type {HTMLInputElement} */ (el('input', { type: showPassword ? 'text' : 'password', name: 'password', placeholder: clearPassword ? t('no password') : PASSWORD_HINT[mode], autocomplete: 'new-password', disabled: clearPassword, spellcheck: 'false' }));
    pw.value = password;
    pw.addEventListener('input', () => { password = pw.value; });
    pw.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !busy) send('save', { connect: true }); });
    const eye = tbtn({ icon: showPassword ? 'eye-closed' : 'eye', title: showPassword ? t('Hide password') : t('Show password'), onclick: (e) => { e.preventDefault(); showPassword = !showPassword; render(); /** @type {HTMLElement|null} */ (document.querySelector('input[name=password]'))?.focus(); } });

    const clear = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', name: 'clearPassword' }));
    clear.checked = clearPassword;
    clear.addEventListener('change', () => { clearPassword = clear.checked; if (clearPassword) password = ''; render(); });

    const resultBox = busy === 'test'
      ? el('div', { class: 'callout info' }, icon('loading', 'codicon-modifier-spin'), el('span', {}, t('Testing the connection…')))
      : result
        ? el('div', { class: 'callout ' + result.kind, role: 'status' }, icon(result.kind === 'success' ? 'pass-filled' : result.kind === 'error' ? 'error' : 'info'), el('span', {}, result.text))
        : null;

    replaceApp(app, [
      el('div', { class: 'cpage' },
        el('div', { class: 'chead' },
          el('span', { class: 'avatar' }, icon(mode === 'duplicate' ? 'copy' : 'plug')),
          el('div', {}, el('h1', {}, TITLES[mode]), el('div', { class: 'sub' }, SUBTITLES[mode]))),
        mode === 'edit' && connected
          ? el('div', { class: 'callout info note-connected' }, icon('info'), el('span', {}, t('The connection is active. Saving disconnects it; open tabs of this connection are closed.')))
          : null,
        section(t('Server'),
          el('div', { class: 'field' }, el('span', {}, t('Server type')), seg),
          el('div', { class: 'frow' },
            field('host', t('Host'), { placeholder: t('localhost or db.example.com'), cls: 'grow' }),
            field('port', t('Port'), { placeholder: String(defaultPorts[values.kind]), cls: 'port' }))),
        section(t('Login'),
          el('div', { class: 'frow' },
            field('user', t('User'), { placeholder: pg ? 'postgres' : 'root', cls: 'grow' }),
            el('label', { class: 'field grow' }, el('span', {}, t('Password')), el('div', { class: 'pwfield' }, pw, eye),
              mode !== 'new' ? el('small', { class: 'inline' }, clear, ' ' + t('log in without a password')) : null))),
        section(t('Display & options'),
          el('div', { class: 'frow' },
            field('name', t('Name in the list'), { placeholder: autoName(), cls: 'grow' }),
            field('database', pg ? t('Database to log in to') : t('Show only this database'), {
              placeholder: pg ? 'postgres' : t('all databases'), cls: 'grow',
              hint: pg ? t('Other databases still appear in the tree.') : t('Leave empty to see all databases.'),
            }))),
        resultBox,
        el('div', { class: 'cfooter' },
          tbtn({ icon: 'debug-disconnect', label: t('Test connection'), cls: 'secondary', disabled: !!busy, onclick: () => send('test') }),
          el('span', { class: 'spacer' }),
          tbtn({ label: t('Cancel'), cls: 'secondary', disabled: busy === 'save', onclick: () => vscode.postMessage({ type: 'cancel' }) }),
          tbtn({ label: t('Save'), cls: 'secondary', disabled: !!busy, onclick: () => send('save', { connect: false }) }),
          tbtn({ icon: 'plug', label: t('Save and connect'), cls: 'primary', disabled: !!busy, onclick: () => send('save', { connect: true }) }),
        ),
        el('div', { class: 'keyhint' }, t('Enter = save and connect'))),
    ]);
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    switch (m.type) {
      case 'init':
        mode = m.mode; connected = m.connected; defaultPorts = m.defaultPorts;
        Object.assign(values, m.values);
        loaded = true;
        render();
        /** @type {HTMLInputElement|null} */ (document.querySelector(mode === 'edit' ? 'input[name=password]' : 'input[name=host]'))?.focus();
        return;
      case 'testResult':
        busy = ''; result = { text: m.message, kind: m.ok ? 'success' : 'error' };
        break;
      case 'saved': // gespeichert, aber Verbinden fehlgeschlagen → Dialog bearbeitet ab jetzt die gespeicherte Verbindung
        mode = m.mode; password = ''; clearPassword = false;
        break;
      case 'info':
        busy = ''; result = { text: m.message, kind: 'info' };
        break;
      case 'error':
        busy = ''; loaded = true; result = { text: m.message, kind: 'error' };
        break;
    }
    render();
  });

  vscode.postMessage({ type: 'ready' });
})();
