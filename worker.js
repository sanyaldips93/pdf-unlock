/* Runs qpdf (WASM) off the main thread. The PDF never leaves this browser tab. */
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

self.onmessage = async ({ data }) => {
  const { bytes, password } = data;
  const input = new Uint8Array(bytes);
  try {
    // 1) Probe: 0 = needs open password, 2 = not encrypted, 3 = encrypted, no open password.
    const probe = await qpdf(['--requires-password', '/in.pdf'], input);

    if (probe.code === 2 && !/invalid password/i.test(probe.stderr)) {
      if (probe.stderr.trim()) return fail('damaged', 'This file could not be read as a PDF.');
      return fail('not-encrypted', 'This PDF is not locked. Nothing to unlock.');
    }

    let args;
    if (probe.code === 3) {
      // Owner/permissions password only: removable without any password.
      args = ['--decrypt', '/in.pdf', '/out.pdf'];
    } else if (probe.code === 0 || /invalid password/i.test(probe.stderr)) {
      if (!password) return fail('need-password', 'This PDF needs a password to open. Process stopped.');
      args = ['--password=' + password, '--decrypt', '/in.pdf', '/out.pdf'];
    } else {
      return fail('damaged', 'This file could not be read as a PDF.');
    }

    const res = await qpdf(args, input);
    if (/invalid password/i.test(res.stderr)) {
      return fail('wrong-password', 'Wrong password. Process stopped.');
    }
    // qpdf exit 3 = success with warnings.
    if ((res.code !== 0 && res.code !== 3) || !res.output) {
      return fail('error', 'Could not unlock this PDF.');
    }
    const out = res.output;
    self.postMessage({ ok: true, ownerOnly: probe.code === 3, bytes: out.buffer }, [out.buffer]);
  } catch (e) {
    fail('error', 'Could not unlock this PDF: ' + (e?.message || e));
  }
};

function fail(kind, message) {
  self.postMessage({ ok: false, kind, message });
}
