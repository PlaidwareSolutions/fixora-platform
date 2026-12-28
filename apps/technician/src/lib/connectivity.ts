/**
 * Whether the device says it is online (FIX-TECH-005). Only a device hint: `false` means the tap is
 * queued locally, never that the server was reached or not. Unknown (no `navigator`) reads as online.
 */
export function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine;
}

/** Tells when the device's word changes. It carries nothing and asks for nothing by itself. */
export function onLineChange(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}
