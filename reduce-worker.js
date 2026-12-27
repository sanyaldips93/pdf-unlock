/* Reduce-size worker. The PDF never leaves this browser tab.
   1) qpdf repacks the file losslessly. 2) If that misses the target, images are re-encoded as JPEG
   at the highest quality that meets it. Text, fonts and vector art are never touched. */
importScripts('qpdf-run.js', 'vendor/pdf-lib.min.js'); // qpdf(), fail(), PDFLib

const { PDFDocument, PDFName, PDFNumber, PDFArray, PDFDict, PDFRef, PDFRawStream, decodePDFRawStream } = PDFLib;
const N = (s) => PDFName.of(s);

const MIN_IMAGE_BYTES = 4096;     // smaller images are not worth touching
const SAMPLE_SIZE = 10;           // images used to search for the quality in image-heavy files
const CACHE_PIXELS = 40e6;        // decoded pixels kept in memory between passes
const MAX_IMAGE_PIXELS = 100e6;   // bigger images are left alone: decoding one takes 4 bytes a pixel, several times over
const WINDOW = 0.005;             // land within 0.5% of the original size

self.onmessage = async ({ data }) => {
  try {
    await reduce(new Uint8Array(data.bytes), data.percent, data.maxPercent);
  } catch (e) {
    fail('error', 'Could not reduce this PDF: ' + (e?.message || e));
  }
};

async function reduce(input, percent, maxPercent) {
  const probe = await qpdf(['--requires-password', '/in.pdf'], input);
  if (probe.code !== 2 || /invalid password/i.test(probe.stderr)) {
    if (probe.code === 0 || probe.code === 3 || probe.code === 2) {
      return fail('locked', 'This PDF is locked. Unlock it first, then reduce the unlocked copy.');
    }
    return fail('damaged', 'This file could not be read as a PDF.');
  }

  const packed = await qpdf(['--object-streams=generate', '--recompress-flate', '--compression-level=9', '/in.pdf', '/out.pdf'], input);
  // qpdf exit 3 = success with warnings.
  if ((packed.code !== 0 && packed.code !== 3) || !packed.output) {
    return fail('damaged', 'This file could not be read as a PDF.');
  }

  const original = input.length;
  const target = original * (1 - percent / 100);
  const floor = original * (1 - maxPercent / 100);
  const lo = Math.max(target - WINDOW * original, floor);
  const hi = lo + WINDOW * original;

  const doc = await PDFDocument.load(packed.output, { updateMetadata: false });
  const signed = isSigned(doc);
  const send = (bytes, extra) => {
    if (bytes.length > original * 0.99) {
      return fail('minimal', 'There is nothing in this PDF that can be shrunk further here. No file was made.');
    }
    self.postMessage({ ok: true, percent, signed, reached: bytes.length <= hi, ...extra, bytes: bytes.buffer }, [bytes.buffer]);
  };

  if (packed.output.length <= hi) return send(packed.output, { lossless: true });

  const images = findImages(doc);
  if (!images.length) return send(packed.output, { lossless: true });
  if (typeof OffscreenCanvas === 'undefined') {
    return fail('browser', 'This browser is too old to shrink the images in this PDF. Please update it.');
  }

  // Everything that is not a candidate image: a fixed cost at any quality.
  const fixed = (await doc.save({ updateFieldAppearances: false })).length - sum(images, (i) => i.bytes);
  const { jpegs, exhausted } = await fitImages(images, (lo + hi) / 2 - fixed, lo - fixed, hi - fixed, floor - fixed);

  for (const [image, jpeg] of jpegs) replaceImage(doc, image, jpeg);
  const out = await doc.save({ updateFieldAppearances: false });
  if (out.length >= packed.output.length) return send(packed.output, { lossless: true });
  send(out, { reached: !exhausted });
}

/* ---------- Choosing the quality ---------- */

// Quality t in 0..1 maps to JPEG quality and image scale together. t = 0 is still readable;
// images keep their full resolution until t drops below about 0.7.
const jpegQuality = (t) => 0.4 + 0.6 * t;
const imageScale = (t) => Math.min(1, 0.5 + 0.7 * t);

