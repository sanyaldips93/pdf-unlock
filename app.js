(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  /* ---------------- Unlock ---------------- */
  const form = $('form'), fileInput = $('file'), drop = $('drop');
  const pw = $('password'), btn = $('unlock'), status = $('status');
  let file = null, downloadUrl = null, busy = false;

  function setFile(f) {
    if (!f) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') {
      return showStatus('error', 'That is not a PDF file.');
    }
    file = f;
    $('drop-title').textContent = f.name;
    $('drop-sub').textContent = formatSize(f.size) + ' · click to change';
    drop.classList.add('has-file');
    btn.disabled = false;
    clearStatus();
  }

  fileInput.addEventListener('change', () => setFile(fileInput.files[0]));
  ['dragenter', 'dragover'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (ev) => { ev.preventDefault(); setFile(ev.dataTransfer.files[0]); });
  // Stop the browser opening a PDF dropped outside the box.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  $('toggle-pw').addEventListener('click', (e) => {
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Hide' : 'Show';
    e.currentTarget.setAttribute('aria-pressed', String(show));
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!file || busy) return;
    busy = true; btn.disabled = true;
    showStatus('busy', 'Unlocking…');

    const bytes = await file.arrayBuffer();
    const worker = new Worker('worker.js');
    const result = await new Promise((resolve) => {
      worker.onmessage = (ev) => resolve(ev.data);
      worker.onerror = (ev) => resolve({ ok: false, message: 'The PDF engine failed to start. ' + (ev.message || '') });
      worker.postMessage({ bytes, password: pw.value }, [bytes]);
    });
    worker.terminate(); // kill the process whatever the outcome

    busy = false; btn.disabled = false;
    if (!result.ok) return showStatus('error', result.message);

    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = URL.createObjectURL(new Blob([result.bytes], { type: 'application/pdf' }));
    const name = file.name.replace(/\.pdf$/i, '') + '-unlocked.pdf';
    const note = result.ownerOnly ? 'Unlocked. This PDF only had editing/printing restrictions, so no password was needed.' : 'Unlocked.';
    showStatus('ok', note, { href: downloadUrl, name });
    triggerDownload(downloadUrl, name);
  });

  function triggerDownload(href, name) {
    const a = document.createElement('a');
    a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }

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
  function formatSize(b) { return b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB'; }

  /* ---------------- Appearance settings ---------------- */
  const KEY = 'pdfunlock.settings';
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

  let settings = load();

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s) { delete s.css; return { ...DEFAULTS, ...s, vars: { ...DEFAULTS.vars, ...(s.vars || {}) } }; }
    } catch (_) {}
    return structuredClone(DEFAULTS);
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

  function apply() {
    const s = settings;
    const vars = {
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
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    loadFonts([s.headingFont, s.bodyFont]);
    // Also persist the resolved CSS vars so the pre-paint script in index.html can restore them.
    try { localStorage.setItem(KEY, JSON.stringify({ ...s, css: vars })); } catch (_) {}
    syncControls();
    if (document.activeElement !== codeEl) codeEl.value = JSON.stringify(settings);
  }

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

  apply();
})();
