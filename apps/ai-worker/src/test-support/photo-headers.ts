/**
 * Test-only: photo headers built byte by byte (FIX-DIAG-009 security review M1, M4), so no
 * third-party media is ever a fixture. A JPEG with an EXIF segment and a baseline frame header, a PNG
 * signature and IHDR, and an ISO BMFF `ftyp` box with the brands given.
 */
const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n: number) => [...u16(Math.floor(n / 65_536)), ...u16(n % 65_536)];
export const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)));

export function jpegHeader(width: number, height: number, exifBytes = 0): Uint8Array {
  return bytes(
    [0xff, 0xd8],
    [0xff, 0xe1],
    u16(exifBytes + 2),
    new Array<number>(exifBytes).fill(0x45),
    [0xff, 0xc0],
    u16(17),
    [8],
    u16(height),
    u16(width),
    [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1],
    [0xff, 0xd9],
  );
}

export function pngHeader(width: number, height: number): Uint8Array {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    u32(13),
    'IHDR',
    u32(width),
    u32(height),
    [8, 2, 0, 0, 0],
    u32(0),
  );
}

export function heifHeader(major: string, compatible: readonly string[]): Uint8Array {
  const size = 16 + 4 * compatible.length;
  return bytes(u32(size), 'ftyp', major, u32(0), compatible.join(''), u32(8), 'mdat');
}
