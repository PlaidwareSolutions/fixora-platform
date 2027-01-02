'use client';

import { useCallback, useEffect, useState } from 'react';

import { stillAhead } from './visit-time';

/** How often a page that offers starts looks at the device's clock again (as the offers page does). */
const LOOK_MS = 15_000;

/**
 * The offered starts that are still ahead while the page stays open. `passed` looks at the clock at
 * the moment of sending, so a start that has just gone by is never sent.
 */
export function useAhead(starts: readonly number[]): {
  readonly ahead: readonly number[];
  readonly passed: (startMs: number) => boolean;
} {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, LOOK_MS);
    return () => {
      clearInterval(tick);
    };
  }, []);
  const passed = useCallback((startMs: number): boolean => {
    const at = Date.now();
    setNowMs(at);
    return startMs <= at;
  }, []);
  return { ahead: stillAhead(starts, nowMs), passed };
}
