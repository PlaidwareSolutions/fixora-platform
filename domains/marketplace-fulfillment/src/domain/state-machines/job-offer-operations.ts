import { AppError } from '@fixora/platform-errors';

import type {
  JobOffer,
  JobOfferChange,
  MatchCandidate,
  NewJobOffer,
  ServiceRequest,
  ServiceRequestChange,
} from '../aggregates/model.js';
import {
  FULFILLMENT_ACTOR_NOT_PERMITTED,
  FULFILLMENT_ADMISSION_WITHDRAWN,
  FULFILLMENT_OFFER_ALREADY_ACCEPTED,
  FULFILLMENT_OFFER_EXPIRED,
  FULFILLMENT_OFFER_NOT_EXPIRED,
  FULFILLMENT_OPEN_OFFER_EXISTS,
} from '../errors/fulfillment-rule-errors.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import {
  type TransitionRecord,
  assertAggregate,
  moveTarget,
  precondition,
  record,
} from './common.js';
import { findingContextOf, requireEligible } from './eligibility.js';
import { JOB_OFFER_MACHINE, type JobOfferOperation } from './transitions.js';

/**
 * SERVICE-ONLY. The `JobOffer` operations of FIX-FUL-003 (plan section 3). Pure: each returns the
 * change to save under the version it read, plus a transition record, or throws having written
 * nothing. `withdrawOffer` has NO command by design (specification ambiguity A-2): it is an internal
 * legal move, and its triggers (an admission withdrawn, a sibling offer accepted, a request closed)
 * arrive with FIX-FUL-002 and FIX-FUL-004. How many offers may be open on a request is OD-W4-02 and
 * is not decided here; one open offer per technician per request is the database's.
 */

export interface JobOfferResult {
  readonly change: JobOfferChange;
  readonly transition: TransitionRecord;
}

/** The kind of caller a rule needs: the technician the offer is for, as the application layer authenticated them. */
export interface TechnicianActor {
  readonly kind: 'TECHNICIAN';
  readonly technicianId: string;
}

/** Open means the open-offer index counts it: `CREATED` or `OFFERED` (FIX-FUL-001 D-7). */
export const isOpenOffer = (offer: JobOffer): boolean =>
  offer.state === 'CREATED' || offer.state === 'OFFERED';

/** Open and not past its expiry: a sent one can still be accepted (`acceptOffer`'s own boundary). */
export const isLiveOffer = (offer: JobOffer, now: Date): boolean =>
  isOpenOffer(offer) && (offer.expiresAt === null || now.getTime() < offer.expiresAt.getTime());

/** Invariant 3: once an offer is ACCEPTED the request takes no other offer (made, sent or accepted). */
function requireNoAcceptedOffer(offers: readonly JobOffer[], requestId: string, exceptId?: string) {
  assertThat(Array.isArray(offers), 'jobOffer', 'offers', 'an array');
  if (
    offers.some(
      (o) => o.serviceRequestId === requestId && o.id !== exceptId && o.state === 'ACCEPTED',
    )
  ) {
    throw new AppError(FULFILLMENT_OFFER_ALREADY_ACCEPTED);
  }
}

/**
 * The claim that serialises offer creation, sending and acceptance (invariant 3): the request,
 * unchanged in state, saved FIRST under the version the caller read. Whichever of an acceptance and
 * a creation or send commits first moves the version, and the other fails its compare-and-set with
 * `VERSION_CONFLICT`. No new request state is involved.
 */
function claimOf(request: ServiceRequest): ServiceRequestChange {
  return Object.freeze({ id: request.id, state: request.state, version: request.version });
}

function requireOfferingRequest(request: ServiceRequest): void {
  assertAggregate(request, 'jobOffer', 'request');
  if (request.state !== 'OFFERING') throw precondition('REQUEST_NOT_OFFERING');
}

/**
 * Invariant 1 for an offer: the admission is of this request, still current, and not an override
 * (an override reaches a technician only by manual dispatch, never by an offer).
 */
function requireOfferableAdmission(
  candidate: MatchCandidate,
  request: ServiceRequest,
  offerCandidateId: string | null,
): void {
  if (!isRecord(candidate) || !isUuid(candidate.id)) {
    throw new TypeError('jobOffer: candidate must be a loaded admission');
  }
  if (candidate.serviceRequestId !== request.id) {
    throw precondition('CANDIDATE_OF_ANOTHER_REQUEST');
  }
  if (offerCandidateId !== null && offerCandidateId !== candidate.id) {
    throw precondition('CANDIDATE_OF_ANOTHER_OFFER');
  }
  if (candidate.withdrawnAt !== null) throw new AppError(FULFILLMENT_ADMISSION_WITHDRAWN);
  if (candidate.eligibilityResult !== 'ELIGIBLE') {
    throw precondition('OVERRIDDEN_ADMISSION_CANNOT_BE_OFFERED');
  }
}

