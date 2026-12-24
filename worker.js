/* Unlock worker. The PDF never leaves this browser tab. */
importScripts('qpdf-run.js'); // defines qpdf() and fail()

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
