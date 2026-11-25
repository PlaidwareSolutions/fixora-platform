/**
 * Review M3 (FIX-TECH-007): only the LATEST of several overlapping reads may apply its answer. Each
 * read takes a token from `begin()`; when its answer lands it applies it only if `isLatest(token)`.
 * An older read that lands after a newer one is dropped, so a stale answer never overwrites a newer
 * one (one shared "still mounted" flag cannot tell them apart: every new read sets it again).
 */
export interface ReadGate {
  begin(): number;
  isLatest(token: number): boolean;
  /** No read may apply any more (the screen is gone). */
  close(): void;
}

export function createReadGate(): ReadGate {
  let last = 0;
  let closed = false;
  return Object.freeze({
    begin: () => {
      closed = false;
      last += 1;
      return last;
    },
    isLatest: (token: number) => !closed && token === last,
    close: () => {
      closed = true;
    },
  });
}
