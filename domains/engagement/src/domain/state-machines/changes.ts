/**
 * Minted changes (FIX-ENG-003 decision D-2, AC-3: no status column is writable except through an
 * operation). Every change a state-machine operation returns is frozen and registered here; the
 * repositories' `saveNotification` and `saveReview` refuse any change that is not registered. A
 * change cannot be built by hand, copied (a spread is a new object) or altered (it is frozen).
 *
 * `mintChange` is for the state-machine operations only: `sources.test.ts` holds that no other
 * production source imports it. Repository tests mint their persistence probes through
 * `minted.test-support.ts`, which the same scan keeps out of production code.
 */

const MINTED = new WeakSet<object>();

export function mintChange<T extends object>(change: T): Readonly<T> {
  const frozen = Object.freeze(change);
  MINTED.add(frozen);
  return frozen;
}

/** True only for a change an operation returned, unchanged. */
export function isMintedChange(value: unknown): boolean {
  return typeof value === 'object' && value !== null && MINTED.has(value);
}
