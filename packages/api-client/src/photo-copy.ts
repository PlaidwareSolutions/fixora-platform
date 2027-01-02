import { movieParts } from './movie-parts.js';
import { photoParts, photoTypeOf } from './photo-parts.js';

/**
 * The copy of a chosen photo or film that may leave this device: picture and sound alone, without
 * what the phone wrote beside them (place, time, device). A JPEG or PNG keeps its picture byte for
 * byte; any other picture (HEIC, for one) is drawn again as JPEG or PNG. A film or a sound recording
 * has to be MP4 or MOV and is never encoded again (`movie-parts.ts`). Any other file, such as a PDF,
 * goes through as it is. Every app that sends such files takes this one copy, before the size and
 * type are declared.
 */

/** Browsers refuse a canvas over about 16 million points. */
const LONGEST_SIDE = 4096;
const QUALITY = 0.92;
/** The brands of the HEIF family, in the first box of the file. */
const HEIF = /^ftyp(hei[cxms]|hev[cxms]|mif[12]|msf1|avi[fs])$/;

/** By the first bytes, or by the given type where they do not name a picture. */
async function kindOf(file: Blob): Promise<'picture' | 'film' | 'other'> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const brand = String.fromCharCode(...head.slice(4));
  if (photoTypeOf(head) !== undefined || HEIF.test(brand)) return 'picture';
  const family = file.type.toLowerCase().split('/')[0];
  if (family === 'image') return 'picture';
  if (brand.startsWith('ftyp')) return 'film';
  return family === 'video' || family === 'audio' ? 'film' : 'other';
}

/** A `File` stays one, with its name and time, so that the same choice is known again. */
function wrap(parts: readonly BlobPart[], type: string, file: Blob): Blob {
  return file instanceof File
    ? new File([...parts], file.name, { type, lastModified: file.lastModified })
    : new Blob([...parts], { type });
}

async function withoutDetails(file: Blob, as: Blob): Promise<Blob | undefined> {
  const made = photoParts(new Uint8Array(await file.arrayBuffer()));
  return made === undefined ? undefined : wrap(made.parts, made.type, as);
}

async function filmCopy(file: Blob): Promise<Blob | undefined> {
  const made = await movieParts(file);
  if (made === undefined) return undefined;
  const brand = await file.slice(8, 12).text();
  const type = /^(video|audio)\//i.test(file.type)
    ? file.type
    : brand === 'qt  '
      ? 'video/quicktime'
      : 'video/mp4';
  return wrap(made, type, file);
}

async function drawnAgain(file: Blob, type: string): Promise<Blob | undefined> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (context === null) return undefined;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const drawn = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, type, QUALITY);
    });
    return drawn ?? undefined;
  } finally {
    bitmap.close();
  }
}

/**
 * `undefined` when the details cannot be taken out here: such a file is never sent, and the person
 * is told. `allowed` is the server's list of types.
 */
export async function photoCopy(file: Blob, allowed: readonly string[]): Promise<Blob | undefined> {
  try {
    const kind = await kindOf(file);
    if (kind === 'other') return file;
    if (kind === 'film') return await filmCopy(file);
    const clean = await withoutDetails(file, file);
    if (clean !== undefined) return clean;
    const type = ['image/jpeg', 'image/png'].find((known) => allowed.includes(known));
    if (type === undefined) return undefined;
    const drawn = await drawnAgain(file, type);
    return drawn === undefined ? undefined : await withoutDetails(drawn, file);
  } catch {
    return undefined;
  }
}
