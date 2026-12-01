/**
 * What the dispatch workbench offers for a request (FIX-OPSW-006 D-4): a presentation copy of the
 * state rules of Marketplace Fulfillment's staff commands (the transition table in
 * `domains/marketplace-fulfillment/src/domain/state-machines/transitions.ts` and the extra state
 * checks of `offerJob` and of the manual assignment), read from the state the server returned. It
 * grants nothing: the server decides every command, eligibility included, and its refusal is shown.
 * `offer.test.ts` reads the domain's sources and fails if this copy drifts from them.
 */

export type DispatchAction =
  'start_matching' | 'generate_candidates' | 'offer' | 'escalate' | 'assign' | 'take_over';

const OFFERS: Readonly<Record<string, readonly DispatchAction[]>> = Object.freeze({
  // startMatching: CREATED -> MATCHING
  CREATED: Object.freeze(['start_matching'] as const),
  // generateMatchCandidates (beginOffering from MATCHING); escalateManualDispatch
  MATCHING: Object.freeze(['generate_candidates', 'escalate'] as const),
  // offerJob refuses anything but OFFERING (REQUEST_NOT_OFFERING); escalateManualDispatch
  OFFERING: Object.freeze(['offer', 'escalate'] as const),
  // assignTechnician refuses anything but MANUAL_DISPATCH (REQUEST_NOT_MANUAL_DISPATCH)
  MANUAL_DISPATCH: Object.freeze(['assign'] as const),
  // takeOverServiceRequest (FIX-FUL-008): ASSIGNED or SCHEDULED -> MANUAL_DISPATCH
  ASSIGNED: Object.freeze(['take_over'] as const),
  SCHEDULED: Object.freeze(['take_over'] as const),
});

/** The staff commands offered for a request in this state; an unknown state offers none. */
export function dispatchOffer(state: string): readonly DispatchAction[] {
  return Object.hasOwn(OFFERS, state) ? (OFFERS[state] ?? []) : [];
}

/**
 * The states the open exceptions list holds unless the list is full (FIX-OPSW-006 review I-1, N-A;
 * the server caps the list, and the client does not repeat the cap): the server lists every
 * `MANUAL_DISPATCH` request with no other condition (`listServiceRequestsNeedingDispatch`, first bind value of
 * `DISPATCH_STATES`); `OFFERING`, `CREATED`, `ASSIGNED` and `SCHEDULED` only under conditions the
 * screen cannot see, and `MATCHING` never. `offer.test.ts` holds this to the repository's source.
 */
export const ALWAYS_LISTED: readonly string[] = Object.freeze(['MANUAL_DISPATCH']);

/**
 * Whether the server's answer to a command on this screen still stands after a successful read that
 * does not list the request: not for a state the list holds unless it is full (the read contradicts
 * it; a full list then drops an answer it could have kept, which fails closed).
 */
export const answerOutlivesRead = (state: string): boolean => !ALWAYS_LISTED.includes(state);

/**
 * What is offered from the server's answer to this screen's last command (review I-2): never the
 * takeover, which needs the request's listed state and version (G-OPSW-006-2).
 */
export function answerOffer(state: string): readonly DispatchAction[] {
  return dispatchOffer(state).filter((action) => action !== 'take_over');
}

/** The server's answer to a command on this screen: the request's state and version. */
export interface KeptAnswer {
  readonly state: string;
  readonly version: number;
}

/**
 * What a successful read does to a kept answer (review I-1). The workbench calls it only for reads
 * started after the command (an earlier read in flight is discarded by the command's refresh). A read
 * that lists the request replaces the answer (the list's entry is newer); one that does not list it
 * contradicts an answer in a state the list holds unless it is full (failing closed when it is). Only an answer in a state the list may not show
 * (`MATCHING`, an `OFFERING` with a live offer) outlives such a read; a refusal that re-reads drops it
 * elsewhere.
 */
export function answerAfterRead(
  answer: KeptAnswer | undefined,
  listed: boolean,
): KeptAnswer | undefined {
  if (answer === undefined || listed) return undefined;
  return answerOutlivesRead(answer.state) ? answer : undefined;
}
