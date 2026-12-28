/* Images-to-PDF worker. The images never leave this browser tab.
   Each image becomes one page. The compressed picture data is copied into the PDF as it is, never re-encoded,
   so no quality is lost. Only PNGs with transparency are unpacked, because a PDF stores transparency separately. */
importScripts('vendor/pdf-lib.min.js'); // PDFLib

const { PDFDocument, PDFHexString } = PDFLib;

const MAX_UNPACKED_PIXELS = 100e6; // unpacking a PNG takes several bytes a pixel, a few times over
const POINTS_PER_PIXEL = 0.75;     // 96 pixels an inch
const MAX_SHORT_SIDE = 595.28;     // width of A4, in points; bigger images are shown smaller but keep every pixel
const MAX_LONG_SIDE = 14400;       // longest page a PDF allows

class ImageError extends Error {}

self.onmessage = async ({ data }) => {
  try {
    await convert(data.files);
  } catch (e) {
    self.postMessage({ ok: false, message: 'Could not make the PDF: ' + (e?.message || e) });
  }
};

// files: [{ name, bytes }] in the order they should appear.
async function convert(files) {
  const doc = await PDFDocument.create();
  for (const [i, { name, bytes }] of files.entries()) {
    self.postMessage({ progress: `Adding image ${i + 1} of ${files.length}…` });
    try {
      await addPage(doc, new Uint8Array(bytes));
    } catch (e) {
      const reason = e instanceof ImageError ? e.message : 'could not be read. It may be damaged.';
      return self.postMessage({ ok: false, message: `“${name}” ${reason}` });
    }
    files[i] = null; // the PDF holds its own copy now
  }
  self.postMessage({ progress: 'Saving the PDF…' });
  const pdf = await doc.save();
  self.postMessage({ ok: true, pages: files.length, bytes: pdf.buffer }, [pdf.buffer]);
}

async function addPage(doc, bytes) {
  // Go by the content: a file's extension is often wrong.
  let image;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) image = addJpeg(doc, bytes);
  else if (bytes[0] === 0x89 && latin1(bytes, 1, 4) === 'PNG') image = await addPng(doc, bytes);
  else throw new ImageError('is not really a JPG or PNG image. Save it as one of those first.');

  const { ref, width, height, orientation = 1 } = image;
  const [w, h] = orientation >= 5 ? [height, width] : [width, height]; // turned on its side
  const scale = Math.min(POINTS_PER_PIXEL, MAX_SHORT_SIDE / Math.min(w, h), MAX_LONG_SIDE / Math.max(w, h));
  const W = w * scale, H = h * scale;
  const page = doc.addPage([W, H]);
  const key = page.node.newXObject('Image', ref);
  page.pushOperators(
    PDFLib.pushGraphicsState(),
    PDFLib.concatTransformationMatrix(...placement(orientation, W, H)),
    PDFLib.drawObject(key),
    PDFLib.popGraphicsState(),
  );
}

// Matrix that fills a W × H page with the image, upright, for each EXIF orientation.
function placement(orientation, W, H) {
  switch (orientation) {
    case 2: return [-W, 0, 0, H, W, 0];
    case 3: return [-W, 0, 0, -H, W, H];
    case 4: return [W, 0, 0, -H, 0, H];
    case 5: return [0, -H, -W, 0, W, H];
    case 6: return [0, -H, W, 0, 0, H];
    case 7: return [0, H, W, 0, 0, 0];
    case 8: return [0, H, -W, 0, W, 0];
    default: return [W, 0, 0, H, 0, 0];
  }
}

function addStream(doc, bytes, dict) {
  return doc.context.register(doc.context.stream(bytes, dict));
}
function addImage(doc, bytes, dict) {
  return addStream(doc, bytes, { Type: 'XObject', Subtype: 'Image', ...dict });
}