// Re-encodes the images to total about `aim` bytes (ideally lo..hi, never under `floor` if avoidable).
// Returns { jpegs: Map(image -> jpeg bytes) of the ones that got smaller, exhausted: true if even t = 0 is too big }.
async function fitImages(images, aim, lo, hi, floor) {
  const total = sum(images, (i) => i.bytes);
  const sample = pickSample(images);
  const sampleTotal = sum(sample, (i) => i.bytes);
  const seen = new Map();
  const estimate = async (t) => {
    if (!seen.has(t)) {
      let s = 0;
      for (const image of sample) s += (await encode(image, t))?.length ?? image.bytes;
      seen.set(t, s * total / sampleTotal);
    }
    return seen.get(t);
  };

  let best = null, correction = 1;
  for (let pass = 0; pass < 4; pass++) {
    // `high` lands just above the aim and `low` just below it.
    const [low, high] = await bracket(estimate, aim / correction);
    const jpegs = new Map();
    let size = 0;
    const consider = () => {
      const miss = Math.abs(size - aim) + (size < floor ? total : 0);
      if (!best || miss < best.miss) best = { jpegs: new Map(jpegs), miss, exhausted: high === 0 && size > hi };
    };
    progress(pass, 0);
    for (const [i, image] of images.entries()) {
      const jpeg = await encode(image, high);
      if (jpeg) jpegs.set(image, jpeg);
      size += jpeg?.length ?? image.bytes;
      progress(pass, (i + 1) / images.length);
    }
    const sizeAtHigh = size;
    consider();

    // JPEG sizes move in steps, so close the gap by dropping images to `low` one at a time.
    if (low < high) {
      for (const image of images) {
        if (size <= hi) break;
        const jpeg = await encode(image, low);
        const saved = jpeg ? (jpegs.get(image)?.length ?? image.bytes) - jpeg.length : 0;
        if (saved <= 0 || size - saved < lo) continue;
        jpegs.set(image, jpeg);
        size -= saved;
      }
      consider();
    }
    if ((size >= lo && size <= hi) || low === high || sample === images) break;
    correction = sizeAtHigh / await estimate(high);
  }
  return best;
}

// Bisects to a narrow [low, high] range of t whose estimated sizes straddle `aim`.
async function bracket(estimate, aim) {
  if (await estimate(0) >= aim) return [0, 0];
  if (await estimate(1) <= aim) return [1, 1];
  let low = 0, high = 1;
  for (let i = 0; i < 8; i++) {
    const t = (low + high) / 2;
    if (await estimate(t) > aim) high = t; else low = t;
  }
  return [low, high];
}

// Evenly spaced picks from the size-sorted list, so large and small images are both represented.
function pickSample(images) {
  if (images.length <= SAMPLE_SIZE) return images;
  const sorted = [...images].sort((a, b) => b.bytes - a.bytes);
  return Array.from({ length: SAMPLE_SIZE }, (_, i) => sorted[Math.floor(i * sorted.length / SAMPLE_SIZE)]);
}

let lastProgress = '';
function progress(pass, done) {
  const text = `${pass ? 'Fine-tuning' : 'Reducing'}… ${Math.floor(done * 10) * 10}%`;
  if (text !== lastProgress) self.postMessage({ progress: lastProgress = text });
}

/* ---------- Finding images ---------- */

function findImages(doc) {
  const ctx = doc.context;
  const objects = ctx.enumerateIndirectObjects();
  const masks = new Set(); // soft masks must stay greyscale, so leave them alone
  for (const [, o] of objects) {
    const mask = o instanceof PDFRawStream && o.dict.get(N('SMask'));
    if (mask instanceof PDFRef) masks.add(mask);
  }

  const found = [];
  for (const [ref, o] of objects) {
    if (!(o instanceof PDFRawStream) || masks.has(ref) || o.contents.length < MIN_IMAGE_BYTES) continue;
    const get = (k) => o.dict.lookup(N(k));
    if (get('Subtype') !== N('Image') || get('ImageMask')?.toString() === 'true') continue;
    if (get('Decode') || get('Mask') instanceof PDFArray) continue; // remapped or colour-keyed samples
    if (get('SMask')?.dict?.has(N('Matte'))) continue;              // needs matching dimensions
    const channels = channelCount(get('ColorSpace'));
    const filters = namesOf(get('Filter'));
    const last = filters[filters.length - 1];
    const isJpeg = last === 'DCTDecode';
    if (!channels || (!isJpeg && last !== 'FlateDecode')) continue;
    if (!isJpeg && get('BitsPerComponent')?.asNumber() !== 8) continue;
    const width = get('Width').asNumber(), height = get('Height').asNumber();
    if (width * height > MAX_IMAGE_PIXELS) continue;
    found.push({
      ref, stream: o, filters, isJpeg, channels, bytes: o.contents.length, width, height, broken: false, bitmap: null,
    });
  }
  return found;
}

function namesOf(filter) {
  if (filter instanceof PDFName) return [filter.decodeText()];
  return filter instanceof PDFArray ? filter.asArray().map((_, i) => filter.lookup(i).decodeText()) : [];
}

// 1 = grey, 3 = RGB, 0 = a colour space a browser JPEG cannot stand in for.
function channelCount(cs) {
  const name = cs instanceof PDFName ? cs.decodeText() : cs instanceof PDFArray ? cs.lookup(0).decodeText() : '';
  if (name === 'DeviceRGB' || name === 'CalRGB') return 3;
  if (name === 'DeviceGray' || name === 'CalGray') return 1;
  if (name === 'ICCBased') {
    const n = cs.lookup(1)?.dict?.lookup(N('N'))?.asNumber();
    return n === 1 || n === 3 ? n : 0;
  }
  return 0;
}

function isSigned(doc) {
  const form = doc.catalog.lookup(N('AcroForm'));
  const flags = form instanceof PDFDict && form.lookup(N('SigFlags'));
  return flags instanceof PDFNumber && (flags.asNumber() & 1) === 1;
}