export interface CreateOfferResult {
  readonly offer: NewJobOffer;
  /** Save first, under the version read (see `claimOf`). */
  readonly requestClaim: ServiceRequestChange;
}

/**
 * Making an offer (the row, `CREATED`): the request is `OFFERING`, the admission is current and
 * eligible, a fresh eligibility finding agrees, and the technician has no open offer on the request.
 * An open offer left under another admission (for example one withdrawn) is refused with
 * `details.other_admission` true: close it with `withdrawOffer` first; the index is not weakened.
 */
export function createJobOffer(input: {
  readonly request: ServiceRequest;
  readonly candidate: MatchCandidate;
  readonly finding: unknown;
  readonly existingOffers: readonly JobOffer[];
  readonly now: Date;
}): CreateOfferResult {
  const { request, candidate } = input;
  requireOfferingRequest(request);
  requireOfferableAdmission(candidate, request, null);
  assertThat(isDate(input.now), 'createJobOffer', 'now', 'a valid date');
  requireEligible(input.finding, findingContextOf(candidate, input.now));
  assertThat(Array.isArray(input.existingOffers), 'createJobOffer', 'existingOffers', 'an array');
  requireNoAcceptedOffer(input.existingOffers, request.id);
  const open = input.existingOffers.find(
    (offer) =>
      offer.serviceRequestId === request.id &&
      offer.technicianId === candidate.technicianId &&
      isOpenOffer(offer),
  );
  if (open !== undefined) {
    throw new AppError(FULFILLMENT_OPEN_OFFER_EXISTS, {
      details: { other_admission: open.matchCandidateId !== candidate.id },
    });
  }
  return Object.freeze({
    offer: Object.freeze({ matchCandidateId: candidate.id }),
    requestClaim: claimOf(request),
  });
}

/**
 * The open offers that must be withdrawn when an admission is withdrawn: every `CREATED` or
 * `OFFERED` offer made under it. The application layer withdraws the admission and these offers in
 * one transaction, so no open offer is left under a withdrawn admission.
 */
export function offersToWithdrawForAdmission(
  offers: readonly JobOffer[],
  candidateId: string,
): readonly JobOffer[] {
  assertThat(isUuid(candidateId), 'offersToWithdrawForAdmission', 'candidateId', 'a uuid');
  return Object.freeze(offers.filter((o) => o.matchCandidateId === candidateId && isOpenOffer(o)));
}

function changeOf(
  offer: JobOffer,
  operation: JobOfferOperation,
  to: JobOfferChange['state'],
  extra: Partial<JobOfferChange> = {},
): JobOfferResult {
  return Object.freeze({
    change: Object.freeze({ id: offer.id, state: to, version: offer.version, ...extra }),
    transition: record(JOB_OFFER_MACHINE, operation, offer, offer.state, to),
  });
}

/**
 * `CREATED -> OFFERED`. The expiry is a versioned-policy value (OD-W4-02) supplied by the caller;
 * no default and no length exist here.
 */
export interface SendOfferResult extends JobOfferResult {
  readonly requestClaim: ServiceRequestChange;
}

export function sendOffer(
  offer: JobOffer,
  input: {
    readonly request: ServiceRequest;
    readonly candidate: MatchCandidate;
    readonly finding: unknown;
    readonly siblingOffers: readonly JobOffer[];
    readonly offeredAt: Date;
    readonly expiresAt: Date;
  },
): SendOfferResult {
  assertAggregate(offer, 'sendOffer', 'offer');
  const to = moveTarget(JOB_OFFER_MACHINE, offer.state, 'sendOffer');
  assertThat(isDate(input.offeredAt), 'sendOffer', 'offeredAt', 'a valid date');
  assertThat(isDate(input.expiresAt), 'sendOffer', 'expiresAt', 'a valid date');
  requireOfferingRequest(input.request);
  requireOfferableAdmission(input.candidate, input.request, offer.matchCandidateId);
  requireNoAcceptedOffer(input.siblingOffers, offer.serviceRequestId, offer.id);
  requireEligible(input.finding, findingContextOf(input.candidate, input.offeredAt));
  if (input.expiresAt.getTime() <= input.offeredAt.getTime()) {
    throw precondition('EXPIRY_NOT_AFTER_OFFER');
  }
  return Object.freeze({
    ...changeOf(offer, 'sendOffer', to, {
      offeredAt: input.offeredAt,
      expiresAt: input.expiresAt,
    }),
    requestClaim: claimOf(input.request),
  });
}

function requireOwnOffer(offer: JobOffer, actor: TechnicianActor, operation: string): void {
  assertThat(isRecord(actor), operation, 'actor', 'an object');
  assertThat(isUuid(actor.technicianId), operation, 'actor.technicianId', 'a lowercase uuid');
  if (
    (actor as { kind: unknown }).kind !== 'TECHNICIAN' ||
    actor.technicianId !== offer.technicianId
  ) {
    throw new AppError(FULFILLMENT_ACTOR_NOT_PERMITTED);
  }
}