/* ---------------- JPEG ---------------- */
function addJpeg(doc, bytes) {
  const jpeg = readJpeg(bytes);
  const { width, height, channels } = jpeg;
  let colours = { 1: 'DeviceGray', 3: 'DeviceRGB', 4: 'DeviceCMYK' }[channels];
  if (channels === 3 && jpeg.icc && latin1(jpeg.icc, 16, 20) === 'RGB ') {
    colours = ['ICCBased', addStream(doc, jpeg.icc, { N: 3, Alternate: 'DeviceRGB' })];
  }
  const dict = { Width: width, Height: height, BitsPerComponent: 8, ColorSpace: colours, Filter: 'DCTDecode' };
  if (channels === 4 && jpeg.adobe) dict.Decode = [1, 0, 1, 0, 1, 0, 1, 0]; // Adobe stores CMYK inverted
  return { ref: addImage(doc, jpeg.bytes, dict), width, height, orientation: jpeg.orientation };
}

// Reads what the PDF needs and drops the metadata (location, camera, embedded thumbnails and videos).
function readJpeg(bytes) {
  const view = new DataView(bytes.buffer);
  const keep = [bytes.subarray(0, 2)], icc = [];
  const found = { orientation: 1, adobe: false };
  let at = 2, scanned = false;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw new Error('marker expected');
    while (bytes[at + 1] === 0xff) at++; // padding
    const marker = bytes[at + 1];
    if (marker === 0xd9) break;
    const start = at, body = at + 4;
    if (scanned && body > bytes.length) break;
    const end = at + 2 + view.getUint16(at + 2);
    if (end > bytes.length) {
      if (scanned) break; // cut short: keep the part of the picture that is there
      throw new Error('cut short');
    }
    at = end;

    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      const [precision, channels] = [bytes[body], bytes[body + 5]];
      if (marker > 0xc2 || precision !== 8 || ![1, 3, 4].includes(channels)) {
        throw new ImageError('is a rare kind of JPG that PDFs do not support. Save it again as a normal JPG.');
      }
      Object.assign(found, { height: view.getUint16(body + 1), width: view.getUint16(body + 3), channels });
    } else if (marker === 0xe1) {
      if (latin1(bytes, body, body + 4) === 'Exif') found.orientation = readOrientation(bytes.subarray(body + 6, end));
      continue;
    } else if (marker === 0xe2) {
      if (latin1(bytes, body, body + 11) === 'ICC_PROFILE') icc.push([bytes[body + 12], bytes.subarray(body + 14, end)]);
      continue;
    } else if (marker === 0xee) {
      found.adobe ||= latin1(bytes, body, body + 5) === 'Adobe';
    } else if ((marker > 0xe2 && marker <= 0xef) || marker === 0xfe) {
      continue; // other metadata and comments
    } else if (marker === 0xda) {
      scanned = true;
      at = endOfScan(bytes, at);
    }
    keep.push(bytes.subarray(start, at));
  }
  if (!scanned || !found.width || !found.height) throw new Error('no picture');
  keep.push(Uint8Array.of(0xff, 0xd9));
  if (icc.length) found.icc = join(icc.sort((a, b) => a[0] - b[0]).map(([, part]) => part));
  return { ...found, bytes: join(keep) };
}

// Picture data runs until a marker other than an escaped 0xFF or a restart marker.
function endOfScan(bytes, at) {
  while ((at = bytes.indexOf(0xff, at)) !== -1) {
    const next = bytes[at + 1];
    if (next === 0xff) at++;
    else if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at += 2;
    else return next === undefined ? bytes.length : at;
  }
  return bytes.length;
}

function readOrientation(tiff) {
  try {
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const little = view.getUint16(0) === 0x4949;
    const dir = view.getUint32(4, little);
    for (let i = 0; i < view.getUint16(dir, little); i++) {
      const entry = dir + 2 + i * 12;
      if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
    }
  } catch (_) {} // broken EXIF: show the picture as stored
  return 1;
}

