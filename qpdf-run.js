/* Shared by all workers: runs qpdf (WASM) off the main thread. */
importScripts('vendor/qpdf.js'); // defines global `Module` factory

// This qpdf build only honours locateFile; the browser HTTP cache serves repeat loads.
const WASM_URL = new URL('vendor/qpdf.wasm', self.location.href).href;

// Each qpdf call gets a fresh module instance: emscripten main() is not re-entrant.
// `inputs` is the bytes of /in.pdf, or an object of { path: bytes } when there are several files.
// `output` is /out.pdf; `split` is the /out-1.pdf, /out-2.pdf… that --split-pages writes, in page order.
async function qpdf(args, inputs) {
  const files = inputs instanceof Uint8Array ? { '/in.pdf': inputs } : inputs;
  let stdout = '', stderr = '';
  // This build has no print hooks: it binds console.log/error when the instance is created.
  const origErr = console.error, origLog = console.log;
  console.error = (...a) => { stderr += a.join(' ') + '\n'; };
  console.log = (...a) => { stdout += a.join(' ') + '\n'; };
  let m;
  try {
    m = await Module({
      locateFile: () => WASM_URL,
      noInitialRun: true,
    });
  } finally {
    console.error = origErr; console.log = origLog;
  }
  for (const [path, bytes] of Object.entries(files)) m.FS.writeFile(path, bytes);
  let code;
  try {
    code = m.callMain(args);
  } catch (e) {
    code = typeof e?.status === 'number' ? e.status : -1;
    if (code === -1) stderr += String(e?.message || e);
  }
  let output = null;
  try { output = m.FS.readFile('/out.pdf'); } catch (_) {}
  // qpdf pads the numbers with zeros, so sorting by name is page order.
  const split = m.FS.readdir('/').filter((f) => /^out-\d+\.pdf$/.test(f)).sort().map((f) => m.FS.readFile('/' + f));
  return { code, stdout, stderr, output, split };
}

// Says whether a PDF can be read without a password: 'open', 'restricted' (only printing or editing is limited),
// 'locked' (needs a password to open) or 'damaged'.
async function checkPdf(input) {
  // 0 = needs open password, 2 = not encrypted, 3 = encrypted, no open password.
  const probe = await qpdf(['--requires-password', '/in.pdf'], input);
  if (probe.code === 0 || /invalid password/i.test(probe.stderr)) return 'locked';
  if (probe.code === 3) return 'restricted';
  // Warnings alone mean qpdf coped with a slightly broken file; any other line is an error.
  const broken = probe.stderr.split('\n').some((line) => line.trim() && !line.startsWith('WARNING'));
  return probe.code === 2 && !broken ? 'open' : 'damaged';
}

function fail(kind, message) {
  self.postMessage({ ok: false, kind, message });
}
