import { describe, expect, it } from 'vitest';

import { type PhotoParts, photoParts, photoTypeOf } from './photo-parts.js';

const text = (value: string): number[] => Array.from(value, (c) => c.charCodeAt(0));
const part = (marker: number, body: readonly number[]): number[] => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 0xff,
  ...body,
];
const PLACE = 'PLACE 41.2 N';
/** An EXIF part with a turn (when given) beside something private. */
const exif = (turn?: number, little = false): number[] => {
  const n16 = (v: number) => (little ? [v & 0xff, v >> 8] : [v >> 8, v & 0xff]);
  const n32 = (v: number) => (little ? [...n16(v), 0, 0] : [0, 0, ...n16(v)]);
  const entries = [
    [...n16(0x010f), ...n16(2), ...n32(4), ...text('CAM\0')],
    ...(turn === undefined ? [] : [[...n16(0x0112), ...n16(3), ...n32(1), ...n16(turn), 0, 0]]),
  ];
  return part(0xe1, [
    ...text(`Exif\0\0${little ? 'II' : 'MM'}`),
    ...n16(42),
    ...n32(8),
    ...n16(entries.length),
    ...entries.flat(),
    ...n32(0),
    ...text(PLACE),
  ]);
};
const QUANT = part(0xdb, [0, 1, 2, 3]);
const HUFF = part(0xc4, [0, 9, 9]);
const FRAME = part(0xc0, [8, 0, 20, 0, 40, 1, 1, 0x11, 0]);
// stuffing, a restart and a fill byte inside the compressed data do not end it
const SCAN = [
  ...part(0xda, [1, 1, 0, 0, 63, 0]),
  5,
  0xff,
  0x00,
  6,
  0xff,
  0xd0,
  7,
  0xff,
  0xff,
  0x00,
];
const jpeg = (...middle: number[][]): Uint8Array<ArrayBuffer> =>
  Uint8Array.from([0xff, 0xd8, ...middle.flat(), 0xff, 0xd9]);
const whole = (made: PhotoParts | undefined): number[] | undefined =>
  made?.parts.flatMap((p) => [...p]);
const asText = (bytes: readonly number[] | undefined): string =>
  String.fromCharCode(...(bytes ?? []));

