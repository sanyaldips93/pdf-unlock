/* Shared by all workers: runs qpdf (WASM) off the main thread. */
importScripts('vendor/qpdf.js'); // defines global `Module` factory

// This qpdf build only honours locateFile; the browser HTTP cache serves repeat loads.
const WASM_URL = new URL('vendor/qpdf.wasm', self.location.href).href;

// Each qpdf call gets a fresh module instance: emscripten main() is not re-entrant.
// `inputs` is the bytes of /in.pdf, or an object of { path: bytes } when there are several files.
async function qpdf(args, inputs) {
  const files = inputs instanceof Uint8Array ? { '/in.pdf': inputs } : inputs;
  let stderr = '';
  // This build has no print hooks: it binds console.log/error when the instance is created.
  const origErr = console.error, origLog = console.log;
  console.error = (...a) => { stderr += a.join(' ') + '\n'; };
  console.log = () => {};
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
  return { code, stderr, output };
}

function fail(kind, message) {
  self.postMessage({ ok: false, kind, message });
}
