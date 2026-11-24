import { describe, expect, test } from 'vitest';

import { bytes, heifHeader, jpegHeader, pngHeader } from '../../test-support/photo-headers.js';
import { sniffImage } from './image-header.js';

/**
 * FIX-DIAG-009 security review M1 and M4: photos are judged from their headers, built here byte by
 * byte (no third-party media). A JPEG or PNG declares its size before any pixel; a HEIC photo is an
 * ISO BMFF file whose `ftyp` names an HEVC-coded HEIF brand.
 */
describe('sniffImage', () => {
  test('a JPEG declares its size after any EXIF; a PNG in its IHDR', () => {
    expect(sniffImage(jpegHeader(4032, 3024, 20_000))).toEqual({
      format: 'jpeg',
      width: 4032,
      height: 3024,
    });
    expect(sniffImage(pngHeader(640, 480))).toEqual({ format: 'png', width: 640, height: 480 });
  });

  test('a dimension bomb is read as declared, so the caller refuses it before any decode', () => {
    expect(sniffImage(jpegHeader(65_535, 65_535))).toEqual({
      format: 'jpeg',
      width: 65_535,
      height: 65_535,
    });
    expect(sniffImage(pngHeader(1_000_000, 1_000_000))).toEqual({
      format: 'png',
      width: 1_000_000,
      height: 1_000_000,
    });
  });

  test('HEIC brands are HEIC; AVIF, an MP4 or a QuickTime file are not photos', () => {
    expect(sniffImage(heifHeader('heic', ['mif1', 'heic']))).toEqual({ format: 'heic' });
    expect(sniffImage(heifHeader('mif1', ['mif1', 'heix']))).toEqual({ format: 'heic' });
    expect(sniffImage(heifHeader('avif', ['mif1', 'avif']))).toBeUndefined();
    expect(sniffImage(heifHeader('isom', ['isom', 'iso2', 'avc1', 'mp41']))).toBeUndefined();
    expect(sniffImage(heifHeader('qt  ', ['qt  ']))).toBeUndefined();
  });

  test('a header that starts like a photo but cannot be read is malformed; anything else is not a photo', () => {
    expect(sniffImage(bytes([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toEqual({
      format: 'jpeg',
      malformed: true,
    });
    expect(sniffImage(jpegHeader(0, 100))).toEqual({ format: 'jpeg', malformed: true });
    expect(sniffImage(pngHeader(1, 1).subarray(0, 20))).toEqual({ format: 'png', malformed: true });
    expect(sniffImage(bytes('%PDF-1.7\n'))).toBeUndefined();
    expect(sniffImage(new Uint8Array(0))).toBeUndefined();
  });
});
