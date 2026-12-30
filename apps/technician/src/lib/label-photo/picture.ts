/**
 * The picture a label read sends (FIX-TECH-023 D-3, D-9; a copy of the homeowner app's). The phone's photo is drawn again: upright, no larger
 * than the reader needs, as JPEG. So its position, device and time never leave the phone, and a slow
 * connection carries far less. The picture is held in memory only.
 */
export interface LabelPicture {
  /** `data:image/jpeg;base64,...`, for the page to show. */
  readonly url: string;
  /** The same bytes, as the operation takes them. */
  readonly base64: string;
}

/** Small print stays sharp at this size, and the file is about a megabyte or less. */
export const LONGEST_SIDE = 2000;
const QUALITY = 0.85;
const PREFIX = 'data:image/jpeg;base64,';

/** The size to draw at: never larger than the photo, never without a side. */
export function drawnSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, LONGEST_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** `undefined` when this browser cannot open the file as a picture. */
export async function labelPicture(file: Blob): Promise<LabelPicture | undefined> {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const size = drawnSize(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (context === null) return undefined;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const url = canvas.toDataURL('image/jpeg', QUALITY);
    return url.startsWith(PREFIX) && url.length > PREFIX.length
      ? { url, base64: url.slice(PREFIX.length) }
      : undefined;
  } catch {
    return undefined;
  } finally {
    bitmap?.close();
  }
}
