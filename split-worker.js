/* Split worker. The PDF never leaves this browser tab. */
importScripts('qpdf-run.js'); // defines qpdf(), checkPdf() and fail()

// Pictures and fonts shared by many pages are copied into every part, so the parts can add up to far more than the file.
const MAX_OUTPUT_MB = 500;
// Roughly how much one qpdf run may write when every page is split off.
const RUN_MB = 50;
// A plain ZIP cannot list more files than this.
const MAX_PARTS = 65535;

self.onmessage = async ({ data }) => {
  try {
    await split(data);
  } catch (e) {
    fail('error', 'Could not split this PDF: ' + (e?.message || e));
  }
};

// ranges: [{ from, to }], `to` null for the last page; an empty list means every page on its own.
async function split({ bytes, ranges, name }) {
  const input = new Uint8Array(bytes);
  const state = await checkPdf(input);
  if (state === 'locked') return fail('locked', 'This PDF needs a password to open. Unlock it first, then split the unlocked copy.');
  if (state === 'damaged') return fail('damaged', 'This file could not be read as a PDF.');

  const total = parseInt((await qpdf(['--show-npages', '/in.pdf'], input)).stdout, 10);
  if (!total) return fail('damaged', 'This file could not be read as a PDF.');
  const wrong = ranges.find((r) => Math.max(r.from, r.to ?? 0) > total);
  if (wrong) {
    const pages = total === 1 ? 'only 1 page' : `${total} pages`;
    return fail('range', `This PDF has ${pages}, so there is no page ${Math.max(wrong.from, wrong.to ?? 0)}.`);
  }
  if (!ranges.length && total === 1) return fail('range', 'This PDF has only one page, so there is nothing to split.');

  // Numbers are padded so the parts sort in page order.
  const pad = (n) => String(n).padStart(String(total).length, '0');
  const suffixOf = (from, to) => (from === to ? `-page-${pad(from)}` : `-pages-${pad(from)}-${pad(to)}`);
  // The same range written twice makes one part.
  const wanted = new Map(ranges.map(({ from, to }) => [suffixOf(from, to ?? total), `${from}-${to ?? total}`]));
  if ((wanted.size || total) > MAX_PARTS) return fail('range', `That would make more than ${MAX_PARTS} PDFs. List the pages you need instead.`);

  const parts = []; // [{ name, bytes }]
  let size = 0;
  const add = (suffix, part) => {
    parts.push({ name: `${name}${suffix}.pdf`, bytes: part });
    size += part.length;
  };
  const tooBig = () => size > MAX_OUTPUT_MB * 1048576
    && (fail('too-big', `The separate PDFs would add up to more than ${MAX_OUTPUT_MB} MB. List fewer pages.`), true);
  // Starting from --empty leaves out restrictions and anything that belongs to the pages left behind.
  const run = (range, ...rest) => qpdf(['--empty', '--object-streams=generate', ...rest, '--pages', '/in.pdf', range, '--', '/out.pdf'], input);
  // qpdf exit 3 = success with warnings.
  const failed = (res) => res.code !== 0 && res.code !== 3;

  if (wanted.size) {
    for (const [suffix, range] of wanted) {
      self.postMessage({ progress: `Making PDF ${parts.length + 1} of ${wanted.size}…` });
      const res = await run(range);
      if (failed(res) || !res.output) return fail('error', 'Could not split this PDF.');
      add(suffix, res.output);
      if (tooBig()) return;
    }
  } else {
    // A few pages first; their size then says how many fit in one run.
    for (let from = 1, count = 5; from <= total;) {
      const to = Math.min(total, from + count - 1);
      self.postMessage({ progress: `Splitting page ${from} of ${total}…` });
      const res = await run(`${from}-${to}`, '--split-pages=1');
      if (failed(res) || res.split.length !== to - from + 1) return fail('error', 'Could not split this PDF.');
      res.split.forEach((part, i) => add(suffixOf(from + i, from + i), part));
      if (tooBig()) return;
      const largest = Math.max(...res.split.map((part) => part.length));
      count = Math.max(1, Math.floor((RUN_MB * 1048576) / largest));
      from = to + 1;
    }
  }

  const out = parts.length === 1 ? parts[0].bytes : zip(parts);
  const suffix = parts.length === 1 ? parts[0].name.slice(name.length, -'.pdf'.length) : '-split';
  self.postMessage({ ok: true, restricted: state === 'restricted', count: parts.length, suffix, bytes: out.buffer }, [out.buffer]);
}

/* ---------------- ZIP ---------------- */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Files are stored as they are: PDFs are already compressed.
function zip(files) {
  const encoder = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const entries = files.map((f) => ({ name: encoder.encode(f.name), bytes: f.bytes, crc: crc32(f.bytes) }));

  const LOCAL = 30, CENTRAL = 46, END = 22;
  const out = new Uint8Array(END + entries.reduce((n, e) => n + LOCAL + CENTRAL + 2 * e.name.length + e.bytes.length, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  const u16 = (...values) => { for (const v of values) { view.setUint16(at, v, true); at += 2; } };
  const u32 = (...values) => { for (const v of values) { view.setUint32(at, v, true); at += 4; } };
  const raw = (bytes) => { out.set(bytes, at); at += bytes.length; };
  // Version 2.0, names in UTF-8, no compression: the same in both headers.
  const common = (e) => { u16(20, 0x0800, 0, time, date); u32(e.crc, e.bytes.length, e.bytes.length); u16(e.name.length, 0); };

  for (const e of entries) {
    e.offset = at;
    u32(0x04034b50); common(e); raw(e.name); raw(e.bytes);
  }
  const start = at;
  for (const e of entries) {
    u32(0x02014b50); u16(20); common(e);
    u16(0, 0, 0); u32(0, e.offset); // comment, disk, attributes, where the file starts
    raw(e.name);
  }
  const length = at - start;
  u32(0x06054b50); u16(0, 0, entries.length, entries.length); u32(length, start); u16(0);
  return out;
}
