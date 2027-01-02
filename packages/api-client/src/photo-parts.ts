/**
 * The picture of a photo file without what the phone wrote beside it: place, time, device, comments,
 * a second picture or a clip after the end. Only the parts a decoder needs are named, by an allow
 * list, so an unknown part is left out rather than passed on. The picture itself is not touched: no
 * loss, no decoding, and no second copy of it in memory. How the phone was held is written anew, so
 * that the photo stays upright. FIX-DIAG-013 D-8 does the same for a label photo on the server.
 */
export interface PhotoParts {
  readonly type: 'image/jpeg' | 'image/png';
  /** In order; together they are the file. Most are views of the bytes that were given. */
  readonly parts: readonly Uint8Array<ArrayBuffer>[];
}

type Bytes = Uint8Array<ArrayBuffer>;

const u16 = (bytes: Bytes, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const u32 = (bytes: Bytes, at: number): number => u16(bytes, at) * 0x10000 + u16(bytes, at + 2);
const textAt = (bytes: Bytes, at: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + length));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** The type the first bytes show, whatever the file calls itself. */
export function photoTypeOf(bytes: Uint8Array): PhotoParts['type'] | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte) ? 'image/png' : undefined;
}

/** Neighbouring parts are one view, so a file of a million tiny parts is not a million views. */
function collector(bytes: Bytes) {
  const parts: Bytes[] = [];
  let from = 0;
  let to = 0;
  const close = (): void => {
    if (to > from) parts.push(bytes.subarray(from, to));
  };
  return {
    keep(start: number, end: number): void {
      if (start !== to) {
        close();
        from = start;
      }
      to = end;
    },
    insert(part: Bytes): void {
      close();
      from = to;
      parts.push(part);
    },
    done(): readonly Bytes[] {
      close();
      return parts;
    },
  };
}

const SOS = 0xda;
const EOI = 0xd9;
/** Frame headers (C4 is a table, C8 reserved, CC arithmetic conditioning). */
const isFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
/** Frame headers, Huffman and arithmetic tables, quantisation tables, restart interval, scan. */
const isPicture = (marker: number): boolean =>
  isFrame(marker) ||
  marker === 0xc4 ||
  marker === 0xcc ||
  marker === 0xdb ||
  marker === 0xdd ||
  marker === SOS;

/** How an editor stored the colours: a fixed short part. Without it some photos show wrong colours. */
const isColours = (bytes: Bytes, at: number, end: number): boolean =>
  bytes[at + 1] === 0xee && end - at === 16 && textAt(bytes, at + 4, 5) === 'Adobe';

/** Where the compressed data ends: at the first marker that is neither stuffing nor a restart. */
function scanEnd(bytes: Bytes, from: number): number {
  let at = from;
  for (;;) {
    at = bytes.indexOf(0xff, at);
    if (at === -1 || at + 1 >= bytes.length) return bytes.length;
    const next = bytes[at + 1] ?? 0;
    if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return at;
    at += 1;
  }
}

/** The turn in an EXIF part, 1 to 8; `undefined` when the part says none that can be read. */
function turnOf(part: Bytes): number | undefined {
  if (textAt(part, 0, 6) !== 'Exif\0\0') return undefined;
  const tiff = part.subarray(6);
  const order = textAt(tiff, 0, 2);
  if (order !== 'II' && order !== 'MM') return undefined;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = order === 'II';
  if (tiff.byteLength < 8) return undefined;
  const list = view.getUint32(4, little);
  if (list + 2 > tiff.byteLength) return undefined;
  const count = view.getUint16(list, little);
  for (let n = 0; n < count; n += 1) {
    const entry = list + 2 + n * 12;
    if (entry + 12 > tiff.byteLength) return undefined;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const turn = view.getUint16(entry + 8, little);
    return turn >= 1 && turn <= 8 ? turn : undefined;
  }
  return undefined;
}

/** An EXIF part that says how the photo is turned, and nothing else. */
const turnPart = (turn: number): Bytes =>
  // prettier-ignore
  Uint8Array.of(
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // APP1, 34 bytes, "Exif"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, // big endian, one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, turn, 0x00, 0x00, // orientation
    0x00, 0x00, 0x00, 0x00, // no further list
  );

function jpegParts(bytes: Bytes): readonly Bytes[] | undefined {
  const kept = collector(bytes);
  kept.keep(0, 2);
  let turn: number | undefined;
  let framed = false;
  let scanned = false;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1; // a fill byte
      continue;
    }
    if (marker === EOI) {
      // whatever follows the end (a second picture, a clip) is not kept
      if (!scanned) return undefined;
      kept.keep(at, at + 2);
      return kept.done();
    }
    const end = at + 2 + u16(bytes, at + 2);
    if (end < at + 4 || end > bytes.length) return undefined;
    if (marker === 0xe1) turn ??= turnOf(bytes.subarray(at + 4, end));
    if (isFrame(marker)) {
      // one frame, with its size
      if (framed || end - at < 10 || u16(bytes, at + 5) === 0 || u16(bytes, at + 7) === 0) {
        return undefined;
      }
      framed = true;
      if (turn !== undefined && turn !== 1) kept.insert(turnPart(turn));
    }
    if (marker === SOS && !framed) return undefined;
    const stop = marker === SOS ? scanEnd(bytes, end) : end;
    if (isPicture(marker) || isColours(bytes, at, end)) kept.keep(at, stop);
    scanned ||= marker === SOS;
    at = stop;
  }
  return undefined;
}

const PNG_PARTS: ReadonlySet<string> = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

function pngParts(bytes: Bytes): readonly Bytes[] | undefined {
  // the header comes first, once, with its one length
  if (u32(bytes, 8) !== 13 || textAt(bytes, 12, 4) !== 'IHDR') return undefined;
  const kept = collector(bytes);
  kept.keep(0, 8);
  let pictured = false;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 12 + u32(bytes, at);
    if (end > bytes.length) return undefined;
    const name = textAt(bytes, at + 4, 4);
    // a turn cannot be written anew here: such a picture is drawn again instead
    if (name === 'eXIf' || (name === 'IHDR' && at !== 8)) return undefined;
    if (PNG_PARTS.has(name)) kept.keep(at, end);
    pictured ||= name === 'IDAT';
    if (name === 'IEND') return pictured && end === at + 12 ? kept.done() : undefined;
    at = end;
  }
  return undefined;
}

/** `undefined` when the bytes are not a whole JPEG or PNG: the caller draws it again or refuses it. */
export function photoParts(bytes: Uint8Array<ArrayBuffer>): PhotoParts | undefined {
  const type = photoTypeOf(bytes);
  if (type === undefined) return undefined;
  const parts = type === 'image/jpeg' ? jpegParts(bytes) : pngParts(bytes);
  return parts === undefined ? undefined : Object.freeze({ type, parts });
}