/* ---------------- PNG ---------------- */
async function addPng(doc, bytes) {
  const png = readPng(bytes);
  const { width, height, depth, type } = png;
  const hasAlpha = type === 4 || type === 6;
  if ((hasAlpha || png.interlaced || png.transparency) && width * height > MAX_UNPACKED_PIXELS) {
    throw new ImageError('has too many pixels to convert here. Make it smaller first.');
  }
  if (png.interlaced || png.transparency) { // rare kinds: pdf-lib repacks them
    const image = await doc.embedPng(bytes);
    await image.embed();
    return { ref: image.ref, width, height };
  }

  const channels = type === 2 || type === 6 ? 3 : 1;
  let colours = channels === 3 ? 'DeviceRGB' : 'DeviceGray';
  if (type === 3) {
    if (!png.palette) throw new Error('no palette');
    const hex = [...png.palette].map((b) => b.toString(16).padStart(2, '0')).join('');
    colours = ['Indexed', 'DeviceRGB', png.palette.length / 3 - 1, PDFHexString.of(hex)];
  } else if (channels === 3 && png.icc) {
    colours = ['ICCBased', addStream(doc, png.icc, { N: 3, Alternate: 'DeviceRGB', Filter: 'FlateDecode' })];
  }
  // PDF readers understand PNG's own compression and row filters (predictor 15).
  const dict = (space, n) => ({
    Width: width, Height: height, BitsPerComponent: depth, ColorSpace: space, Filter: 'FlateDecode',
    DecodeParms: { Predictor: 15, Colors: n, BitsPerComponent: depth, Columns: width },
  });
  if (!hasAlpha) return { ref: addImage(doc, png.data, dict(colours, channels)), width, height };

  const { colour, alpha } = await splitAlpha(png, channels);
  const mask = addImage(doc, alpha, dict('DeviceGray', 1));
  return { ref: addImage(doc, colour, { ...dict(colours, channels), SMask: mask }), width, height };
}

function readPng(bytes) {
  const view = new DataView(bytes.buffer);
  const png = {}, data = [];
  for (let at = 8; ;) {
    const body = at + 8, end = body + view.getUint32(at);
    const name = latin1(bytes, at + 4, body);
    if (end + 4 > bytes.length) throw new Error('cut short');
    const chunk = bytes.subarray(body, end);
    if (name === 'IHDR') {
      Object.assign(png, { width: view.getUint32(body), height: view.getUint32(body + 4), depth: chunk[8], type: chunk[9], interlaced: chunk[12] === 1 });
    } else if (name === 'PLTE') png.palette = chunk;
    else if (name === 'tRNS') png.transparency = true;
    else if (name === 'iCCP') png.icc = chunk.subarray(chunk.indexOf(0) + 2); // after its name and compression method
    else if (name === 'IDAT') data.push(chunk);
    else if (name === 'IEND') break;
    at = end + 4;
  }
  if (!png.width || !png.height || !data.length) throw new Error('no picture');
  png.data = join(data);
  return png;
}

// PNG filters compare each byte only with the same channel of nearby pixels,
// so rows can be split into colour and alpha without undoing the filters.
async function splitAlpha({ width, height, depth, data }, channels) {
  const rows = await pipe(data, new DecompressionStream('deflate'));
  const size = depth / 8, colourSize = channels * size, pixel = colourSize + size;
  const rowLength = 1 + width * pixel;
  if (rows.length < rowLength * height) throw new Error('cut short');
  const colour = new Uint8Array((1 + width * colourSize) * height);
  const alpha = new Uint8Array((1 + width * size) * height);
  let c = 0, a = 0;
  for (let y = 0, at = 0; y < height; y++) {
    colour[c++] = alpha[a++] = rows[at++]; // the row's filter
    for (let x = 0; x < width; x++) {
      for (let i = 0; i < colourSize; i++) colour[c++] = rows[at++];
      for (let i = 0; i < size; i++) alpha[a++] = rows[at++];
    }
  }
  return {
    colour: await pipe(colour, new CompressionStream('deflate')),
    alpha: await pipe(alpha, new CompressionStream('deflate')),
  };
}

/* ---------------- Bytes ---------------- */
async function pipe(bytes, transform) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
}
function join(parts) {
  const all = new Uint8Array(parts.reduce((total, p) => total + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}
function latin1(bytes, from, to) { return String.fromCharCode(...bytes.subarray(from, to)); }
