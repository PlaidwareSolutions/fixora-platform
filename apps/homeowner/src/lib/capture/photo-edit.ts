/**
 * Turning and cropping a photo before it is sent (FIX-HO-005). The numbers are pure and tested; the
 * drawing happens on a canvas of this page. The edited photo is a new file that replaces the chosen
 * one, so the original never leaves the device. A canvas copy also carries no camera details
 * (place, device, time) of the original.
 */
export interface PhotoEdit {
  /** Quarter turns to the right, 0 to 3. */
  readonly turns: number;
  /** How much of each side is cut away, in percent of the turned photo. */
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const NO_EDIT: PhotoEdit = Object.freeze({ turns: 0, top: 0, right: 0, bottom: 0, left: 0 });
/** At most this much of one side goes, so a tenth of the photo always stays in each direction. */
export const MAX_CROP = 45;
/** Browsers refuse a canvas over about 16 million points; a phone photo larger than this is made smaller. */
export const MAX_SIDE = 4096;

export function turned(edit: PhotoEdit, by: 1 | -1): PhotoEdit {
  const turns = (edit.turns + by + 4) % 4;
  // the cut sides turn with the photo, so what the person cut away stays away
  return by === 1
    ? { turns, top: edit.left, right: edit.top, bottom: edit.right, left: edit.bottom }
    : { turns, top: edit.right, right: edit.bottom, bottom: edit.left, left: edit.top };
}

export function isEdited(edit: PhotoEdit): boolean {
  return edit.turns !== 0 || edit.top + edit.right + edit.bottom + edit.left > 0;
}

export interface PhotoPlan {
  readonly width: number;
  readonly height: number;
  /** Where the middle of the whole turned photo lies on the canvas. */
  readonly centreX: number;
  readonly centreY: number;
  readonly scale: number;
}

export function planPhoto(
  width: number,
  height: number,
  edit: PhotoEdit,
  maxSide: number = MAX_SIDE,
): PhotoPlan {
  const sideways = edit.turns % 2 === 1;
  const fullWidth = sideways ? height : width;
  const fullHeight = sideways ? width : height;
  const keptWidth = (fullWidth * (100 - edit.left - edit.right)) / 100;
  const keptHeight = (fullHeight * (100 - edit.top - edit.bottom)) / 100;
  const scale = Math.min(1, maxSide / Math.max(keptWidth, keptHeight));
  return {
    width: Math.max(1, Math.round(keptWidth * scale)),
    height: Math.max(1, Math.round(keptHeight * scale)),
    centreX: (fullWidth / 2 - (fullWidth * edit.left) / 100) * scale,
    centreY: (fullHeight / 2 - (fullHeight * edit.top) / 100) * scale,
    scale,
  };
}

/** Draws the photo with the edit; false when the browser gives no canvas. */
export function drawPhoto(
  canvas: HTMLCanvasElement,
  photo: ImageBitmap,
  edit: PhotoEdit,
  maxSide?: number,
): boolean {
  const context = canvas.getContext('2d');
  if (context === null) return false;
  const plan = planPhoto(photo.width, photo.height, edit, maxSide);
  canvas.width = plan.width;
  canvas.height = plan.height;
  context.translate(plan.centreX, plan.centreY);
  context.rotate((edit.turns * Math.PI) / 2);
  context.scale(plan.scale, plan.scale);
  context.drawImage(photo, -photo.width / 2, -photo.height / 2);
  return true;
}

/** The edited photo keeps its type when a canvas can write it and the server takes it. */
export function outputType(original: string, allowed: readonly string[]): string | undefined {
  const writable = ['image/jpeg', 'image/png', 'image/webp'].filter((t) => allowed.includes(t));
  return writable.includes(original) ? original : writable[0];
}

export async function editedPhoto(
  photo: ImageBitmap,
  edit: PhotoEdit,
  type: string,
): Promise<Blob | undefined> {
  const canvas = document.createElement('canvas');
  if (!drawPhoto(canvas, photo, edit)) return undefined;
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        resolve(blob ?? undefined);
      },
      type,
      0.92,
    );
  });
}
