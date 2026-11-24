/**
 * Photos, judged from their headers and never decoded by the worker (FIX-DIAG-009 security review
 * M1 and M4). A JPEG or PNG is accepted only with a well-formed header declaring a size within the
 * pixel bound (a dimension bomb is refused before anything decodes it). A HEIC photo is recognised
 * by its ISO BMFF `ftyp` box naming an HEVC-coded HEIF brand and is kept as uploaded: no decoder is
 * needed, and none is relied on even where the runtime FFmpeg could decode HEIF.
 */

export type ImageHeader =
  | { readonly format: 'jpeg' | 'png'; readonly width: number; readonly height: number }
  | { readonly format: 'heic' }
  /** It starts like a photo of that format but its header cannot be read. */
  | { readonly format: 'jpeg' | 'png'; readonly malformed: true };

/** How many leading bytes the sniffer reads: room for EXIF and colour profiles before the size. */
export const IMAGE_HEADER_BYTES = 1_048_576;

/** The HEIF brands of an HEVC-coded image or image sequence (ISO/IEC 23008-12). */
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx']);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const u16 = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u32 = (b: Uint8Array, at: number): number => u16(b, at) * 65_536 + u16(b, at + 2);
const ascii = (b: Uint8Array, at: number, n: number): string =>
  String.fromCharCode(...b.subarray(at, at + n));

function jpeg(b: Uint8Array): ImageHeader {
  const malformed = { format: 'jpeg', malformed: true } as const;
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return malformed;
    while (b[at] === 0xff) at += 1; // fill bytes
    const marker = b[at] ?? 0;
    at += 1;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // no length
    if (marker === 0xd9 || marker === 0xda) return malformed; // image data before any frame size
    const length = u16(b, at);
    if (length < 2) return malformed;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      if (length < 7 || at + 7 > b.length) return malformed;
      const height = u16(b, at + 3);
      const width = u16(b, at + 5);
      if (width === 0 || height === 0) return malformed;
      return { format: 'jpeg', width, height };
    }
    at += length;
  }
  return malformed;
}

function png(b: Uint8Array): ImageHeader {
  if (b.length < 24 || u32(b, 8) !== 13 || ascii(b, 12, 4) !== 'IHDR') {
    return { format: 'png', malformed: true };
  }
  const width = u32(b, 16);
  const height = u32(b, 20);
  if (width === 0 || height === 0) return { format: 'png', malformed: true };
  return { format: 'png', width, height };
}

function heic(b: Uint8Array): ImageHeader | undefined {
  if (b.length < 16 || ascii(b, 4, 4) !== 'ftyp') return undefined;
  const size = Math.min(u32(b, 0), b.length);
  if (size < 16 || size % 4 !== 0) return undefined;
  const brands = [ascii(b, 8, 4)];
  for (let at = 16; at + 4 <= size; at += 4) brands.push(ascii(b, at, 4));
  return brands.some((brand) => HEIC_BRANDS.has(brand)) ? { format: 'heic' } : undefined;
}

/** The photo the leading bytes declare, or `undefined` when they are not a photo's (a video). */
export function sniffImage(head: Uint8Array): ImageHeader | undefined {
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return jpeg(head);
  if (PNG_SIGNATURE.every((byte, i) => head[i] === byte)) return png(head);
  return heic(head);
}

/** The content type a sniffed photo is. */
export const IMAGE_TYPE: Readonly<Record<'jpeg' | 'png' | 'heic', string>> = Object.freeze({
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
});
