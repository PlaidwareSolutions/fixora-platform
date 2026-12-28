import type { ApiFailure, ClientState } from '@fixora/api-client';

/**
 * The state of the out-of-area choices of the address screen (FIX-HO-002 D6), kept as one value so
 * leaving the outcome view or changing the ZIP clears everything that belonged to the old address in
 * one place. Consent already granted is a fact in the consent ledger, not a screen choice, so it
 * is kept (the person can still withdraw it on the waitlist page).
 */
export interface Failure {
  readonly state: ClientState;
  readonly failure: ApiFailure;
  readonly retryAfterMs?: number | undefined;
}

/** What is left of a failure once the person has settled the conflict it told of. */
export const withoutConflict = <F extends Failure>(failure: F | undefined): F | undefined =>
  failure?.state === 'conflict' ? undefined : failure;

export interface OutState {
  readonly consentChecked: boolean;
  readonly consentGranted: boolean;
  readonly joined: boolean;
  readonly joinFailure: Failure | undefined;
  /** An answer said "joined" and the server's state does not say so. */
  readonly joinUnconfirmed: boolean;
  readonly createFailure: Failure | undefined;
  /** The area opened while the person was on the waitlist offer (HOME_WAITLIST_AREA_SERVED). */
  readonly areaServed: boolean;
}

export const INITIAL_OUT_STATE: OutState = Object.freeze({
  consentChecked: false,
  consentGranted: false,
  joined: false,
  joinFailure: undefined,
  joinUnconfirmed: false,
  createFailure: undefined,
  areaServed: false,
});

/** A new address (leaving the outcome view, or a changed ZIP): nothing of the old one carries over. */
export function forNewAddress(state: OutState): OutState {
  return { ...INITIAL_OUT_STATE, consentGranted: state.consentGranted };
}

/** Consent was granted but the person is not on the waitlist: the withdraw path must be shown. */
export function consentWithoutEntry(state: OutState): boolean {
  return state.consentGranted && !state.joined;
}
