(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // Everything runs in the visitor's memory, several copies of the file at once, so big files can crash the tab.
  const MAX_FILE_MB = 50;

  // Percentage the user may take off a PDF. At 50 the result is never smaller than half the original.
  const REDUCE = { min: 5, max: 50, initial: 30 };

  // Opens Customise: press Log in (top right) and enter this. It only hides the panel;
  // this file is public, so never put a real password here.
  const ADMIN_PASSWORD = 'ink-and-paper-47';

  /* ---------------- Shared tool panel: file picker, worker run, status ---------------- */
  // `prefix` selects the elements: '' for Unlock, 'reduce-' for Reduce.
  // `options()` is sent to the worker with the file; `describe(result, file)` returns { suffix, note } on success.
  // `multiple` collects several files in the `list` element, where they can be reordered; the size limit covers them all.
  // It needs at least `min` files. `kind` says which files are accepted; `thumbnails` shows each one in the list.
  // `check()` returns a message when the form is not ready to run. `describe` may also return `ext` when the result is not a PDF.
  // `name` is how other panels refer to this one while it runs: only one job runs at a time.
  let running = null;
  const PDF = { matches: (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf', one: 'PDF file', many: 'PDFs' };
  const IMAGE = { matches: (f) => /\.(jpe?g|png)$/i.test(f.name) || /^image\/(jpeg|png)$/.test(f.type), one: 'JPG or PNG image', many: 'images' };
  const OFFICE = { matches: (f) => /\.(docx?|xlsx?|pptx?)$/i.test(f.name), one: 'Word, Excel or PowerPoint file' };
  function createPanel({ name: jobName, prefix, button, workerUrl, busyText, kind = PDF, multiple = false, min = multiple ? 2 : 1, thumbnails = false, onFile, check, options = () => ({}), describe }) {
    const el = (id) => $(prefix + id);
    const fileInput = el('file'), drop = el('drop'), status = el('status');
    let files = [], downloadUrl = null, busy = false;
    const emptyHint = multiple ? `or drop them here · up to ${MAX_FILE_MB} MB in total` : `or drop it here · up to ${MAX_FILE_MB} MB`;
    el('drop-sub').textContent = emptyHint;

    function setFile(f) {
      if (!f || busy) return;
      if (!kind.matches(f)) return showStatus('error', `That is not a ${kind.one}.`);
      if (f.size > MAX_FILE_MB * 1048576) {
        return showStatus('error', `That file is over the ${MAX_FILE_MB} MB limit. Choose a smaller one.`);
      }
      files = [f];
      el('drop-title').textContent = f.name;
      el('drop-sub').textContent = formatSize(f.size) + ' · click to change';
      drop.classList.add('has-file');
      button.disabled = false;
      clearStatus();
      onFile?.(f);
    }

    function addFiles(added) {
      if (!added.length || busy) return;
      const other = added.find((f) => !kind.matches(f));
      if (other) return showStatus('error', `“${other.name}” is not a ${kind.one}. Nothing was added.`);
      const total = totalSize([...files, ...added]);
      if (total > MAX_FILE_MB * 1048576) {
        return showStatus('error', `That would make ${formatSize(total)} in total, over the ${MAX_FILE_MB} MB limit. Nothing was added.`);
      }
      files.push(...added);
      clearStatus();
      renderList();
    }

    function renderList() {
      el('list').replaceChildren(...files.map((f, i) => {
        const li = document.createElement('li');
        const name = document.createElement('span'); name.className = 'file-name'; name.textContent = f.name;
        const size = document.createElement('span'); size.className = 'muted small-text'; size.textContent = formatSize(f.size);
        const text = document.createElement('div'); text.append(name, size);
        const act = (symbol, label, disabled, onClick) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'icon'; b.textContent = symbol; b.disabled = disabled || busy;
          b.setAttribute('aria-label', `${label} ${f.name}, ${i + 1} of ${files.length}`);
          b.addEventListener('click', onClick);
          return b;
        };
        if (thumbnails) li.append(thumbnail(f));
        li.append(text,
          act('↑', 'Move up', i === 0, () => move(i, i - 1)),
          act('↓', 'Move down', i === files.length - 1, () => move(i, i + 1)),
          act('✕', 'Remove', false, () => remove(i)));
        return li;
      }));
      el('list').hidden = !files.length;
      el('drop-title').textContent = `${files.length ? 'Add more' : 'Choose'} ${kind.many}`;
      el('drop-sub').textContent = files.length
        ? `${files.length} ${files.length === 1 ? 'file' : 'files'} · ${formatSize(totalSize(files))} of ${MAX_FILE_MB} MB`
        : emptyHint;
      button.disabled = busy || files.length < min;
    }
    // Redrawing the list drops keyboard focus, so both put it back.
    function move(from, to) {
      files.splice(to, 0, ...files.splice(from, 1));
      clearStatus();
      renderList();
      const [up, down] = el('list').children[to].querySelectorAll('button');
      const same = to < from ? up : down;
      (same.disabled ? (same === up ? down : up) : same).focus();
    }
    function remove(i) {
      files.splice(i, 1);
      clearStatus();
      renderList();
      (el('list').children[Math.min(i, files.length - 1)]?.lastChild || fileInput).focus();
    }

    const take = multiple ? (list) => addFiles([...list]) : (list) => setFile(list[0]);
    fileInput.addEventListener('change', () => {
      take(fileInput.files);
      if (multiple) fileInput.value = ''; // so a removed file can be chosen again
    });
    ['dragenter', 'dragover'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (ev) => { ev.preventDefault(); take(ev.dataTransfer.files); });

    el('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (files.length < min || busy) return;
      const problem = check?.();
      if (problem) return showStatus('error', problem);
      if (running) return showStatus('error', `${running} is still running. Wait for it to finish, or cancel it first.`);
      running = jobName;
      setBusy(true);

      let worker, result, cancel;
      const cancelled = new Promise((resolve) => { cancel = () => resolve({ cancelled: true }); });
      showStatus('busy', busyText, null, cancel);
      try {
        const read = await Promise.race([Promise.all(files.map((f) => f.arrayBuffer())), cancelled]);
        result = read.cancelled ? read : await new Promise((resolve) => {
          cancelled.then(resolve);
          worker = new Worker(workerUrl);
          worker.onmessage = (ev) => {
            if (ev.data.progress) status.querySelector('.msg').textContent = ev.data.progress;
            else resolve(ev.data);
          };
          worker.onerror = (ev) => resolve({ ok: false, message: 'The PDF engine failed to start. ' + (ev.message || '') });
          const input = multiple ? { files: read.map((bytes, i) => ({ name: files[i].name, bytes })) } : { bytes: read[0] };
          worker.postMessage({ ...input, ...options() }, read);
        });
      } catch (_) {
        result = { ok: false, message: multiple ? 'One of these files could not be read. Remove them and choose them again.' : 'This file could not be read. Choose it again.' };
      }
      worker?.terminate(); // kill the process whatever the outcome

      running = null;
      setBusy(false);
      if (result.cancelled) {
        showStatus('cancelled', 'Cancelled. No file was made.');
        return button.focus({ preventScroll: true }); // the Cancel button that had focus is gone
      }
      if (!result.ok) return showStatus('error', result.message);

      const { suffix, note, ext = '.pdf' } = describe(result, files[0]);
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      downloadUrl = URL.createObjectURL(new Blob([result.bytes], { type: ext === '.zip' ? 'application/zip' : 'application/pdf' }));
      const name = files[0].name.replace(/\.(pdf|jpe?g|png|docx?|xlsx?|pptx?)$/i, '') + suffix + ext;
      showStatus('ok', note, { href: downloadUrl, name });
      triggerDownload(downloadUrl, name);
    });

    function setBusy(on) {
      busy = on; button.disabled = fileInput.disabled = on;
      if (multiple) renderList(); // its buttons follow `busy`
    }
    function showStatus(kind, msg, dl, onCancel) {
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
      if (onCancel) {
        const c = document.createElement('button');
        c.type = 'button'; c.className = 'ghost small'; c.textContent = 'Cancel';
        c.addEventListener('click', onCancel);
        status.appendChild(c);
      }
    }
    function clearStatus() { status.hidden = true; status.innerHTML = ''; }
  }

  // One picture per file, kept while the list is redrawn so it does not flicker.
  const thumbnailOf = new WeakMap();
  function thumbnail(f) {
    if (!thumbnailOf.has(f)) {
      const img = document.createElement('img');
      img.className = 'thumb'; img.alt = ''; img.decoding = 'async';
      const url = URL.createObjectURL(f);
      img.onload = () => URL.revokeObjectURL(url);
      img.onerror = () => { URL.revokeObjectURL(url); img.style.visibility = 'hidden'; }; // not really an image: the worker says so
      img.src = url;
      thumbnailOf.set(f, img);
    }
    return thumbnailOf.get(f);
  }

  // Stop the browser opening a file dropped outside the box.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  function triggerDownload(href, name) {
    const a = document.createElement('a');
    a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function formatSize(b) { return b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB'; }

  function totalSize(files) { return files.reduce((total, f) => total + f.size, 0); }

  /* ---------------- Unlock ---------------- */
  const pw = $('password');
  createPanel({
    name: 'Unlock', prefix: '', button: $('unlock'), workerUrl: 'worker.js', busyText: 'Unlocking…',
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
    name: 'Reduce size', prefix: 'reduce-', button: $('reduce'), workerUrl: 'reduce-worker.js', busyText: 'Reducing…',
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

  /* ---------------- Merge ---------------- */
  createPanel({
    name: 'Merge', prefix: 'merge-', button: $('merge'), workerUrl: 'merge-worker.js', busyText: 'Checking the PDFs…',
    multiple: true,
    describe: (result) => ({
      suffix: '-merged',
      note: `Merged into one PDF, ${formatSize(result.bytes.byteLength)}.`
        + (result.restricted ? ' Printing and editing restrictions were removed.' : ''),
    }),
  });

  /* ---------------- Split ---------------- */
  const splitPages = $('split-pages');
  let splitFile = null;

  // '1-3, 5, 8-' becomes [{ from: 1, to: 3 }, { from: 5, to: 5 }, { from: 8, to: null }]; null means the last page.
  // An empty box is an empty list: every page on its own. Throws a message for anything else.
  function parseRanges(text) {
    return text.split(/[,;]/).map((part) => part.trim()).filter(Boolean).map((part) => {
      const m = part.match(/^(\d{1,6})(?:\s*([-–—])\s*(\d{1,6})?)?$/);
      if (!m) throw `“${part}” is not a page or a range. Write pages like 1-3, 5, 8-10.`;
      const from = +m[1], to = m[3] ? +m[3] : m[2] ? null : from;
      if (from === 0 || to === 0) throw 'Pages are counted from 1.';
      if (to !== null && to < from) throw `“${part}” runs backwards. Put the smaller page first.`;
      return { from, to };
    });
  }
  const checkRanges = () => { try { parseRanges(splitPages.value); } catch (message) { return message; } };
  splitPages.addEventListener('input', () => {
    const problem = checkRanges();
    const count = problem ? 0 : parseRanges(splitPages.value).length;
    $('split-hint').textContent = problem
      || (count ? `Makes ${count} ${count === 1 ? 'PDF' : 'PDFs, one for each part between commas'}.` : 'Leave empty to make every page its own PDF.');
  });

  createPanel({
    name: 'Split', prefix: 'split-', button: $('split'), workerUrl: 'split-worker.js', busyText: 'Checking the PDF…',
    onFile: (f) => { splitFile = f; },
    check: checkRanges,
    options: () => ({ ranges: parseRanges(splitPages.value), name: splitFile.name.replace(/\.pdf$/i, '') }),
    describe: (result) => ({
      suffix: result.suffix,
      ext: result.count > 1 ? '.zip' : '.pdf',
      note: (result.count > 1 ? `Split into ${result.count} PDFs, in one ZIP file, ` : 'Made one PDF, ')
        + `${formatSize(result.bytes.byteLength)}.`
        + (result.restricted ? ' Printing and editing restrictions were removed.' : ''),
    }),
  });

  /* ---------------- Images to PDF ---------------- */
  createPanel({
    name: 'Images to PDF', prefix: 'images-', button: $('images'), workerUrl: 'images-worker.js', busyText: 'Reading the images…',
    kind: IMAGE, multiple: true, min: 1, thumbnails: true,
    describe: (result) => ({
      suffix: '',
      note: `Made a PDF with ${result.pages} ${result.pages === 1 ? 'page' : 'pages'}, ${formatSize(result.bytes.byteLength)}.`,
    }),
  });

  /* ---------------- Word, Excel and PowerPoint to PDF ---------------- */
  createPanel({
    name: 'Office to PDF', prefix: 'office-', button: $('office'), workerUrl: 'office-worker.js', busyText: 'Reading the file…',
    kind: OFFICE,
    describe: ({ bytes, dropped, uncalculated, legacy }) => {
      let note = `Made a PDF, ${formatSize(bytes.byteLength)}.`;
      if (dropped.length) note += ` Something is missing from it: ${dropped.join(', and ')}.`;
      if (uncalculated) note += ' Some formulas have no saved result, so those cells are blank. Open the file in Excel, save it and try again.';
      if (legacy) note += ' This is an older file type, so check how it looks. Saving it as .docx, .xlsx or .pptx first can help.';
      return { suffix: '', note };
    },
  });

  /* ---------------- Pages ---------------- */
  // To add an action: a data-page block and a link in the matching group on the home page, both in index.html.
  const pages = [...document.querySelectorAll('[data-page]')];
  const siteTitle = document.title;

  // Each action's icon plays its animation (style.css) once when the list opens, one after another, and on hover or focus.
  const icons = [...document.querySelectorAll('.action-icon')];
  function play(icon, wait = 0) {
    if (icon.classList.contains('play')) return;
    icon.style.setProperty('--wait', wait + 's');
    icon.classList.add('play');
    Promise.allSettled(icon.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => icon.classList.remove('play'));
  }
  function playIcons() { icons.forEach((icon, i) => play(icon, 0.3 + i * 0.12)); }
  for (const icon of icons) for (const event of ['pointerenter', 'focus']) icon.parentElement.addEventListener(event, () => play(icon));

  function showPage() {
    const name = location.hash.replace(/^#\/?/, '');
    const page = pages.find((p) => p.dataset.page === name) || pages[0]; // unknown address: the list
    for (const p of pages) p.hidden = p !== page;
    const heading = page.querySelector('h1');
    if (page === pages[0]) playIcons();
    document.title = page === pages[0] ? siteTitle : `${heading.textContent} · ${siteTitle}`;
    return heading;
  }
  window.addEventListener('hashchange', () => {
    const heading = showPage();
    window.scrollTo(0, 0);
    heading.focus({ preventScroll: true }); // so screen readers announce the new page
  });
  showPage();

  /* ---------------- Appearance settings ---------------- */
  const KEY = 'pdfunlock.look', THEME_KEY = 'pdfunlock.theme', ADMIN_KEY = 'pdfunlock.admin';
  const root = document.documentElement;

  const COLOR_FIELDS = [
    ['--bg', 'Background'], ['--surface', 'Card'], ['--text', 'Text'], ['--muted', 'Secondary text'],
    ['--line', 'Borders'], ['--accent', 'Button'], ['--accent-text', 'Button text'],
  ];
  const PRESETS = {
    'Default': {}, // the colours in style.css
    'Ink': { '--bg': '#0b0b0b', '--surface': '#121212', '--text': '#f4f1ea', '--muted': '#9a968e', '--line': '#2a2a2a', '--accent': '#f4f1ea', '--accent-text': '#0b0b0b' },
    'Paper': { '--bg': '#f4f1ea', '--surface': '#fbf9f4', '--text': '#111111', '--muted': '#6e6a62', '--line': '#d9d4c9', '--accent': '#111111', '--accent-text': '#f4f1ea' },
    'Charcoal': { '--bg': '#1a1a1a', '--surface': '#222222', '--text': '#ece8df', '--muted': '#8f8b83', '--line': '#363636', '--accent': '#ece8df', '--accent-text': '#1a1a1a' },
    'Bone': { '--bg': '#e9e4d8', '--surface': '#f1ede3', '--text': '#1c1b19', '--muted': '#76716a', '--line': '#cfc8b8', '--accent': '#1c1b19', '--accent-text': '#e9e4d8' },
  };
  const FONTS = [
    ['Cormorant Garamond', 'serif'], ['Playfair Display', 'serif'], ['EB Garamond', 'serif'], ['Libre Baskerville', 'serif'],
    ['DM Serif Display', 'serif'], ['Fraunces', 'serif'], ['Instrument Serif', 'serif'],
    ['Figtree', 'sans-serif'], ['Inter', 'sans-serif'], ['Manrope', 'sans-serif'], ['DM Sans', 'sans-serif'], ['Space Grotesk', 'sans-serif'],
    ['IBM Plex Sans', 'sans-serif'], ['Work Sans', 'sans-serif'], ['Syne', 'sans-serif'],
    ['JetBrains Mono', 'monospace'], ['IBM Plex Mono', 'monospace'],
    ['System UI', 'system'], ['Georgia', 'system-serif'], ['Helvetica', 'system-sans'],
  ];
  const DEFAULTS = {
    vars: { light: {}, dark: {} }, // colours changed from the ones in style.css, kept apart for each theme
    headingFont: 'Figtree', bodyFont: 'Figtree',
    fontSize: 16, headingWeight: 700, tracking: -0.02, radius: 12, border: 1, width: 560,
  };

  let isAdmin = false;
  try { isAdmin = !!localStorage.getItem(ADMIN_KEY); } catch (_) {}
  // Only an admin sees a saved look; everyone else gets the default.
  let settings = isAdmin ? load() : structuredClone(DEFAULTS);

  // Settings codes copied before there were two themes hold one set of colours; it is used for both.
  function withDefaults({ css, ...s }) {
    const vars = s.vars || {};
    const { light, dark } = vars['--bg'] ? { light: vars, dark: vars } : vars;
    return { ...DEFAULTS, ...s, vars: { light: { ...light }, dark: { ...dark } } };
  }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s) return withDefaults(s);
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
    const css = {
      '--font-heading': fontStack(s.headingFont),
      '--font-body': fontStack(s.bodyFont),
      '--font-size': s.fontSize + 'px',
      '--heading-weight': String(s.headingWeight),
      '--heading-tracking': s.tracking + 'em',
      '--radius': s.radius + 'px',
      '--border': s.border + 'px',
      '--card-width': s.width + 'px',
    };
    for (const [k, v] of Object.entries(css)) root.style.setProperty(k, v);
    for (const [k] of COLOR_FIELDS) root.style.setProperty(k, s.vars[theme()][k] || ''); // empty: back to style.css
    loadFonts([s.headingFont, s.bodyFont]);
    // Also persist the resolved CSS vars so the pre-paint script in index.html can restore them.
    if (isAdmin) try { localStorage.setItem(KEY, JSON.stringify({ ...s, css })); } catch (_) {}
    syncControls();
    if (document.activeElement !== codeEl) codeEl.value = JSON.stringify(settings);
  }

  // Light or dark. index.html sets it before first paint; it follows the device until the visitor presses the button.
  function theme() { return root.dataset.theme; }
  function setTheme(name) {
    root.dataset.theme = name;
    $('theme-toggle').setAttribute('aria-pressed', String(name === 'dark'));
    apply();
  }
  $('theme-toggle').addEventListener('click', () => {
    setTheme(theme() === 'dark' ? 'light' : 'dark');
    try { localStorage.setItem(THEME_KEY, theme()); } catch (_) {}
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    let chosen = null;
    try { chosen = localStorage.getItem(THEME_KEY); } catch (_) {}
    if (!chosen) setTheme(e.matches ? 'dark' : 'light');
  });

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
    b.innerHTML = `<span class="swatch" style="background:linear-gradient(135deg, ${p['--bg'] || '#f8f5ee'} 50%, ${p['--text'] || '#17171c'} 50%)"></span>${name}`;
    b.addEventListener('click', () => { settings.vars[theme()] = { ...p }; apply(); });
    presetsEl.appendChild(b);
  }

  const colorsEl = $('colors');
  for (const [v, label] of COLOR_FIELDS) {
    const wrap = document.createElement('label'); wrap.className = 'color';
    const inp = document.createElement('input'); inp.type = 'color'; inp.dataset.var = v;
    inp.addEventListener('input', () => { settings.vars[theme()][v] = inp.value; apply(); });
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
      settings = withDefaults(s);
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
    const own = settings.vars[theme()], shown = getComputedStyle(root);
    colorsEl.querySelectorAll('input').forEach((i) => { i.value = shown.getPropertyValue(i.dataset.var).trim(); });
    $('colors-theme').textContent = theme();
    ensureOption($('font-heading'), settings.headingFont);
    ensureOption($('font-body'), settings.bodyFont);
    for (const [id, key, fmt] of RANGES) { $(id).value = settings[key]; $(id + '-out').textContent = fmt(settings[key]); }
    presetsEl.querySelectorAll('.preset').forEach((b) => {
      const p = PRESETS[b.dataset.preset];
      b.setAttribute('aria-pressed', String(COLOR_FIELDS.every(([k]) => (p[k] || '').toLowerCase() === (own[k] || '').toLowerCase())));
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
    settings = on ? load() : structuredClone(DEFAULTS);
    syncAdminBar();
    apply();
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

  syncAdminBar();
  setTheme(theme());
  checkAdminLink();
})();