export interface AcceptResult extends JobOfferResult {
  /**
   * The claim that makes acceptance exclusive (invariant 3): the request, unchanged in state, saved
   * under the version the caller read BEFORE the offer is saved. Two simultaneous acceptances both
   * read version v; one claim wins the compare-and-set, the other gets `VERSION_CONFLICT`.
   */
  readonly requestClaim: ServiceRequestChange;
  /** Every other open offer on the request, closed by the same acceptance. */
  readonly withdrawals: readonly JobOfferResult[];
}

/** The reason code the rule uses when an acceptance closes a sibling offer. */
export const SIBLING_ACCEPTED_REASON = 'SIBLING_OFFER_ACCEPTED';

/**
 * `OFFERED -> ACCEPTED` (invariants 1, 3, 4): the offer's own technician, before expiry, with the
 * request still `OFFERING`, the admission current and a fresh eligibility finding. The caller saves
 * `requestClaim` first, then the offer, then each withdrawal, in one transaction. Replaying the same
 * operation id is the application layer's (FIX-FUL-002): an offer already `ACCEPTED` is refused here
 * as an invalid transition, never accepted twice.
 */
export function acceptOffer(
  offer: JobOffer,
  input: {
    readonly actor: TechnicianActor;
    readonly request: ServiceRequest;
    readonly candidate: MatchCandidate;
    readonly finding: unknown;
    readonly siblingOffers: readonly JobOffer[];
    readonly now: Date;
  },
): AcceptResult {
  assertAggregate(offer, 'acceptOffer', 'offer');
  const to = moveTarget(JOB_OFFER_MACHINE, offer.state, 'acceptOffer');
  requireOwnOffer(offer, input.actor, 'acceptOffer');
  assertThat(isDate(input.now), 'acceptOffer', 'now', 'a valid date');
  if (offer.expiresAt === null || input.now.getTime() >= offer.expiresAt.getTime()) {
    throw new AppError(FULFILLMENT_OFFER_EXPIRED);
  }
  requireOfferingRequest(input.request);
  requireOfferableAdmission(input.candidate, input.request, offer.matchCandidateId);
  requireEligible(input.finding, findingContextOf(input.candidate, input.now));
  requireNoAcceptedOffer(input.siblingOffers, offer.serviceRequestId, offer.id);
  const withdrawals = input.siblingOffers
    .filter(
      (o) => o.id !== offer.id && o.serviceRequestId === offer.serviceRequestId && isOpenOffer(o),
    )
    .map((o) => withdrawOffer(o, { reasonCode: SIBLING_ACCEPTED_REASON }));
  return Object.freeze({
    ...changeOf(offer, 'acceptOffer', to, { respondedAt: input.now }),
    requestClaim: claimOf(input.request),
    withdrawals: Object.freeze(withdrawals),
  });
}

/** `OFFERED -> DECLINED`: the offer's own technician. A decline never needs eligibility. */
export function declineOffer(
  offer: JobOffer,
  input: { readonly actor: TechnicianActor; readonly now: Date },
): JobOfferResult {
  assertAggregate(offer, 'declineOffer', 'offer');
  const to = moveTarget(JOB_OFFER_MACHINE, offer.state, 'declineOffer');
  requireOwnOffer(offer, input.actor, 'declineOffer');
  assertThat(isDate(input.now), 'declineOffer', 'now', 'a valid date');
  return changeOf(offer, 'declineOffer', to, { respondedAt: input.now });
}

/** `OFFERED -> EXPIRED`: time-driven (FIX-FUL-004); refused before the expiry time. */
export function expireOffer(offer: JobOffer, input: { readonly now: Date }): JobOfferResult {
  assertAggregate(offer, 'expireOffer', 'offer');
  const to = moveTarget(JOB_OFFER_MACHINE, offer.state, 'expireOffer');
  assertThat(isDate(input.now), 'expireOffer', 'now', 'a valid date');
  if (offer.expiresAt === null || input.now.getTime() < offer.expiresAt.getTime()) {
    throw new AppError(FULFILLMENT_OFFER_NOT_EXPIRED);
  }
  return changeOf(offer, 'expireOffer', to);
}

/**
 * `CREATED|OFFERED -> WITHDRAWN`. No command (A-2): the system closes an offer it can no longer
 * honour. `reasonCode` is an opaque upper-case code for the audit record; no column holds it.
 */
export function withdrawOffer(
  offer: JobOffer,
  input: { readonly reasonCode: string },
): JobOfferResult {
  assertAggregate(offer, 'withdrawOffer', 'offer');
  const to = moveTarget(JOB_OFFER_MACHINE, offer.state, 'withdrawOffer');
  assertThat(isCode(input.reasonCode), 'withdrawOffer', 'reasonCode', 'an upper-case code');
  return changeOf(offer, 'withdrawOffer', to);
}
