/**
 * Shows a file the person just chose or recorded, from the memory of this page (FIX-HO-005). A photo
 * is drawn on a canvas and needs no address at all. A clip can only play from an address, so this is
 * the one module that makes one: it names memory of this page, reaches no network, is stored nowhere,
 * and is dropped as soon as the preview closes. `media-src blob:` is allowed on the capture page only.
 */
export function attachClip(element: HTMLMediaElement, blob: Blob): () => void {
  const address = URL.createObjectURL(blob);
  element.src = address;
  return () => {
    element.removeAttribute('src');
    element.load();
    URL.revokeObjectURL(address);
  };
}

export type PreviewKind = 'photo' | 'video' | 'audio';

export function previewKind(contentType: string): PreviewKind {
  if (contentType.startsWith('image/')) return 'photo';
  return contentType.startsWith('audio/') ? 'audio' : 'video';
}
