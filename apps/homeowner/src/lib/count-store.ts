/** One number shown in several places of the frame: in memory only, `undefined` while it is unknown. */
export interface CountStore {
  readonly get: () => number | undefined;
  readonly set: (next: number | undefined) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createCountStore(): CountStore {
  let count: number | undefined;
  const listeners = new Set<() => void>();
  return Object.freeze({
    get: () => count,
    set(next: number | undefined) {
      if (next === count) return;
      count = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
