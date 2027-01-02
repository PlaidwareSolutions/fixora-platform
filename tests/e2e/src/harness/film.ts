/**
 * The smallest film the capture page takes: one picture track with one made-up sample, padded to
 * `size` bytes. It cannot be played. Notes of a phone can be put into the index and the media data.
 */
export function film(size = 2048, notes = ''): Buffer {
  const numbers = (...values: number[]): Buffer => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, n) => bytes.writeUInt32BE(value, n * 4));
    return bytes;
  };
  const box = (name: string, ...content: Buffer[]): Buffer => {
    const body = Buffer.concat(content);
    return Buffer.concat([numbers(body.length + 8), Buffer.from(name), body]);
  };
  const index = (at: number, sample: number): Buffer =>
    box(
      'moov',
      box('mvhd', Buffer.alloc(100)),
      box(
        'trak',
        box('tkhd', Buffer.alloc(84)),
        box(
          'mdia',
          box('mdhd', Buffer.alloc(24)),
          box('hdlr', numbers(0, 0), Buffer.from('vide'), Buffer.alloc(13)),
          box(
            'minf',
            box('vmhd', Buffer.alloc(12)),
            box('dinf', box('dref', numbers(0, 1), box('url ', numbers(1)))),
            box(
              'stbl',
              box('stsd', numbers(0, 1), box('avc1', Buffer.alloc(78))),
              box('stts', numbers(0, 1, 1, 1)),
              box('stsc', numbers(0, 1, 1, 1, 1)),
              box('stsz', numbers(0, sample, 1)),
              box('stco', numbers(0, 1, at)),
            ),
          ),
        ),
      ),
      box('udta', Buffer.from(notes)),
    );
  const head = box('ftyp', Buffer.from('isom'), numbers(0));
  const at = head.length + index(0, 0).length + 8 + notes.length;
  const sample = Buffer.alloc(size - at, 7);
  return Buffer.concat([head, index(at, sample.length), box('mdat', Buffer.from(notes), sample)]);
}
