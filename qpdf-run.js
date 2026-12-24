/* Shared by both workers: runs qpdf (WASM) off the main thread. */
importScripts('vendor/qpdf.js'); // defines global `Module` factory

// This qpdf build only honours locateFile; the browser HTTP cache serves repeat loads.
const WASM_URL = new URL('vendor/qpdf.wasm', self.location.href).href;

// Each qpdf call gets a fresh module instance: emscripten main() is not re-entrant.
async function qpdf(args, input) {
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
  m.FS.writeFile('/in.pdf', input);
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
