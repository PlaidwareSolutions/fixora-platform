'use client';

import { useEffect, useState } from 'react';

import { typeWords } from '../lib/evidence';

/** Three times the drawn width: sharp on a phone, and a few kilobytes instead of the whole photo. */
export const PREVIEW_WIDTH = 240;

/** One photo is decoded at a time: a phone holds four full ones only with difficulty. */
let line: Promise<unknown> = Promise.resolve();

/** A small copy of the photo as a `data:` picture, or nothing when this browser cannot draw it. */
async function smallCopy(file: Blob, wanted: () => boolean): Promise<string | undefined> {
  if (!wanted()) return undefined;
  const bitmap = await createImageBitmap(file, { resizeWidth: PREVIEW_WIDTH });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = PREVIEW_WIDTH;
    canvas.height = Math.max(1, Math.round((bitmap.height * PREVIEW_WIDTH) / bitmap.width));
    const pen = canvas.getContext('2d');
    if (pen === null) return undefined;
    pen.fillStyle = '#fff'; // a see-through picture stands on white
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    bitmap.close();
  }
}

/**
 * A small look at a photo that waits on this page, so the person sends the right one. It is a small
 * copy made in this page's memory: nothing is kept on the device, and what is sent is the photo as
 * the device made it, never this copy. A type this browser cannot draw (HEIC in most of them) shows
 * its name instead.
 */
export function PhotoPreview({
  file,
  type,
  alt,
}: {
  readonly file: Blob;
  readonly type: string;
  readonly alt: string;
}) {
  const [picture, setPicture] = useState<{ readonly of: Blob; readonly src: string }>();
  useEffect(() => {
    if (!type.startsWith('image/')) return undefined;
    let wanted = true;
    line = line
      .then(() => smallCopy(file, () => wanted))
      .then((src) => {
        if (wanted && src !== undefined) setPicture({ of: file, src });
      })
      .catch(() => undefined); // not a picture this browser can draw: its type is shown
    return () => {
      wanted = false;
    };
  }, [file, type]);
  if (picture?.of !== file) {
    return (
      <span className="photo-preview" aria-hidden="true">
        {typeWords(type)}
      </span>
    );
  }
  return (
    <span className="photo-preview" data-testid="photo-preview">
      {/* eslint-disable-next-line @next/next/no-img-element -- a picture in this page's memory: there is no address to optimise */}
      <img src={picture.src} alt={alt} />
    </span>
  );
}
