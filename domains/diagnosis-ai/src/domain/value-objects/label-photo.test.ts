import { describe, expect, test } from 'vitest';

import { cleanLabelPhoto } from './label-photo.js';

const text = (value: string): number[] => [...new TextEncoder().encode(value)];
const has = (bytes: Uint8Array | undefined, value: string): boolean =>
  new TextDecoder('latin1').decode(bytes).includes(value);

const segment = (marker: number, body: readonly number[]): number[] => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 0xff,
  ...body,
];
const TABLE = segment(0xdb, [0, 1, 2, 3]);
const FRAME = segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
// stuffing (FF 00) and a restart marker (FF D0) belong to the compressed data
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 9, 0xff, 0x00, 8, 0xff, 0xd0, 7];
const END = [0xff, 0xd9];
const GPS = segment(0xe1, text('Exif\0\0GPSLatitude=51.5'));

const chunk = (name: string, body: readonly number[]): number[] => [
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
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEAD = chunk('IHDR', new Array<number>(13).fill(1));
const DATA = chunk('IDAT', [5, 6, 7]);
const LAST = chunk('IEND', []);

describe('cleanLabelPhoto (FIX-DIAG-013 D-8)', () => {
  test('a JPEG loses its GPS position, comments, unknown parts and whatever follows its end', () => {
    const photo = cleanLabelPhoto(
      Uint8Array.from([
        0xff,
        0xd8,
        ...GPS,
        ...segment(0xe2, text('MPF second image')),
        ...segment(0xfe, text('a comment')),
        ...TABLE,
        0xff, // a fill byte before a marker
        ...FRAME,
        ...SCAN,
        ...GPS, // between two scans of a progressive picture
        ...SCAN,
        ...END,
        0xff,
        0xd8,
        ...GPS,
        ...text('motion video'),
      ]),
    );
    expect(photo?.type).toBe('image/jpeg');
    expect([...(photo?.bytes ?? [])]).toEqual([
      0xff,
      0xd8,
      ...TABLE,
      ...FRAME,
      ...SCAN,
      ...SCAN,
      ...END,
    ]);
    for (const leak of ['GPS', 'MPF', 'comment', 'video'])
      expect(has(photo?.bytes, leak)).toBe(false);
  });

  test('a PNG loses its EXIF, text, time and unknown parts and whatever follows its end', () => {
    const photo = cleanLabelPhoto(
      Uint8Array.from([
        ...PNG,
        ...HEAD,
        ...chunk('eXIf', text('GPSLatitude')),
        ...chunk('iTXt', text('XMP')),
        ...chunk('tIME', [1]),
        ...DATA,
        ...LAST,
        ...text('trailer'),
      ]),
    );
    expect(photo?.type).toBe('image/png');
    expect([...(photo?.bytes ?? [])]).toEqual([...PNG, ...HEAD, ...DATA, ...LAST]);
  });

  test('the answer is a copy: changing the file later changes nothing', () => {
    const file = Uint8Array.from([0xff, 0xd8, ...FRAME, ...SCAN, ...END]);
    const photo = cleanLabelPhoto(file);
    file.fill(0);
    expect(photo?.bytes[0]).toBe(0xff);
  });

  test.each<[string, readonly number[]]>([
    ['another format', text('%PDF-1.7')],
    ['a JPEG cut off in its data', [0xff, 0xd8, ...FRAME, ...SCAN]],
    ['a JPEG part longer than the file', [0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1]],
    ['a JPEG part shorter than its own length', [0xff, 0xd8, 0xff, 0xe1, 0, 1, ...END]],
    ['a JPEG with no picture', [0xff, 0xd8, ...GPS, ...END]],
    ['a JPEG with bytes between its parts', [0xff, 0xd8, 0xff, 0xfe, 0, 2, 7, ...FRAME, ...END]],
    ['a PNG with no end', [...PNG, ...HEAD, ...DATA]],
    ['a PNG with no picture', [...PNG, ...HEAD, ...LAST]],
    [
      'a PNG part longer than the file',
      [...PNG, 0xff, 0xff, 0xff, 0xff, ...text('IDAT'), 0, 0, 0, 0],
    ],
  ])('%s is refused', (_name, bytes) => {
    expect(cleanLabelPhoto(Uint8Array.from(bytes))).toBeUndefined();
  });
});
