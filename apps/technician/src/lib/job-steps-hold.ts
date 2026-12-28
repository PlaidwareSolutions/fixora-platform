import { useLayoutEffect, useSyncExternalStore } from 'react';

/**
 * Whether the links between a job's pages are held. The step list stands above the screen that
 * sends, so the screen says when: while a send or a read after it is in flight, and once the job is
 * completed (FIX-TECH-010 D-1, FIX-TECH-012 D-1). Several screens can hold at once while one page
 * replaces another; the links are free when none does.
 */
export interface StepsHold {
  hold(): () => void;
  held(): boolean;
  subscribe(listener: () => void): () => void;
}

export function createStepsHold(): StepsHold {
  const holders = new Set<object>();
  const listeners = new Set<() => void>();
  const changed = (before: boolean): void => {
    if (before === holders.size > 0) return;
    for (const listener of [...listeners]) listener();
  };
  return Object.freeze({
    hold: () => {
      const before = holders.size > 0;
      const token = {};
      holders.add(token);
      changed(before);
      return () => {
        const then = holders.size > 0;
        holders.delete(token);
        changed(then);
      };
    },
    held: () => holders.size > 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}

const stepsHold = createStepsHold();

/** For the screen: holds the links while `held` is true, from the same paint on. */
export function useHoldJobSteps(held: boolean): void {
  useLayoutEffect(() => (held ? stepsHold.hold() : undefined), [held]);
}

/** For the list. */
export function useJobStepsHeld(): boolean {
  return useSyncExternalStore(
    (listener) => stepsHold.subscribe(listener),
    () => stepsHold.held(),
    () => false,
  );
}
