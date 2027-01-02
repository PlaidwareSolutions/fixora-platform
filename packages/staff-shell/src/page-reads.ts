'use client';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * What the reads of the page that is open do, taken together. A page often reads more than one thing,
 * and some in a part of the page that its "Refresh" does not see. Each of these reads reports here, so
 * that "This page was read again." is only said when all that was read again was read.
 */
export interface PageReads {
  /** At least one is under way. */
  readonly running: boolean;
  /** How many have ended badly so far; more than before means that one has since. */
  readonly failures: number;
}

const running = new Set<object>();
const NONE: PageReads = { running: false, failures: 0 };
let now = NONE;
const watchers = new Set<() => void>();

function changed(failures = now.failures): void {
  if (now.running === running.size > 0 && now.failures === failures) return;
  now = { running: running.size > 0, failures };
  for (const tell of watchers) tell();
}

const watch = (tell: () => void): (() => void) => {
  watchers.add(tell);
  return () => {
    watchers.delete(tell);
  };
};

export const pageReads = (): PageReads => now;

export const usePageReads = (): PageReads => useSyncExternalStore(watch, pageReads, () => NONE);

/**
 * One read of a page: whether it is under way, and whether its last answer was a failure. Both are
 * given in the same render. A part of the page that goes takes its read with it.
 */
export function usePageRead(reading: boolean, failed: boolean): void {
  const [me] = useState(() => ({}));
  const was = useRef(false);
  useLayoutEffect(() => {
    if (!reading) return;
    running.add(me);
    changed();
    return () => {
      running.delete(me);
      changed();
    };
  }, [me, reading]);
  useLayoutEffect(() => {
    if (was.current && !reading && failed) changed(now.failures + 1);
    was.current = reading;
  }, [reading, failed]);
}

/** One read may start another, a render later: what follows within this time is part of the same. */
const FOLLOWS_MS = 50;

/** `on`, and for a moment after it: a gap that is shorter is not seen. */
export function useHeld(on: boolean): boolean {
  const [held, setHeld] = useState(on);
  if (on && !held) setHeld(true);
  useEffect(() => {
    if (on || !held) return;
    const timer = setTimeout(() => {
      setHeld(false);
    }, FOLLOWS_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [on, held]);
  return on || held;
}
