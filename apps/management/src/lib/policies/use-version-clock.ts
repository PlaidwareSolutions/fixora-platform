'use client';

import { useEffect, useState } from 'react';

import { clockOf, nextBoundary } from './lifecycle';
import type { VersionSummary } from './use-policies';

/** The longest wait a browser timer holds; a later moment is waited for in parts. */
const LONGEST = 2_147_483_647;

/**
 * The one moment a page tells its versions' periods by: the list, the headings and what a step says
 * before it is confirmed. A page left open is drawn again at the next start or end, by one timer set
 * for that moment (at once when it has already gone by); nothing is asked of the server for it.
 */
export function useVersionClock(versions: readonly VersionSummary[]): number {
  const [device, setDevice] = useState(() => Date.now());
  const now = clockOf(versions, device);
  useEffect(() => {
    const next = nextBoundary(versions, now);
    if (next === undefined) return;
    const timer = window.setTimeout(
      () => {
        setDevice(Date.now());
      },
      Math.min(Math.max(0, next - Date.now()), LONGEST),
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [versions, now]);
  return now;
}
