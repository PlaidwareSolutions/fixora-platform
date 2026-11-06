import { viewOf } from './steps';

/**
 * How often the progress screen asks again (FIX-HO-006 D1). There is no stream: each refresh is one
 * `GET` that returns, so no request stays open for the analysis. These are engineering settings,
 * not business values and not a promise to the person: the first read follows a settled one after
 * `firstMs`, doubling while nothing changed up to `ceilingMs`, and starting over when the case
 * moves. The screen also asks again on return to the app, when the device is online again and when
 * the person presses "Try again" (the revalidating-load rule of FIX-HO-003).
 */
export const POLL = Object.freeze({ firstMs: 5_000, ceilingMs: 60_000, factor: 2 });

/** The wait after `unchanged` settled reads in a row that showed the same version. */
export function nextDelayMs(unchanged: number): number {
  const steps = Math.max(0, Math.floor(unchanged));
  // stop doubling once the ceiling is reached, so a long wait cannot overflow the exponent
  let delay: number = POLL.firstMs;
  for (let i = 0; i < steps && delay < POLL.ceilingMs; i += 1) delay *= POLL.factor;
  return Math.min(delay, POLL.ceilingMs);
}

/**
 * When to ask again: `undefined` for no timer at all. Only a screen that shows a status whose step
 * can still change refreshes by itself; a first load that failed, a failure that is not retryable
 * (the data is dropped), a step that is final and a step waiting for the person's own action never
 * start a timer.
 */
export function nextRefreshMs(
  state: { readonly phase: string; readonly data?: { readonly step: string } },
  unchanged: number,
): number | undefined {
  if (state.phase !== 'success' || state.data === undefined) return undefined;
  return viewOf(state.data.step).polls ? nextDelayMs(unchanged) : undefined;
}

/** The number of settled reads in a row that showed `version`, given the count so far. */
export function nextUnchanged(
  previous: { readonly version: number; readonly unchanged: number } | undefined,
  version: number,
): { readonly version: number; readonly unchanged: number } {
  return previous?.version === version
    ? { version, unchanged: previous.unchanged + 1 }
    : { version, unchanged: 0 };
}
