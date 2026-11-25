/**
 * Minted changes (FIX-COM-003 decision D-21, review M3: no payment or payout state is writable except
 * through an operation; the FIX-ENG-003 pattern). Every root change an operation returns is frozen
 * and registered here; `savePayment` and `savePayout` refuse any change that is not registered, with
 * a `TypeError` before any statement. A change cannot be built by hand, copied (a spread is a new
 * object) or altered (it is frozen). Each change also names the state it was computed from, and the
 * save applies it only to a row still in that state.
 *
 * `mintChange` is for the state-machine operations only: `sources.test.ts` holds that no other
 * production source names it. Repository tests mint their persistence probes through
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