describe('a photo without what the phone wrote beside it', () => {
  it('keeps the picture of a JPEG byte for byte and nothing else', () => {
    const bare = jpeg(QUANT, HUFF, FRAME, SCAN);
    const file = Uint8Array.from([
      ...jpeg(
        part(0xe0, text('JFIF')),
        exif(),
        part(0xe1, text(`http://ns.adobe.com/xap/1.0/ ${PLACE}`)),
        part(0xe2, text(`ICC ${PLACE}`)),
        part(0xed, text(PLACE)),
        part(0xfe, text(PLACE)),
        QUANT,
        HUFF,
        FRAME,
        part(0xfe, text(PLACE)),
        SCAN,
      ),
      // a second picture and a clip after the end
      ...jpeg(exif(), QUANT, FRAME, SCAN),
      ...text(`ftypmp42 ${PLACE}`),
    ]);
    const made = photoParts(file);
    expect(made?.type).toBe('image/jpeg');
    expect(whole(made)).toEqual([...bare]);
    // the same again, and only views of what was given
    expect(whole(photoParts(Uint8Array.from(whole(made) ?? [])))).toEqual([...bare]);
    for (const view of made?.parts ?? []) expect(view.buffer).toBe(file.buffer);
  });

  it('keeps the part that says how the colours are stored, and only in its one short form', () => {
    const adobe = [...text('Adobe'), 0, 100, 0, 0, 0, 0, 0];
    const file = jpeg(part(0xee, adobe), QUANT, FRAME, SCAN);
    expect(whole(photoParts(file))).toEqual([...file]);
    for (const other of [[...adobe, ...text(PLACE)], text('Other1234567')]) {
      expect(whole(photoParts(jpeg(part(0xee, other), QUANT, FRAME, SCAN)))).toEqual([
        ...jpeg(QUANT, FRAME, SCAN),
      ]);
    }
  });

  it('keeps several scans, as a progressive photo has them', () => {
    const file = jpeg(QUANT, part(0xc2, FRAME.slice(4)), HUFF, SCAN, HUFF, SCAN);
    expect(whole(photoParts(file))).toEqual([...file]);
  });

  it.each([
    [6, false],
    [8, true],
    [3, true],
  ])(
    'writes the turn %i anew, so that the photo stays upright, and nothing beside it',
    (turn, little) => {
      const made = whole(photoParts(jpeg(exif(turn, little), QUANT, HUFF, FRAME, SCAN)));
      expect(asText(made)).not.toMatch(/CAM|PLACE/);
      const rest = [...jpeg(QUANT, HUFF, FRAME, SCAN)];
      expect(made).toHaveLength(rest.length + 36);
      // its own reading gives the turn back: cleaning twice changes nothing
      expect(whole(photoParts(Uint8Array.from(made ?? [])))).toEqual(made);
      const at = asText(made).indexOf('Exif');
      expect(made?.[at + 6 + 19]).toBe(turn);
    },
  );

  it.each([[undefined], [1], [0], [9]])('writes no turn for %s', (turn) => {
    expect(whole(photoParts(jpeg(exif(turn), QUANT, HUFF, FRAME, SCAN)))).toEqual([
      ...jpeg(QUANT, HUFF, FRAME, SCAN),
    ]);
  });

  it('takes a broken EXIF part as no turn, never as an error', () => {
    for (const body of [
      'Exif\0\0',
      'Exif\0\0MM',
      'Exif\0\0XX\0\0\0\0\0\0',
      'Exif\0\0II*\0\xff\xff\0\0',
    ]) {
      expect(whole(photoParts(jpeg(part(0xe1, text(body)), QUANT, FRAME, SCAN)))).toEqual([
        ...jpeg(QUANT, FRAME, SCAN),
      ]);
    }
  });

  it('gives nothing for a file that is not a whole JPEG', () => {
    const good = jpeg(QUANT, HUFF, FRAME, SCAN);
    const bad: readonly Uint8Array<ArrayBuffer>[] = [
      good.slice(0, -2), // cut off
      good.slice(0, 12),
      jpeg(QUANT, FRAME), // no picture data
      jpeg(QUANT, SCAN), // no size
      jpeg(FRAME, FRAME, SCAN),
      jpeg(part(0xc0, [8, 0, 0, 0, 40, 1, 1, 0x11, 0]), SCAN), // no height
      jpeg([0x12, 0x34], FRAME, SCAN),
      jpeg([0xff, 0xdb, 0, 1], FRAME, SCAN), // an impossible length
      new Uint8Array(4096).fill(0xff),
      Uint8Array.from(text('not a picture')),
      new Uint8Array(0),
    ];
    for (const file of bad) expect(photoParts(file)).toBeUndefined();
  });

  const chunk = (name: string, body: readonly number[] = []): number[] => [
    0,
    0,
    body.length >> 8,
    body.length & 0xff,
    ...text(name),
    ...body,
    1,
    2,
    3,
    4,
  ];
  const png = (...chunks: number[][]): Uint8Array<ArrayBuffer> =>
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunks.flat()]);
  const HEAD = chunk('IHDR', [0, 0, 0, 40, 0, 0, 0, 20, 8, 2, 0, 0, 0]);
  const DATA = chunk('IDAT', [1, 2, 3]);

  it('keeps the picture of a PNG and nothing else', () => {
    const file = Uint8Array.from([
      ...png(HEAD, chunk('tEXt', text(PLACE)), chunk('tIME', [1]), DATA, DATA, chunk('IEND')),
      ...text(PLACE),
    ]);
    const made = photoParts(file);
    expect(made?.type).toBe('image/png');
    expect(whole(made)).toEqual([...png(HEAD, DATA, DATA, chunk('IEND'))]);
  });

  it('gives nothing for a PNG with a turn of its own, or one that is not whole', () => {
    for (const file of [
      png(HEAD, chunk('eXIf', [1]), DATA, chunk('IEND')),
      png(HEAD, DATA),
      png(HEAD, chunk('IEND')),
      png(HEAD, HEAD, DATA, chunk('IEND')),
      png(DATA, chunk('IEND')),
    ]) {
      expect(photoParts(file)).toBeUndefined();
    }
  });

  it('goes by the first bytes, not by a name', () => {
    expect(photoTypeOf(jpeg())).toBe('image/jpeg');
    expect(photoTypeOf(png())).toBe('image/png');
    expect(photoTypeOf(Uint8Array.from(text('\0\0\0\x18ftypheic')))).toBeUndefined();
  });
});
