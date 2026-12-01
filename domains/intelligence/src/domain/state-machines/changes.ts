/**
 * Minted changes (FIX-INT-003 decision D-2; "Controllers MUST NOT set status fields directly",
 * specification section 5). Every change a state-machine operation returns is frozen and registered
 * here; the repositories' `saveProjectionState` and `saveExperimentState` refuse any change that is
 * not registered. A change cannot be built by hand, copied (a spread is a new object) or altered (it
 * is frozen). The FIX-ENG-003 D-2, FIX-ECO-003 D-2 and FIX-GROW-003 D-2 pattern.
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
