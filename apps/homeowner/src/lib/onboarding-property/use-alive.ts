'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * Whether the screen is still mounted. A person who changes (a different person signing in over an
 * expired session remounts the screen) must not have the earlier person's pending request continue
 * with its data (FIX-HO-002 review L1): every continuation after an `await` asks first.
 */
export function useAlive(): () => boolean {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return useCallback(() => alive.current, []);
}
