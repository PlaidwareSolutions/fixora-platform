'use client';

import { useCallback, useEffect, useState } from 'react';

/** Often enough for a minute on the screen, and no more. */
export const NOW_REFRESH_MS = 30_000;

/** The browser's clock, read again while the page stays open and whenever `readClock` is called. */
export function useNow(): readonly [Date, () => void] {
  const [now, setNow] = useState(() => new Date());
  const readClock = useCallback(() => {
    setNow(new Date());
  }, []);
  useEffect(() => {
    const timer = setInterval(readClock, NOW_REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [readClock]);
  return [now, readClock] as const;
}
