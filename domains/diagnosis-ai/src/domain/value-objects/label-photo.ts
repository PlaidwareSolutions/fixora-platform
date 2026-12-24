import { type LabelPhotoType, labelPhotoType } from './label-read.js';

/**
 * A label photo with the phone's metadata taken out (FIX-DIAG-013 D-8).
 *
 * A phone writes its GPS position, model and time into the file, and can append a second image or a
 * video after the first. None of that may reach a provider. Only the parts a decoder needs are
 * copied, by an allow list, so an unknown part is dropped rather than passed on. The pixels are not
 * touched: what the picture itself shows is still sent, and so is text someone deliberately hid
 * inside a part the decoder needs.
 */
declare const cleaned: unique symbol;

/** Only `cleanLabelPhoto` makes one, so an uncleaned file cannot be handed to a reader. */
export interface LabelPhoto {
  readonly bytes: Uint8Array;
  readonly type: LabelPhotoType;
  /** The size the file declares; the caller bounds it before anything decodes the picture. */
  readonly width: number;
  readonly height: number;
  readonly [cleaned]: true;
}

const u16 = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const u32 = (bytes: Uint8Array, at: number): number =>
  u16(bytes, at) * 0x10000 + u16(bytes, at + 2);

interface Picture {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** One output buffer: a file of a million tiny parts costs no more memory than its own size. */
function output(size: number): { add(part: Uint8Array): void; done(): Uint8Array } {
  const whole = new Uint8Array(size);
  let at = 0;
  return {
    add(part) {
      whole.set(part, at);
      at += part.byteLength;
    },
    done: () => whole.slice(0, at),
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

function cleanJpeg(bytes: Uint8Array): Picture | undefined {
  const kept = output(bytes.byteLength);
  kept.add(bytes.subarray(0, 2));
  let size: { width: number; height: number } | undefined;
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
      if (size === undefined || !scanned) return undefined;
      kept.add(bytes.subarray(at, at + 2));
      return { bytes: kept.done(), ...size };
    }
    const length = u16(bytes, at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return undefined;
    if (isFrame(marker)) {
      // one frame, with its size: a height of 0 is told later by a part that is not copied
      if (size !== undefined || length < 8) return undefined;
      size = { height: u16(bytes, at + 5), width: u16(bytes, at + 7) };
      if (size.width === 0 || size.height === 0) return undefined;
    }
    const stop = marker === SOS ? scanEnd(bytes, end) : end;
    if (isPicture(marker)) kept.add(bytes.subarray(at, stop));
    scanned ||= marker === SOS;
    at = stop;
  }
  return undefined;
}

const PNG_PARTS: ReadonlySet<string> = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

const nameAt = (bytes: Uint8Array, at: number): string =>
  String.fromCharCode(...bytes.subarray(at + 4, at + 8));

function cleanPng(bytes: Uint8Array): Picture | undefined {
  // the header comes first, once, with its one length
  if (u32(bytes, 8) !== 13 || nameAt(bytes, 8) !== 'IHDR') return undefined;
  const width = u32(bytes, 16);
  const height = u32(bytes, 20);
  if (width === 0 || height === 0) return undefined;
  const kept = output(bytes.byteLength);
  kept.add(bytes.subarray(0, 8));
  let pictured = false;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 12 + u32(bytes, at);
    if (end > bytes.length) return undefined;
    const name = nameAt(bytes, at);
    if (name === 'IHDR' && at !== 8) return undefined;
    if (PNG_PARTS.has(name)) kept.add(bytes.subarray(at, end));
    pictured ||= name === 'IDAT';
    if (name === 'IEND') {
      return pictured && end === at + 12 ? { bytes: kept.done(), width, height } : undefined;
    }
    at = end;
  }
  return undefined;
}

/** The picture alone, as a new copy; `undefined` when the file is not a whole JPEG or PNG. */
export function cleanLabelPhoto(file: Uint8Array): LabelPhoto | undefined {
  const type = labelPhotoType(file);
  if (type === undefined) return undefined;
  const picture = type === 'image/jpeg' ? cleanJpeg(file) : cleanPng(file);
  return picture === undefined ? undefined : (Object.freeze({ ...picture, type }) as LabelPhoto);
}
