/* Merge worker. The PDFs never leave this browser tab. */
importScripts('qpdf-run.js'); // defines qpdf(), checkPdf() and fail()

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
    const state = await checkPdf(input);
    if (state === 'locked') return fail('locked', `“${name}” needs a password to open. Unlock it first, then merge the unlocked copy.`);
    if (state === 'damaged') return fail('damaged', `“${name}” could not be read as a PDF.`);
    restricted ||= state === 'restricted';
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
