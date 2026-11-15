/**
 * A minimal ZIP archive writer (FIX-ID-006 Part C, plan C3; founder round 15: one zip of per-domain
 * JSON files plus an index). Pure and dependency-free: entries are STORED (no compression), names
 * are UTF-8, the CRC-32 is the standard one, the timestamp is the fixed DOS epoch so the same input
 * always gives the same bytes. Sized for an export (a few small JSON files), not for large media: at
 * most 65535 entries and 4 GiB, both refused.
 */

export interface ZipEntry {
  /** A relative path of printable ASCII or UTF-8 without a leading slash, `..` or a backslash. */
  readonly name: string;
  readonly bytes: Uint8Array;
}

const MAX_ENTRIES = 0xffff;
const MAX_TOTAL = 0xffffffff;
const DOS_TIME = 0;
/** 1980-01-01 */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function isSafeName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    !name.startsWith('/') &&
    !name.includes('\\') &&
    !name.split('/').some((part) => part === '' || part === '..' || part === '.') &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f]/.test(name)
  );
}

export function buildZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length === 0 || entries.length > MAX_ENTRIES) {
    throw new RangeError('buildZip: needs between 1 and 65535 entries');
  }
  const encoder = new TextEncoder();
  const seen = new Set<string>();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (!isSafeName(entry.name) || seen.has(entry.name)) {
      throw new TypeError('buildZip: an entry name is unsafe or repeated');
    }
    seen.add(entry.name);
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.bytes);
    const size = entry.bytes.byteLength;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, DOS_TIME, true);
    local.setUint16(12, DOS_DATE, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.byteLength, true);
    local.setUint16(28, 0, true);
    const header = new Uint8Array(local.buffer);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    record.setUint16(6, 20, true);
    record.setUint16(8, 0x0800, true);
    record.setUint16(10, 0, true);
    record.setUint16(12, DOS_TIME, true);
    record.setUint16(14, DOS_DATE, true);
    record.setUint32(16, crc, true);
    record.setUint32(20, size, true);
    record.setUint32(24, size, true);
    record.setUint16(28, name.byteLength, true);
    record.setUint32(42, offset, true);
    central.push(new Uint8Array(record.buffer), name);
    parts.push(header, name, entry.bytes);
    offset += header.byteLength + name.byteLength + size;
    if (offset > MAX_TOTAL) throw new RangeError('buildZip: the archive is too large');
  }
  const centralSize = central.reduce((total, part) => total + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((total, part) => total + part.byteLength, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

export interface ReadZipEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** Reads a STORED archive written by `buildZip` (for the tests and for verification), checking each CRC. */
export function readZip(archive: Uint8Array): readonly ReadZipEntry[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const endAt = archive.byteLength - 22;
  if (endAt < 0 || view.getUint32(endAt, true) !== 0x06054b50) throw new TypeError('not a zip');
  const count = view.getUint16(endAt + 10, true);
  let at = view.getUint32(endAt + 16, true);
  const decoder = new TextDecoder();
  const entries: ReadZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new TypeError('bad central directory');
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const localAt = view.getUint32(at + 42, true);
    const name = decoder.decode(archive.subarray(at + 46, at + 46 + nameLength));
    const dataAt =
      localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
    const bytes = archive.subarray(dataAt, dataAt + size);
    if (crc32(bytes) !== crc) throw new TypeError('bad crc');
    entries.push({ name, bytes: new Uint8Array(bytes) });
    at += 46 + nameLength;
  }
  return entries;
}
