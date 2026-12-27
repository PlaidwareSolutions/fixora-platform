'use client';

import { useEffect, useState } from 'react';

import { typeWords } from '../lib/evidence';

/**
 * A small look at a photo that waits on this page, so the person sends the right one. The picture is
 * read into this page's memory and nowhere else: nothing is kept on the device and nothing is sent.
 * It is the photo itself, never a changed copy. A type this browser cannot draw (HEIC in most of
 * them) shows its name instead.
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
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPicture({ of: file, src: reader.result });
    };
    reader.readAsDataURL(file);
    return () => {
      reader.onload = null;
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [file, type]);
  const src = picture?.of === file ? picture.src : undefined;
  if (src === undefined || src === '') {
    return (
      <span className="photo-preview" aria-hidden="true">
        {typeWords(type)}
      </span>
    );
  }
  return (
    <span className="photo-preview" data-testid="photo-preview">
      {/* eslint-disable-next-line @next/next/no-img-element -- a picture in this page's memory: there is no address to optimise */}
      <img
        src={src}
        alt={alt}
        onError={() => {
          setPicture({ of: file, src: '' });
        }}
      />
    </span>
  );
}
