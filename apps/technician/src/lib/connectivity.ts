/**
 * Whether the device says it is online (FIX-TECH-005). Only a device hint: `false` means the tap is
 * queued locally, never that the server was reached or not. Unknown (no `navigator`) reads as online.
 */
export function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine;
}

/** Tells a screen that the hint may have changed, so it can show it. Whoever listens sends nothing. */
export function watchConnection(changed: () => void): () => void {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
}
