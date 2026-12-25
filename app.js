(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // Percentage the user may take off a PDF. At 50 the result is never smaller than half the original.
  const REDUCE = { min: 5, max: 50, initial: 30 };

  // Opens Customise: press Log in (top right) and enter this. It only hides the panel;
  // this file is public, so never put a real password here.
  const ADMIN_PASSWORD = 'ink-and-paper-47';

  /* ---------------- Shared tool panel: file picker, worker run, status ---------------- */
  // `prefix` selects the elements: '' for Unlock, 'reduce-' for Reduce.
  // `options()` is sent to the worker with the file; `describe(result, file)` returns { suffix, note } on success.
  function createPanel({ prefix, button, workerUrl, busyText, onFile, options, describe }) {
    const el = (id) => $(prefix + id);
    const fileInput = el('file'), drop = el('drop'), status = el('status');
    let file = null, downloadUrl = null, busy = false;

    function setFile(f) {
      if (!f || busy) return;
      if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') {
        return showStatus('error', 'That is not a PDF file.');
      }
      file = f;
      el('drop-title').textContent = f.name;
      el('drop-sub').textContent = formatSize(f.size) + ' · click to change';
      drop.classList.add('has-file');
      button.disabled = false;
      clearStatus();
      onFile?.(f);
    }

    fileInput.addEventListener('change', () => setFile(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (ev) => { ev.preventDefault(); setFile(ev.dataTransfer.files[0]); });

    el('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!file || busy) return;
      busy = true; button.disabled = fileInput.disabled = true;
      showStatus('busy', busyText);

      let worker, result;
      try {
        const bytes = await file.arrayBuffer();
        worker = new Worker(workerUrl);
        result = await new Promise((resolve) => {
          worker.onmessage = (ev) => {
            if (ev.data.progress) status.querySelector('.msg').textContent = ev.data.progress;
            else resolve(ev.data);
          };
          worker.onerror = (ev) => resolve({ ok: false, message: 'The PDF engine failed to start. ' + (ev.message || '') });
          worker.postMessage({ bytes, ...options() }, [bytes]);
        });
      } catch (_) {
        result = { ok: false, message: 'This file could not be read. Choose it again.' };
      }
      worker?.terminate(); // kill the process whatever the outcome

      busy = false; button.disabled = fileInput.disabled = false;
      if (!result.ok) return showStatus('error', result.message);

      const { suffix, note } = describe(result, file);
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      downloadUrl = URL.createObjectURL(new Blob([result.bytes], { type: 'application/pdf' }));
      const name = file.name.replace(/\.pdf$/i, '') + suffix + '.pdf';
      showStatus('ok', note, { href: downloadUrl, name });
      triggerDownload(downloadUrl, name);
    });

    function showStatus(kind, msg, dl) {
      status.hidden = false;
      status.className = 'status ' + kind;
      status.innerHTML = '';
      if (kind === 'busy') { const s = document.createElement('span'); s.className = 'spinner'; status.appendChild(s); }
      const m = document.createElement('span'); m.className = 'msg'; m.textContent = msg; status.appendChild(m);
      if (dl) {
        const a = document.createElement('a');
        a.className = 'download'; a.href = dl.href; a.download = dl.name; a.textContent = 'Download again';
        status.appendChild(a);
      }
    }
    function clearStatus() { status.hidden = true; status.innerHTML = ''; }
  }

  // Stop the browser opening a PDF dropped outside the box.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  function triggerDownload(href, name) {
    const a = document.createElement('a');
    a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function formatSize(b) { return b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB'; }

  /* ---------------- Unlock ---------------- */
  const pw = $('password');
  createPanel({
    prefix: '', button: $('unlock'), workerUrl: 'worker.js', busyText: 'Unlocking…',
    options: () => ({ password: pw.value }),
    describe: (result) => ({
      suffix: '-unlocked',
      note: result.ownerOnly ? 'Unlocked. This PDF only had editing/printing restrictions, so no password was needed.' : 'Unlocked.',
    }),
  });

  $('toggle-pw').addEventListener('click', (e) => {
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Hide' : 'Show';
    e.currentTarget.setAttribute('aria-pressed', String(show));
  });

  /* ---------------- Reduce size ---------------- */
  const percent = $('reduce-percent');
  let reduceFile = null;
  percent.min = REDUCE.min; percent.max = REDUCE.max; percent.value = REDUCE.initial;

  function syncPercent() {
    $('reduce-percent-out').textContent = percent.value + '%';
    $('reduce-hint').textContent = reduceFile
      ? `${formatSize(reduceFile.size)} to about ${formatSize(reduceFile.size * (1 - percent.value / 100))}`
      : `Up to ${REDUCE.max}%. PDFs that are mostly text may not shrink this far.`;
  }
  percent.addEventListener('input', syncPercent);
  syncPercent();

  createPanel({
    prefix: 'reduce-', button: $('reduce'), workerUrl: 'reduce-worker.js', busyText: 'Reducing…',
    onFile: (f) => { reduceFile = f; syncPercent(); },
    options: () => ({ percent: +percent.value, maxPercent: REDUCE.max }),
    describe: (result, file) => {
      const size = result.bytes.byteLength;
      const cut = Math.round((1 - size / file.size) * 100);
      let note = `${formatSize(file.size)} to ${formatSize(size)}, ${cut}% smaller.`;
      if (!result.reached) note += ` ${result.percent}% was not possible: the rest is text, fonts or images that cannot be shrunk further.`;
      else if (result.lossless) note += ' No picture quality was lost.';
      else if (cut > result.percent + 5) note += ' It shrank past your target at the highest picture quality.';
      if (result.signed) note += ' The digital signature in this PDF is no longer valid.';
      return { suffix: '-reduced', note };
    },
  });

  /* ---------------- Appearance settings ---------------- */
  const KEY = 'pdfunlock.settings', ADMIN_KEY = 'pdfunlock.admin';
  const root = document.documentElement;

  const COLOR_FIELDS = [
    ['--bg', 'Background'], ['--surface', 'Card'], ['--text', 'Text'], ['--muted', 'Secondary text'],
    ['--line', 'Borders'], ['--accent', 'Button'], ['--accent-text', 'Button text'],
  ];
  const PRESETS = {
    'Ink': { '--bg': '#0b0b0b', '--surface': '#121212', '--text': '#f4f1ea', '--muted': '#9a968e', '--line': '#2a2a2a', '--accent': '#f4f1ea', '--accent-text': '#0b0b0b' },
    'Paper': { '--bg': '#f4f1ea', '--surface': '#fbf9f4', '--text': '#111111', '--muted': '#6e6a62', '--line': '#d9d4c9', '--accent': '#111111', '--accent-text': '#f4f1ea' },
    'Charcoal': { '--bg': '#1a1a1a', '--surface': '#222222', '--text': '#ece8df', '--muted': '#8f8b83', '--line': '#363636', '--accent': '#ece8df', '--accent-text': '#1a1a1a' },
    'Bone': { '--bg': '#e9e4d8', '--surface': '#f1ede3', '--text': '#1c1b19', '--muted': '#76716a', '--line': '#cfc8b8', '--accent': '#1c1b19', '--accent-text': '#e9e4d8' },
  };
  const FONTS = [
    ['Cormorant Garamond', 'serif'], ['Playfair Display', 'serif'], ['EB Garamond', 'serif'], ['Libre Baskerville', 'serif'],
    ['DM Serif Display', 'serif'], ['Fraunces', 'serif'], ['Instrument Serif', 'serif'],
    ['Inter', 'sans-serif'], ['Manrope', 'sans-serif'], ['DM Sans', 'sans-serif'], ['Space Grotesk', 'sans-serif'],
    ['IBM Plex Sans', 'sans-serif'], ['Work Sans', 'sans-serif'], ['Syne', 'sans-serif'],
    ['JetBrains Mono', 'monospace'], ['IBM Plex Mono', 'monospace'],
    ['System UI', 'system'], ['Georgia', 'system-serif'], ['Helvetica', 'system-sans'],
  ];
  const DEFAULTS = {
    vars: { ...PRESETS.Ink },
    headingFont: 'Cormorant Garamond', bodyFont: 'Inter',
    fontSize: 16, headingWeight: 500, tracking: 0, radius: 4, border: 1, width: 520,
  };

  let isAdmin = false;
  try { isAdmin = !!localStorage.getItem(ADMIN_KEY); } catch (_) {}
  let settings = load();

  function load() {
    const { css, savedAt, ...s } = window.savedLook?.() || {}; // defined in index.html
    return { ...DEFAULTS, ...s, vars: { ...DEFAULTS.vars, ...s.vars } };
  }

  function fontStack(name) {
    const known = FONTS.find((f) => f[0] === name);
    const kind = known ? known[1] : 'sans-serif';
    if (kind === 'system') return 'system-ui, -apple-system, "Segoe UI", sans-serif';
    if (kind === 'system-serif') return 'Georgia, "Times New Roman", serif';
    if (kind === 'system-sans') return '"Helvetica Neue", Helvetica, Arial, sans-serif';
    return `"${name}", ${kind === 'serif' ? 'Georgia, serif' : kind === 'monospace' ? 'ui-monospace, monospace' : 'system-ui, sans-serif'}`;
  }
  function isWebFont(name) {
    const known = FONTS.find((f) => f[0] === name);
    return !known || !known[1].startsWith('system');
  }

  function cssVars(s) {
    return {
      ...s.vars,
      '--font-heading': fontStack(s.headingFont),
      '--font-body': fontStack(s.bodyFont),
      '--font-size': s.fontSize + 'px',
      '--heading-weight': String(s.headingWeight),
      '--heading-tracking': s.tracking + 'em',
      '--radius': s.radius + 'px',
      '--border': s.border + 'px',
      '--card-width': s.width + 'px',
    };
  }

  // Show the current settings without saving them.
  function render() {
    const s = settings;
    for (const [k, v] of Object.entries(cssVars(s))) root.style.setProperty(k, v);
    loadFonts([s.headingFont, s.bodyFont]);
    syncControls();
    if (document.activeElement !== codeEl) codeEl.value = JSON.stringify(settings);
  }

  // Show the settings and keep them in this browser, including after logout.
  function apply() {
    render();
    keepLook(look());
    publishMsg.textContent = 'Visitors do not see this change yet.';
  }
  // The resolved CSS vars are stored too so the pre-paint script in index.html can restore them.
  function look() { return { ...settings, css: cssVars(settings), savedAt: Date.now() }; }
  function keepLook(l) { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch (_) {} }

  // One <link> per Google Font. Ask for a weight range; static single-weight fonts reject that, so fall back to the plain family.
  const loadedFonts = new Set();
  function loadFonts(names) {
    for (const name of new Set(names)) {
      if (!isWebFont(name) || loadedFonts.has(name)) continue;
      loadedFonts.add(name);
      const fam = encodeURIComponent(name).replace(/%20/g, '+');
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `https://fonts.googleapis.com/css2?family=${fam}:wght@300;400;500;600;700&display=swap`;
      link.onerror = () => { link.onerror = null; link.href = `https://fonts.googleapis.com/css2?family=${fam}&display=swap`; };
      document.head.appendChild(link);
    }
  }

  // Build controls
  const presetsEl = $('presets');
  for (const [name, p] of Object.entries(PRESETS)) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'preset'; b.dataset.preset = name;
    b.innerHTML = `<span class="swatch" style="background:linear-gradient(135deg, ${p['--bg']} 50%, ${p['--text']} 50%)"></span>${name}`;
    b.addEventListener('click', () => { settings.vars = { ...p }; apply(); });
    presetsEl.appendChild(b);
  }

  const colorsEl = $('colors');
  for (const [v, label] of COLOR_FIELDS) {
    const wrap = document.createElement('label'); wrap.className = 'color';
    const inp = document.createElement('input'); inp.type = 'color'; inp.dataset.var = v;
    inp.addEventListener('input', () => { settings.vars[v] = inp.value; apply(); });
    wrap.append(inp, document.createTextNode(label));
    colorsEl.appendChild(wrap);
  }

  for (const id of ['font-heading', 'font-body']) {
    const sel = $(id);
    for (const [name] of FONTS) { const o = document.createElement('option'); o.value = o.textContent = name; sel.appendChild(o); }
    sel.addEventListener('change', () => { settings[id === 'font-heading' ? 'headingFont' : 'bodyFont'] = sel.value; apply(); });
  }
  $('font-custom-apply').addEventListener('click', () => {
    const name = $('font-custom').value.trim().replace(/[^\w \-]/g, '');
    if (!name) return;
    if ($('custom-heading').checked) settings.headingFont = name;
    if ($('custom-body').checked) settings.bodyFont = name;
    apply();
  });

  const RANGES = [
    ['font-size', 'fontSize', (v) => v + 'px'], ['heading-weight', 'headingWeight', (v) => v],
    ['letter-spacing', 'tracking', (v) => (+v).toFixed(2) + 'em'], ['radius', 'radius', (v) => v + 'px'],
    ['border', 'border', (v) => v + 'px'], ['width', 'width', (v) => v + 'px'],
  ];
  for (const [id, key] of RANGES) {
    $(id).addEventListener('input', (e) => { settings[key] = +e.target.value; apply(); });
  }

  const codeEl = $('settings-code'), codeMsg = $('code-msg');
  $('copy-code').addEventListener('click', () => {
    codeEl.value = JSON.stringify(settings);
    const done = () => { codeMsg.textContent = 'Copied.'; };
    const fallback = () => { codeEl.select(); codeMsg.textContent = 'Selected. Press Ctrl/Cmd+C to copy.'; };
    try { navigator.clipboard.writeText(codeEl.value).then(done, fallback); } catch (_) { fallback(); }
  });
  $('load-code').addEventListener('click', () => {
    try {
      const s = JSON.parse(codeEl.value);
      if (!s || typeof s !== 'object' || !s.vars) throw 0;
      settings = { ...DEFAULTS, ...s, vars: { ...DEFAULTS.vars, ...s.vars } };
      apply(); codeMsg.textContent = 'Loaded.';
    } catch (_) { codeMsg.textContent = 'That code is not valid.'; }
  });

  $('reset').addEventListener('click', () => { settings = structuredClone(DEFAULTS); apply(); });

  /* ---------------- Save for everyone: commits the look to look.js, which GitHub Pages then serves ---------------- */
  const REPO = 'sanyaldips93/pdf-unlock', GH_KEY = 'pdfunlock.githubKey';
  const publishKey = $('publish-key'), publishMsg = $('publish-msg');
  $('publish-key-link').href = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({
    name: 'PDF Unlock look', description: 'Lets the Customise panel save the look for every visitor.',
    target_name: REPO.split('/')[0], contents: 'write', expires_in: '366',
  });

  function savedKey() { try { return localStorage.getItem(GH_KEY) || ''; } catch (_) { return ''; } }
  function setKey(k) {
    try { if (k) localStorage.setItem(GH_KEY, k); else localStorage.removeItem(GH_KEY); } catch (_) {}
    publishKey.value = '';
    $('publish-key-field').hidden = !!k;
  }
  async function github(key, options) {
    const res = await fetch(`https://api.github.com/repos/${REPO}/contents/look.js`, {
      cache: 'no-store', ...options,
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + key },
    });
    if (!res.ok) throw res.status;
    return res.json();
  }
  $('publish-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = publishKey.value.trim() || savedKey();
    if (!key) { publishMsg.textContent = 'Paste a GitHub key first.'; return publishKey.focus(); }
    const btn = $('publish');
    btn.disabled = true; publishMsg.textContent = 'Saving…';
    const l = look();
    try {
      const { sha } = await github(key);
      const bytes = new TextEncoder().encode(`// Written by Save for everyone in the Customise panel.\nwindow.SITE_LOOK = ${JSON.stringify(l)};\n`);
      await github(key, {
        method: 'PUT',
        body: JSON.stringify({ message: 'Update the site look', sha, content: btoa(String.fromCharCode(...bytes)) }),
      });
      setKey(key);
      window.SITE_LOOK = l;
      // Changes made while saving are newer and stay marked as unsaved.
      if (JSON.stringify(cssVars(settings)) === JSON.stringify(l.css)) {
        keepLook(l);
        publishMsg.textContent = 'Saved. Visitors will see it within about 10 minutes.';
      }
    } catch (err) {
      if (err === 401 || err === 403 || err === 404) setKey('');
      publishMsg.textContent = err === 401 ? 'GitHub did not accept that key. It may be wrong or expired.'
        : err === 403 || err === 404 ? `That key cannot change ${REPO}. It needs Contents: Read and write.`
        : err === 409 ? 'Someone else saved at the same time. Try again.'
        : 'Could not reach GitHub. Nothing was saved for visitors.';
    }
    btn.disabled = false;
  });

  function ensureOption(sel, name) {
    if (![...sel.options].some((o) => o.value === name)) {
      const o = document.createElement('option'); o.value = o.textContent = name; sel.appendChild(o);
    }
    sel.value = name;
  }
  function syncControls() {
    colorsEl.querySelectorAll('input').forEach((i) => { i.value = settings.vars[i.dataset.var]; });
    ensureOption($('font-heading'), settings.headingFont);
    ensureOption($('font-body'), settings.bodyFont);
    for (const [id, key, fmt] of RANGES) { $(id).value = settings[key]; $(id + '-out').textContent = fmt(settings[key]); }
    presetsEl.querySelectorAll('.preset').forEach((b) => {
      const p = PRESETS[b.dataset.preset];
      b.setAttribute('aria-pressed', String(Object.keys(p).every((k) => p[k].toLowerCase() === String(settings.vars[k]).toLowerCase())));
    });
  }

  // Drawer
  const drawer = $('settings'), scrim = $('scrim'), opener = $('open-settings');
  function openDrawer(open) {
    drawer.hidden = scrim.hidden = !open;
    opener.setAttribute('aria-expanded', String(open));
    if (open) $('close-settings').focus(); else opener.focus();
  }
  opener.addEventListener('click', () => openDrawer(true));
  $('close-settings').addEventListener('click', () => openDrawer(false));
  scrim.addEventListener('click', () => openDrawer(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden) openDrawer(false); });

  // Admin
  const adminDialog = $('admin-dialog'), adminPw = $('admin-password'), adminMsg = $('admin-msg');
  function setAdmin(on) {
    isAdmin = on;
    try { if (on) localStorage.setItem(ADMIN_KEY, '1'); else localStorage.removeItem(ADMIN_KEY); } catch (_) {}
    if (!on) setKey(''); // the admin password is public, so never leave the key behind
    settings = load();
    syncAdminBar();
    render();
  }
  function syncAdminBar() { $('admin-bar').hidden = !isAdmin; $('admin-login').hidden = isAdmin; }
  // #admin on the address also opens the login screen.
  function checkAdminLink() {
    if (location.hash !== '#admin') return;
    history.replaceState(null, '', location.pathname + location.search); // so the link works again next time
    if (isAdmin) return openDrawer(true);
    if (!adminDialog.open) adminDialog.showModal();
  }
  $('admin-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (adminPw.value !== ADMIN_PASSWORD) {
      adminMsg.textContent = 'Wrong password.';
      return adminPw.select();
    }
    adminDialog.close();
    setAdmin(true);
    openDrawer(true);
  });
  $('admin-cancel').addEventListener('click', () => adminDialog.close());
  adminDialog.addEventListener('close', () => { adminPw.value = adminMsg.textContent = ''; });
  $('admin-signout').addEventListener('click', () => { setAdmin(false); $('admin-login').focus(); });
  $('admin-login').addEventListener('click', () => adminDialog.showModal());
  window.addEventListener('hashchange', checkAdminLink);

  setKey(savedKey());
  syncAdminBar();
  render();
  checkAdminLink();
})();
