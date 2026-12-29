'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The numbered reads of one screen. `again` starts a new one; `reread` does too and answers a promise
 * that is settled once that read, or a newer one, has answered, whatever it answered, or the page is
 * gone. The reader says with `settled` which read has answered.
 */
export function useAttempts() {
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const waiting = useRef<{ readonly attempt: number; readonly settle: () => void }[]>([]);
  const again = useCallback(() => {
    latest.current += 1;
    setAttempt(latest.current);
  }, []);
  /** Settles the waits for this read or an earlier one; an older read says nothing about a newer. */
  const settled = useCallback((upTo: number) => {
    const done = waiting.current.filter((wait) => wait.attempt <= upTo);
    waiting.current = waiting.current.filter((wait) => wait.attempt > upTo);
    for (const wait of done) wait.settle();
  }, []);
  const reread = useCallback((): Promise<void> => {
    again();
    return new Promise((settle) => {
      waiting.current.push({ attempt: latest.current, settle });
    });
  }, [again]);
  // nobody waits for a page that is gone
  useEffect(
    () => () => {
      settled(Infinity);
    },
    [settled],
  );
  return { attempt, again, reread, settled };
}
