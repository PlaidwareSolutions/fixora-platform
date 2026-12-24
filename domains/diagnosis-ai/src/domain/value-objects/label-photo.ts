import { type LabelPhotoType, labelPhotoType } from './label-read.js';

/**
 * A label photo with everything but the picture taken out (FIX-DIAG-013 D-8).
 *
 * A phone writes its GPS position, model and time into the file, and can append a second image or a
 * video after the first. None of that may reach a provider. Only the parts a decoder needs are
 * copied, by an allow list, so an unknown part is dropped rather than passed on. The pixels are not
 * touched: what the picture itself shows is still sent.
 */
declare const cleaned: unique symbol;

/** Only `cleanLabelPhoto` makes one, so an uncleaned file cannot be handed to a reader. */
export interface LabelPhoto {
  readonly bytes: Uint8Array;
  readonly type: LabelPhotoType;
  readonly [cleaned]: true;
}

const u16 = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const u32 = (bytes: Uint8Array, at: number): number =>
  u16(bytes, at) * 0x10000 + u16(bytes, at + 2);

function join(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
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

/** Where the compressed data ends: at the first marker that is neither stuffing nor a restart. */
function scanEnd(bytes: Uint8Array, from: number): number {
  let at = from;
  while (at + 1 < bytes.length) {
    const next = bytes[at + 1] ?? 0;
    if (bytes[at] === 0xff && next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) {
      return at;
    }
    at += 1;
  }
  return bytes.length;
}

function cleanJpeg(bytes: Uint8Array): Uint8Array | undefined {
  const kept = [bytes.subarray(0, 2)];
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
      // whatever follows the end (a second image, a motion video) is not copied
      return framed && scanned ? join([...kept, bytes.subarray(at, at + 2)]) : undefined;
    }
    const length = u16(bytes, at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return undefined;
    const stop = marker === SOS ? scanEnd(bytes, end) : end;
    if (isPicture(marker)) kept.push(bytes.subarray(at, stop));
    framed ||= isFrame(marker);
    scanned ||= marker === SOS;
    at = stop;
  }
  return undefined;
}

const PNG_PARTS: ReadonlySet<string> = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

function cleanPng(bytes: Uint8Array): Uint8Array | undefined {
  const kept = [bytes.subarray(0, 8)];
  const seen = new Set<string>();
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 12 + u32(bytes, at);
    if (end > bytes.length) return undefined;
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (PNG_PARTS.has(name)) {
      kept.push(bytes.subarray(at, end));
      seen.add(name);
    }
    if (name === 'IEND') return seen.has('IHDR') && seen.has('IDAT') ? join(kept) : undefined;
    at = end;
  }
  return undefined;
}

/** The picture alone, as a new copy; `undefined` when the file is not a whole JPEG or PNG. */
export function cleanLabelPhoto(file: Uint8Array): LabelPhoto | undefined {
  const type = labelPhotoType(file);
  if (type === undefined) return undefined;
  const bytes = type === 'image/jpeg' ? cleanJpeg(file) : cleanPng(file);
  return bytes === undefined ? undefined : (Object.freeze({ bytes, type }) as LabelPhoto);
}
