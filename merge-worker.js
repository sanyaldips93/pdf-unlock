/* Merge worker. The PDFs never leave this browser tab. */
importScripts('qpdf-run.js'); // defines qpdf() and fail()

self.onmessage = async ({ data }) => {
  try {
    await merge(data.files);
  } catch (e) {
    fail('error', 'Could not merge these PDFs: ' + (e?.message || e));
  }
};

// files: [{ name, bytes }] in the order they should appear.
async function merge(files) {
  const inputs = {};
  let restricted = false;
  for (const [i, { name, bytes }] of files.entries()) {
    const input = new Uint8Array(bytes);
    // 0 = needs open password, 2 = not encrypted, 3 = encrypted, no open password.
    const probe = await qpdf(['--requires-password', '/in.pdf'], input);
    if (probe.code === 0 || /invalid password/i.test(probe.stderr)) {
      return fail('locked', `“${name}” needs a password to open. Unlock it first, then merge the unlocked copy.`);
    }
    // Warnings alone mean qpdf coped with a slightly broken file; any other line is an error.
    const broken = probe.stderr.split('\n').some((line) => line.trim() && !line.startsWith('WARNING'));
    if (probe.code !== 3 && (probe.code !== 2 || broken)) {
      return fail('damaged', `“${name}” could not be read as a PDF.`);
    }
    restricted ||= probe.code === 3;
    inputs[`/${i}.pdf`] = input;
  }

  self.postMessage({ progress: `Merging ${files.length} PDFs…` });
  // Starting from --empty keeps the first file's restrictions off the result.
  // This qpdf build needs an explicit page range (1-z = all pages) after each file.
  const pages = Object.keys(inputs).flatMap((path) => [path, '1-z']);
  const res = await qpdf(['--empty', '--object-streams=generate', '--pages', ...pages, '--', '/out.pdf'], inputs);
  // qpdf exit 3 = success with warnings.
  if ((res.code !== 0 && res.code !== 3) || !res.output) {
    return fail('error', 'Could not merge these PDFs.');
  }
  self.postMessage({ ok: true, restricted, bytes: res.output.buffer }, [res.output.buffer]);
}
