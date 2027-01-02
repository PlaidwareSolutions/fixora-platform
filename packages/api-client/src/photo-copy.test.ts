import { afterEach, describe, expect, it, vi } from 'vitest';

import { photoCopy } from './photo-copy.js';

const ALLOWED = ['image/heic', 'image/jpeg', 'image/png'];
const chars = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));
const part = (marker: number, body: number[]): number[] => [
  0xff,
  marker,
  0,
  body.length + 2,
  ...body,
];
const PICTURE = [
  ...part(0xdb, [0, 1]),
  ...part(0xc0, [8, 0, 20, 0, 40, 1, 1, 0x11, 0]),
  ...part(0xda, [1, 1, 0, 0, 63, 0]),
  5,
  6,
  0xff,
  0xd9,
];
const BARE = Uint8Array.from([0xff, 0xd8, ...PICTURE]);
const PHOTO = Uint8Array.from([0xff, 0xd8, ...part(0xe1, chars('Exif\0\0PLACE')), ...PICTURE]);
const HEIC = Uint8Array.from([0, 0, 0, 24, ...chars('ftypheic'), ...chars('PLACE')]);
const bytes = async (blob: Blob | undefined) =>
  blob === undefined ? undefined : new Uint8Array(await blob.arrayBuffer());

function browser(drawn: Blob | null, bitmap = { width: 8192, height: 4096 }) {
  const close = vi.fn();
  const draw = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: draw }),
    toBlob: (done: (blob: Blob | null) => void, type: string) => {
      canvas.type = type;
      done(drawn);
    },
    type: '',
  };
  const open = vi.fn(() => Promise.resolve({ ...bitmap, close }));
  vi.stubGlobal('createImageBitmap', open);
  vi.stubGlobal('document', { createElement: () => canvas });
  return { close, canvas, open };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the copy of a photo that may leave the device', () => {
  it('leaves out what the phone wrote, and keeps the picture, the name and the time of the file', async () => {
    const file = new File([PHOTO], 'a.jpg', { type: 'image/jpeg', lastModified: 5 });
    const copy = await photoCopy(file, ALLOWED);
    expect(await bytes(copy)).toEqual(BARE);
    expect(copy).toMatchObject({ name: 'a.jpg', lastModified: 5, type: 'image/jpeg' });
    // a second try with the copy is the same file again
    const again = await photoCopy(copy ?? file, ALLOWED);
    expect(again).toMatchObject({ name: 'a.jpg', lastModified: 5, size: copy?.size });
  });

  it('knows a photo by its bytes, whatever type was given with it', async () => {
    for (const type of ['image/png', 'application/pdf', '']) {
      const copy = await photoCopy(new Blob([PHOTO], { type }), ALLOWED);
      expect(copy?.type).toBe('image/jpeg');
      expect(await bytes(copy)).toEqual(BARE);
    }
  });

  it('gives a file that is neither picture nor film back as it is, without reading it whole', async () => {
    for (const type of ['application/pdf', 'text/plain', '']) {
      const file = new Blob(['%PDF-1.4 x'], { type });
      const whole = vi.spyOn(file, 'arrayBuffer');
      expect(await photoCopy(file, ALLOWED)).toBe(file);
      expect(whole).not.toHaveBeenCalled();
    }
  });

  it('draws another kind of picture again, no larger than a canvas may be', async () => {
    const { canvas, close, open } = browser(new Blob([PHOTO], { type: 'image/jpeg' }));
    for (const type of ['image/heic', '']) {
      const copy = await photoCopy(new Blob([HEIC], { type }), ALLOWED);
      expect(await bytes(copy)).toEqual(BARE);
    }
    expect(open).toHaveBeenCalledWith(expect.anything(), { imageOrientation: 'from-image' });
    expect(canvas).toMatchObject({ width: 4096, height: 2048, type: 'image/jpeg' });
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('gives nothing when the details cannot be taken out: never the file itself', async () => {
    const heic = new Blob([HEIC], { type: 'image/heic' });
    // no way to open it here
    expect(await photoCopy(heic, ALLOWED)).toBeUndefined();
    expect(await photoCopy(new Blob(['x'], { type: 'image/jpeg' }), ALLOWED)).toBeUndefined();
    browser(null);
    expect(await photoCopy(heic, ALLOWED)).toBeUndefined();
    // nothing the server takes could be written
    browser(new Blob([PHOTO]));
    expect(await photoCopy(heic, ['image/heic'])).toBeUndefined();
  });
});
