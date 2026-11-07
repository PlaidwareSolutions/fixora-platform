import { POLL } from '../status/polling';

/**
 * How often a shown result asks again whether a stop was recorded since (FIX-HO-007 M3): the
 * ceiling of the progress screen's refresh, an engineering setting and not a business value. `undefined`
 * means no timer: nothing shown yet, a failed first load, or a stop already on screen. A hidden page
 * does not read (the hook checks visibility; the return to the app reads at once).
 */
export function resultRefreshMs(state: {
  readonly phase: string;
  readonly stopped?: boolean;
}): number | undefined {
  if (state.phase !== 'success' || state.stopped === true) return undefined;
  return POLL.ceilingMs;
}
