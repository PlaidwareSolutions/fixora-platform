/**
 * What the dispatch workbench offers for a request (FIX-OPSW-006 D-4): a presentation copy of the
 * state rules of Marketplace Fulfillment's staff commands (the transition table in
 * `domains/marketplace-fulfillment/src/domain/state-machines/transitions.ts` and the extra state
 * checks of `offerJob` and of the manual assignment), read from the state the server returned. It
 * grants nothing: the server decides every command, eligibility included, and its refusal is shown.
 * `offer.test.ts` reads the domain's sources and fails if this copy drifts from them.
 */

export type DispatchAction =
  | 'start_matching'
  | 'generate_candidates'
  | 'offer'
  | 'escalate'
  | 'assign'
  | 'ask_customer'
  | 'take_over'
  | 'record_contact'
  | 'close_asked';

const OFFERS: Readonly<Record<string, readonly DispatchAction[]>> = Object.freeze({
  // startMatching: CREATED -> MATCHING
  CREATED: Object.freeze(['start_matching'] as const),
  // generateMatchCandidates (beginOffering from MATCHING); escalateManualDispatch
  MATCHING: Object.freeze(['generate_candidates', 'escalate'] as const),
  // offerJob refuses anything but OFFERING (REQUEST_NOT_OFFERING); escalateManualDispatch
  OFFERING: Object.freeze(['offer', 'escalate'] as const),
  // assignTechnician refuses anything but MANUAL_DISPATCH (REQUEST_NOT_MANUAL_DISPATCH)
  // recordHomeownerContact and closeServiceRequestBeforeWork (G-FUL-002-1, Q7a): MANUAL_DISPATCH only,
  // and so is askHomeowner (G-ID-009-4)
  MANUAL_DISPATCH: Object.freeze([
    'assign',
    'ask_customer',
    'record_contact',
    'close_asked',
  ] as const),
  // takeOverServiceRequest (FIX-FUL-008): ASSIGNED or SCHEDULED -> MANUAL_DISPATCH
  ASSIGNED: Object.freeze(['take_over'] as const),
  SCHEDULED: Object.freeze(['take_over'] as const),
});

/** The staff commands offered for a request in this state; an unknown state offers none. */
export function dispatchOffer(state: string): readonly DispatchAction[] {
  return Object.hasOwn(OFFERS, state) ? (OFFERS[state] ?? []) : [];
}