/* ---------- Decoding and encoding ---------- */

let cachedPixels = 0;

// JPEG bytes for the image at quality t, or null when the original is smaller or cannot be decoded.
async function encode(image, t) {
  if (image.broken) return null;
  try {
    const bitmap = image.bitmap || await decode(image);
    const scale = imageScale(t);
    const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext('2d', { alpha: false });
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, w, h);

    const pixels = bitmap.width * bitmap.height;
    if (!image.bitmap && cachedPixels + pixels <= CACHE_PIXELS) { image.bitmap = bitmap; cachedPixels += pixels; }
    if (!image.bitmap) bitmap.close();

    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: jpegQuality(t) });
    if (blob.size >= image.bytes) return null;
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    jpeg.size = [w, h];
    return jpeg;
  } catch (_) {
    image.broken = true; // keep the original image
    return null;
  }
}

async function decode(image) {
  const { stream, isJpeg, filters, channels, width, height } = image;
  const params = stream.dict.lookup(N('DecodeParms'));
  const lastParams = params instanceof PDFArray ? params.lookup(params.size() - 1) : params;
  const param = (k, fallback) => (lastParams instanceof PDFDict ? lastParams.lookup(N(k))?.asNumber() : undefined) ?? fallback;

  if (isJpeg) {
    let bytes = stream.contents;
    if (filters.length > 1) bytes = unwrap(stream, filters.slice(0, -1));
    const { data, components, pixels } = cleanJpeg(bytes);
    if (pixels > MAX_IMAGE_PIXELS) throw new Error('image too large'); // the PDF can misstate a JPEG's size
    if (components !== channels || param('ColorTransform', 1) === 0) throw new Error('unsupported JPEG');
    return createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
  }

  const predictor = param('Predictor', 1) || 1;
  if (predictor === 2) throw new Error('unsupported predictor');
  const rowBytes = width * channels;
  let raw = unwrap(stream, filters);
  if (predictor >= 10) raw = undoPngPredictor(raw, rowBytes, height, channels);
  if (raw.length < rowBytes * height) throw new Error('truncated image');

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, p = 0; p < rgba.length; i += channels, p += 4) {
    rgba[p] = raw[i];
    rgba[p + 1] = channels === 3 ? raw[i + 1] : raw[i];
    rgba[p + 2] = channels === 3 ? raw[i + 2] : raw[i];
    rgba[p + 3] = 255;
  }
  return createImageBitmap(new ImageData(rgba, width, height));
}

function unwrap(stream, filters) {
  const dict = stream.dict.context.obj({ Filter: filters.map(N) });
  return decodePDFRawStream(PDFRawStream.of(dict, stream.contents)).decode();
}

// PDF viewers ignore a JPEG's own EXIF rotation and ICC profile but browsers apply them, so drop APP1/APP2.
// Also reads the number of colour components and pixels.
function cleanJpeg(b) {
  const parts = [b.subarray(0, 2)];
  let i = 2, components = 0, pixels = 0;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) throw new Error('bad JPEG');
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }           // fill byte
    if (marker === 0xda) break;                        // image data starts
    const end = i + 2 + (b[i + 2] << 8 | b[i + 3]);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      components = b[i + 9];
      pixels = (b[i + 5] << 8 | b[i + 6]) * (b[i + 7] << 8 | b[i + 8]);
    }
    if (marker !== 0xe1 && marker !== 0xe2) parts.push(b.subarray(i, end));
    i = end;
  }
  parts.push(b.subarray(i));
  return { data: new Blob(parts), components, pixels };
}

function undoPngPredictor(src, rowBytes, rows, bpp) {
  const out = new Uint8Array(rowBytes * rows);
  if (src.length < (rowBytes + 1) * rows) throw new Error('truncated image');
  for (let y = 0; y < rows; y++) {
    const s = y * (rowBytes + 1), d = y * rowBytes, type = src[s];
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= bpp ? out[d + x - bpp] : 0;
      const up = y ? out[d + x - rowBytes] : 0;
      const upLeft = y && x >= bpp ? out[d + x - rowBytes - bpp] : 0;
      let add = 0;
      if (type === 1) add = left;
      else if (type === 2) add = up;
      else if (type === 3) add = (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - upLeft, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[d + x] = src[s + 1 + x] + add;
    }
  }
  return out;
}

function replaceImage(doc, image, jpeg) {
  const dict = image.stream.dict.clone(doc.context);
  const [w, h] = jpeg.size;
  dict.set(N('Width'), PDFNumber.of(w));
  dict.set(N('Height'), PDFNumber.of(h));
  dict.set(N('BitsPerComponent'), PDFNumber.of(8));
  dict.set(N('Filter'), N('DCTDecode'));
  dict.delete(N('DecodeParms'));
  if (image.channels === 1) dict.set(N('ColorSpace'), N('DeviceRGB')); // canvas JPEGs always have 3 channels
  doc.context.assign(image.ref, PDFRawStream.of(dict, jpeg));
}

function sum(list, f) { return list.reduce((total, x) => total + f(x), 0); }
