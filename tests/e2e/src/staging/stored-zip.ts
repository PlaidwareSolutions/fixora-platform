/**
 * A reader for the privacy export archive (FIX-ID-006 Part C): one zip whose entries are STORED
 * (no compression), written by `buildZip` in Customer & Identity. The Staging proof reads the
 * archive's own central directory instead of searching raw bytes, so a name in the directory can
 * never stand for the content. A compressed entry or a malformed archive throws, naming the reason.
 */
export interface StoredEntry {
  readonly name: string;
  readonly text: string;
}

export function readStoredZip(archive: Uint8Array): readonly StoredEntry[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const decoder = new TextDecoder();
  let end = -1;
  for (let i = archive.length - 22; i >= 0 && i >= archive.length - 22 - 0xffff; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('the export is not a zip archive');
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const entries: StoredEntry[] = [];
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50)
      throw new Error('the zip directory is malformed');
    const method = view.getUint16(offset + 10, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(archive.subarray(offset + 46, offset + 46 + nameLength));
    if (method !== 0)
      throw new Error(`the zip entry ${name} is compressed; the reader needs stored`);
    const dataStart =
      local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    entries.push({ name, text: decoder.decode(archive.subarray(dataStart, dataStart + size)) });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
