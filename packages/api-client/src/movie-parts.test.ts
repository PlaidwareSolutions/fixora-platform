import { describe, expect, it } from 'vitest';

import { movieParts } from './movie-parts.js';
import { photoCopy } from './photo-copy.js';

/**
 * Two tiny films made for this test, with an invented place, title and time. The MOV was written by
 * the film library of an Apple computer: a turned HEVC picture, and a second track that notes the
 * place while the film runs, its samples between those of the picture. The MP4 was written by
 * FFmpeg: H.264 and AAC, the index first.
 */
// prettier-ignore
const MOV = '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';
// prettier-ignore
const MP4 = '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';

const PRIVATE = /\+12\.3|PLANTED|2001-02-03|mebx|Core Media|location/;
const bytesOf = (base64: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const textOf = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const clean = async (bytes: Uint8Array<ArrayBuffer>) => {
  const made = await movieParts(new Blob([bytes]));
  return made === undefined ? undefined : new Uint8Array(await new Blob([...made]).arrayBuffer());
};
/** Where the content of the first box of this name starts. */
const inside = (bytes: Uint8Array, name: string, from = 0): number => {
  const at = textOf(bytes).indexOf(name, from);
  expect(at).toBeGreaterThan(0);
  return at + 4;
};
const changed = (base64: string, change: (bytes: Uint8Array<ArrayBuffer>) => void) => {
  const bytes = bytesOf(base64);
  change(bytes);
  return bytes;
};
const rename = (from: string, to: string) => (bytes: Uint8Array<ArrayBuffer>) => {
  bytes.set(
    Array.from(to, (c) => c.charCodeAt(0)),
    inside(bytes, from) - 4,
  );
};
const box = (name: string, content: string): number[] => [
  0,
  0,
  (content.length + 8) >>> 8,
  (content.length + 8) & 255,
  ...Array.from(name + content, (c) => c.charCodeAt(0)),
];

describe('a film without what the phone wrote beside picture and sound', () => {
  it.each([
    ['MOV', MOV],
    ['MP4', MP4],
  ])('keeps the size and the place of every kept byte of a %s', async (_kind, base64) => {
    const film = bytesOf(base64);
    expect(textOf(film)).toMatch(PRIVATE);
    const copy = await clean(film);
    expect(copy).toHaveLength(film.length);
    if (copy === undefined) return;
    expect(textOf(copy)).not.toMatch(PRIVATE);
    // a byte is the one of the film, or empty, or part of the name of an emptied box
    const other = [...copy.keys()].filter((at) => copy[at] !== film[at] && copy[at] !== 0);
    const names = textOf(copy)
      .split('free')
      .slice(0, -1)
      .reduce<number[]>((all, part) => [...all, (all.at(-1) ?? -4) + 4 + part.length], []);
    expect(other.every((at) => names.some((name) => at >= name && at < name + 4))).toBe(true);
    // cleaning twice changes nothing
    expect(await clean(copy)).toEqual(copy);
  });

  it('keeps every sample of picture and sound', async () => {
    const film = bytesOf(MP4);
    const copy = await clean(film);
    const media = inside(film, 'mdat');
    expect(copy?.subarray(media)).toEqual(film.subarray(media));
  });

  it('empties the times of the film and of each track', async () => {
    const film = bytesOf(MP4);
    const copy = (await clean(film)) ?? film;
    for (const name of ['mvhd', 'tkhd', 'mdhd']) {
      const at = inside(film, name) + 4;
      expect(film.subarray(at, at + 8).some((b) => b !== 0)).toBe(true);
      expect([...copy.subarray(at, at + 8)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    }
  });

  it('empties every other part of the file, and what lies unused in the media data', async () => {
    const film = bytesOf(MP4);
    const extra = Uint8Array.from([
      ...film,
      ...box('uuid', 'PLANTED PLACE'),
      ...box('mdat', 'PLANTED REST'),
      ...box('free', 'PLANTED GAP'),
    ]);
    const copy = await clean(extra);
    expect(copy).toHaveLength(extra.length);
    expect(textOf(copy ?? extra)).not.toContain('PLANTED');
  });

  const PLANTED = 'PLANTED PLACE!!!';
  const list = (...content: (string | number | readonly number[])[]): string =>
    content
      .map((c) =>
        typeof c === 'string'
          ? c
          : String.fromCharCode(
              ...(typeof c === 'number'
                ? [c >>> 24, (c >>> 16) & 255, (c >>> 8) & 255, c & 255]
                : c),
            ),
      )
      .join('');
  const part = (name: string, ...content: (string | number | readonly number[])[]): string =>
    String.fromCharCode(...box(name, list(...content)));
  const none = (n: number): string => '\0'.repeat(n);
  /** A film with one track of two samples of four bytes, built here so that any box can hold notes. */
  const built = (
    with_: {
      kind?: string;
      format?: string;
      inFormat?: string;
      maker?: string;
      end?: string;
      table?: string;
      more?: string;
    } = {},
  ): Uint8Array<ArrayBuffer> => {
    const { kind = 'vide', format = 'avc1', inFormat = '', maker = none(4), end = '' } = with_;
    const fields = kind === 'vide' ? 78 : 28;
    const first = part('ftyp', 'qt  ', 0);
    const index = (at: number): string =>
      part(
        'moov',
        part('mvhd', none(26), end.padEnd(10, '\0').slice(0, 10), none(64), end),
        part(
          'trak',
          part('tkhd', none(84), end),
          part('edts', part('elst', 0, 1, none(12), end)),
          part(
            'mdia',
            part('mdhd', none(24), end),
            part('hdlr', none(8), kind, none(12)),
            part(
              'minf',
              kind === 'vide' ? part('vmhd', none(12), end) : part('smhd', none(8), end),
              part('dinf', part('dref', 0, 1, part('url ', 1))),
              part(
                'stbl',
                part('stsd', 0, 1, part(format, none(12), maker, none(fields - 16), inFormat)),
                part('stts', 0, 1, 2, 1, end),
                part('stss', 0, 1, 1, end),
                part('stsc', 0, 1, 1, 2, 1, end),
                part('stsz', 0, 0, 2, 4, 4, end),
                part('stco', 0, 1, at, end),
                with_.table ?? '',
              ),
            ),
          ),
        ),
        with_.more ?? '',
      );
    const at = first.length + index(0).length + 8;
    const film = first + index(at) + part('mdat', 'SAMPLES!');
    return Uint8Array.from(film, (c) => c.charCodeAt(0));
  };

  it.each([
    ['after the end of every table', built({ end: PLANTED })],
    ['as the maker of the encoder', built({ maker: 'PLAN' })],
    ['as the maker of a sound encoder', built({ kind: 'soun', format: 'mp4a', maker: 'PLAN' })],
    ['in an unknown part of the format', built({ inFormat: part('note', PLANTED) })],
    ['in a colour profile', built({ inFormat: part('colr', 'prof', PLANTED) })],
    [
      'after the numbers of the colours',
      built({ inFormat: part('colr', 'nclc', none(6), PLANTED) }),
    ],
    [
      'in the wave of a sound format',
      built({
        kind: 'soun',
        format: 'mp4a',
        inFormat: part(
          'wave',
          part('frma', 'mp4a'),
          part('note', PLANTED),
          part('mp4a', none(4), PLANTED),
          part('\0\0\0\0'),
        ),
      }),
    ],
    [
      'in a group of samples of an unknown kind',
      built({ table: part('sgpd', [1, 0, 0, 0], 'note', 16, 1, PLANTED) }),
    ],
    [
      'after a group of samples of a known kind',
      built({ table: part('sgpd', [1, 0, 0, 0], 'roll', 2, 1, [0, 1], PLANTED) }),
    ],
  ])('empties notes %s', async (_where, film) => {
    expect(textOf(film)).toContain('PLAN');
    const copy = await clean(film);
    expect(copy).toHaveLength(film.length);
    expect(textOf(copy ?? film)).not.toContain('PLAN');
    expect(textOf(copy ?? film)).toContain('SAMPLES!');
  });

  it('keeps what a known format and a known group of samples need', async () => {
    const wave = part('wave', part('frma', 'alac'), part('alac', 'COOKIE'), part('\0\0\0\0'));
    const sound = await clean(built({ kind: 'soun', format: 'alac', inFormat: wave }));
    expect(textOf(sound ?? new Uint8Array())).toContain(wave);
    const groups =
      part('sgpd', [1, 0, 0, 0], 'roll', 2, 1, [0, 1]) + part('sbgp', 0, 'roll', 1, 2, 1);
    expect(textOf((await clean(built({ table: groups }))) ?? new Uint8Array())).toContain(groups);
  });

  it.each(['jpeg', 'text', 'encv', 'mebx'])(
    'refuses a picture track of format %s',
    async (format) => {
      expect(await clean(built({ format }))).toBeUndefined();
      expect(await clean(built({ kind: 'soun', format }))).toBeUndefined();
    },
  );

  it('gives nothing for a film it cannot vouch for', async () => {
    const number =
      (name: string, skip: number, value: number) => (bytes: Uint8Array<ArrayBuffer>) => {
        new DataView(bytes.buffer).setUint32(inside(bytes, name) + skip, value);
      };
    const cases: Record<string, Uint8Array<ArrayBuffer>> = {
      'cut off': bytesOf(MOV).slice(0, -20),
      'no index': changed(MOV, rename('moov', 'free')),
      'no first box': bytesOf(MP4).slice(32),
      'in fragments': Uint8Array.from([...bytesOf(MP4), ...box('moof', '')]),
      'made for fragments': changed(MP4, rename('udta', 'mvex')),
      'two indexes': Uint8Array.from([...bytesOf(MP4), ...box('moov', '')]),
      'no size table': changed(MP4, rename('stsz', 'stz2')),
      'a sample outside the media data': changed(MP4, number('stco', 8, 10)),
      'a sample past the end': changed(MP4, number('stco', 8, 0x7fffffff)),
      'more samples than sizes': changed(MP4, number('stsz', 8, 0x7fffffff)),
      'four thousand million samples of one size': changed(MP4, (bytes) => {
        const view = new DataView(bytes.buffer);
        view.setUint32(inside(bytes, 'stsz') + 4, 2);
        view.setUint32(inside(bytes, 'stsz') + 8, 0xffffffff);
        view.setUint32(inside(bytes, 'stsc') + 12, 0xffffffff);
      }),
      'more chunks than places': changed(MP4, number('stco', 4, 0x7fffffff)),
      'samples kept elsewhere': changed(MP4, number('url ', 0, 0)),
      'a box longer than its parent': changed(MP4, number('tkhd', -8, 0x00ffffff)),
      nothing: new Uint8Array(0),
      'something else': new Uint8Array(4096).fill(7),
    };
    for (const [name, film] of Object.entries(cases)) {
      expect(await clean(film), name).toBeUndefined();
    }
  });

  it('empties a track that has no samples', async () => {
    const track = textOf(built()).slice(textOf(built()).indexOf('trak') - 4);
    const end = track.indexOf('mdat') - 4;
    const nothing = track.slice(0, end).replace(list('stsz', 0, 0, 2), list('stsz', 0, 0, 0));
    const film = built({ more: nothing });
    const copy = await clean(film);
    expect(textOf(film).split('trak')).toHaveLength(3);
    expect(textOf(copy ?? film).split('trak')).toHaveLength(2);
  });

  it('is what photoCopy gives for a film, by its bytes or by its type; never the film itself', async () => {
    const film = new File([bytesOf(MP4)], 'a.mp4', { type: 'video/mp4', lastModified: 5 });
    const copy = await photoCopy(film, []);
    expect(copy).toMatchObject({
      name: 'a.mp4',
      lastModified: 5,
      type: 'video/mp4',
      size: film.size,
    });
    expect(copy).not.toBe(film);
    expect((await photoCopy(new Blob([bytesOf(MOV)]), []))?.type).toBe('video/quicktime');
    expect((await photoCopy(new Blob([bytesOf(MP4)]), []))?.type).toBe('video/mp4');
    for (const type of ['video/webm', 'audio/mpeg']) {
      expect(await photoCopy(new Blob(['not a film this can read'], { type }), [])).toBeUndefined();
    }
  });
});
