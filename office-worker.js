/* Word, Excel and PowerPoint to PDF worker. The file never leaves this browser tab.
   Reamkit reads the document and draws the PDF. The only downloads are fonts, from this site's own vendor/fonts. */
importScripts('vendor/reamkit.min.js'); // Reamkit

const { Ream, WrongPasswordError, isEncryptedPackage, remoteFontProvider, unzipSync, strFromU8 } = Reamkit;

// Every font Reamkit may ask for that this site has. It has no Chinese, Japanese or Korean font: they are over 10 MB each.
const LATIN = ['Arimo', 'Tinos', 'Cousine', 'Carlito', 'Caladea', 'NotoSerif'];
const SCRIPTS = ['Arabic', 'Hebrew', 'Thai', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu',
  'Kannada', 'Malayalam', 'Symbols', 'Symbols2', 'Math'].map((s) => 'NotoSans' + s);
const FONTS = new Set([
  ...LATIN.flatMap((f) => ['400Regular', '700Bold', '400Regular_Italic', '700Bold_Italic'].map((v) => `${f}_${v}.ttf`)),
  ...[...SCRIPTS, 'NotoEmoji'].map((f) => f + '_400Regular.ttf'),
]);

// Reamkit asks a public font server; answer from this site instead, so nobody else learns what a visitor converts.
async function siteFont(url) {
  const name = String(url).split('/').pop();
  return FONTS.has(name) ? fetch('vendor/fonts/' + name) : new Response(null, { status: 404 });
}

self.onmessage = async ({ data }) => {
  try {
    await convert(new Uint8Array(data.bytes));
  } catch (e) {
    self.postMessage({ ok: false, message: explain(e) });
  }
};

async function convert(bytes) {
  if (isEncryptedPackage(bytes)) throw new WrongPasswordError();
  const doc = Ream.parse(bytes);
  if (doc.format === 'pdf') return self.postMessage({ ok: false, message: 'This file is already a PDF.' });
  const uncalculated = doc.format === 'xlsx' && hasUncalculatedFormulas(bytes);

  self.postMessage({ progress: 'Making the PDF…' });
  const { bytes: pdf, losses } = await doc.convertWithReport('pdf', { fontProviders: [remoteFontProvider({ fetch: siteFont })] });
  const dropped = losses.filter((l) => l.severity === 'dropped').map(missing);
  self.postMessage({ ok: true, bytes: pdf.buffer, dropped: [...new Set(dropped)], uncalculated, legacy: /^(doc|xls|ppt)$/.test(doc.format) }, [pdf.buffer]);
}

// What to tell the visitor about something the PDF lacks.
function missing({ feature, detail }) {
  if (/budget/.test(detail)) return 'the end of a very long sheet';
  if (/no available font/.test(detail)) return 'letters in a script this site has no font for';
  return feature === 'charts' ? 'a chart' : 'an item it could not draw';
}

// Excel saves each formula's result beside it. Files written by other programs may not, and those cells come out blank.
function hasUncalculatedFormulas(bytes) {
  const sheets = unzipSync(bytes, { filter: (f) => /^xl\/worksheets\/[^/]+\.xml$/.test(f.name) });
  return Object.values(sheets).some((xml) => {
    for (const [cell, attributes] of strFromU8(xml).matchAll(/<c\b([^>]*[^/>])?>(?:(?!<\/c>)[^])*/g)) {
      // t="str" with no value is a formula whose result is empty text.
      if (/<f[\s>/]/.test(cell) && !/<v>[^<]/.test(cell) && !/\bt="str"/.test(attributes || '')) return true;
    }
    return false;
  });
}

function explain(e) {
  if (e instanceof WrongPasswordError) return 'This file is locked with a password. Remove the password in Word, Excel or PowerPoint, then try again.';
  const text = String(e?.message || e);
  if (/Unrecognized document format/.test(text)) return 'This is not a Word, Excel or PowerPoint file, or it is damaged.';
  if (/Failed to download font/.test(text)) return 'A font could not be loaded. Check your connection and try again.';
  return 'Could not convert this file: ' + text;
}
