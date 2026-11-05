/**
 * An in-flight guard (FIX-HO-004 review MINOR 5): while one run is pending a second call does not
 * start another, so a double press, or a retry pressed during a retry, cannot send two requests.
 * The guard is released when the run settles, whether it resolves or rejects.
 */
export interface Guard {
  /** Runs `work` unless a run is pending; resolves `undefined` (and runs nothing) when one is. */
  run<T>(work: () => Promise<T>): Promise<T | undefined>;
  readonly pending: boolean;
}

export function createGuard(): Guard {
  let pending = false;
  return {
    get pending() {
      return pending;
    },
    async run<T>(work: () => Promise<T>): Promise<T | undefined> {
      if (pending) return undefined;
      pending = true;
      try {
        return await work();
      } finally {
        pending = false;
      }
    },
  };
}
