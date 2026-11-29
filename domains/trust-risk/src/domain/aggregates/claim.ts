import { isRecord } from '@fixora/shared-types';

import { uuid } from '../value-objects/identifiers.js';

/**
 * The Claim aggregate (FIX-RISK-009 decisions D-1, D-2 and D-4; Trust & Risk specification sections
 * 3, 5 and 6; OD-W6-16 open), in `risk.claims` with its evidence references (`risk.claim_evidence`)
 * and its steps (`risk.claim_transitions`): a claim of damage, injury or defective work, opened by a
 * person on a work order and moved by people along section 5. It is held against the work order by
 * plain references (Service Execution ids, no foreign key), may name an incident of this schema, and
 * holds no free text, no category, no amount and no party id. Evidence is referenced, never copied
 * (invariant 5). Nothing in this module or its repository acts on anything else: no block, hold,
 * override or notification follows a claim (D-11); the payout hold is Commerce's, from the events.
 */

/** The claim statuses of section 5, in their one order. Refused by `claims_status_check` too. */
export const CLAIM_STATUSES = Object.freeze([
  'OPEN',
  'EVIDENCE_GATHERING',
  'REVIEW',
  'DECISION',
  'REMEDIATION',
  'CLOSED',
] as const);

export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export function isClaimStatus(value: unknown): value is ClaimStatus {
  return typeof value === 'string' && (CLAIM_STATUSES as readonly string[]).includes(value);
}

/**
 * The one next state of each status (section 5 draws a single chain, and D-2 adds no arrow): the
 * `claims_transition` guard and the `claim_transitions_step_check` CHECK restate it. `CLOSED` has
 * none.
 */
export function nextClaimStatus(status: ClaimStatus): ClaimStatus | undefined {
  const index = CLAIM_STATUSES.indexOf(status);
  return CLAIM_STATUSES[index + 1];
}

/**
 * The statuses that may carry an outcome: from the decision on. A `CLOSED` claim carries one when it
 * was decided and none when it was withdrawn as opened in error (`isWithdrawable`; migration 0099).
 */
export function hasOutcome(status: ClaimStatus): boolean {
  return status === 'DECISION' || status === 'REMEDIATION' || status === 'CLOSED';
}

/**
 * The statuses a claim opened in error may be withdrawn from, straight to `CLOSED` with no outcome
 * (founder round 25, OD-RISK-009-04 option A; the withdrawal plan W-6). The `claims_transition` guard
 * and the `claim_transitions_step_check` CHECK of migration 0099 restate it.
 */
export const WITHDRAWABLE_CLAIM_STATUSES = Object.freeze(['OPEN', 'EVIDENCE_GATHERING'] as const);

export type WithdrawableClaimStatus = (typeof WITHDRAWABLE_CLAIM_STATUSES)[number];

export function isWithdrawable(status: unknown): status is WithdrawableClaimStatus {
  return (
    typeof status === 'string' &&
    (WITHDRAWABLE_CLAIM_STATUSES as readonly string[]).includes(status)
  );
}

/** The fixed reasons a claim is closed with (`CLAIM_CLOSED` version 2, OD-RISK-009-05 option A). */
export type ClaimClosedReason = 'DECIDED' | 'WITHDRAWN_IN_ERROR';

/** The statuses in which evidence may still be recorded (D-2: there is no arrow back from REVIEW). */
export function acceptsEvidence(status: ClaimStatus): boolean {
  return status === 'OPEN' || status === 'EVIDENCE_GATHERING';
}

/**
 * The kinds of evidence reference (D-6): a work order of Service Execution (checked by the route
 * through the facade) or an incident of this schema (checked by the command). Media are not
 * referenceable until a media owner answers whether an id exists (G-RISK-009-1).
 */
export const CLAIM_EVIDENCE_KINDS = Object.freeze(['WORK_ORDER', 'INCIDENT'] as const);

export type ClaimEvidenceKind = (typeof CLAIM_EVIDENCE_KINDS)[number];

export function isClaimEvidenceKind(value: unknown): value is ClaimEvidenceKind {
  return typeof value === 'string' && (CLAIM_EVIDENCE_KINDS as readonly string[]).includes(value);
}

/**
 * The grammar of an outcome code (the `claims_outcome_code_check` CHECK and the policy's own logic):
 * an opaque upper-case token. Which codes exist is the approved policy version's, never this module's.
 */
const OUTCOME_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function isClaimOutcomeCode(value: unknown): value is string {
  return typeof value === 'string' && OUTCOME_CODE.test(value);
}

/** A person (internal user id); no claim is touched by a system actor (D-5). */
export interface ClaimPerson {
  readonly type: 'user';
  readonly id: string;
}

/** The decision's outcome: the code and the `trust-risk.claim-outcomes` version that listed it. */
export interface ClaimOutcome {
  readonly code: string;
  readonly policyVersionId: string;
}

/** The aggregate as the repository reads it. */
export interface ClaimAggregate {
  readonly id: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly incidentId: string | null;
  readonly status: ClaimStatus;
  /** `null` before `DECISION`; fixed from then on. */
  readonly outcome: ClaimOutcome | null;
  readonly openedBy: ClaimPerson;
  readonly operationId: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One evidence reference. */
export interface ClaimEvidence {
  readonly id: string;
  readonly claimId: string;
  readonly kind: ClaimEvidenceKind;
  readonly referenceId: string;
  readonly recordedBy: ClaimPerson;
  readonly operationId: string;
  readonly recordedAt: Date;
}

/** One step after `OPEN`. */
export interface ClaimTransition {
  readonly id: string;
  readonly claimId: string;
  readonly from: ClaimStatus;
  readonly to: ClaimStatus;
  readonly actor: ClaimPerson;
  readonly operationId: string;
  readonly occurredAt: Date;
}

/** What `open` inserts; the claim starts `OPEN`. */
export interface NewClaim {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly incidentId: string | null;
  readonly openedBy: ClaimPerson;
  readonly operationId: string;
}

function person(value: unknown, field: string): ClaimPerson {
  if (!isRecord(value) || value.type !== 'user') {
    throw new TypeError(`${field} must be a user (nothing acts on a claim by itself)`);
  }
  return Object.freeze({ type: 'user' as const, id: uuid(value.id, `${field}.id`) });
}

/**
 * Checks and normalises a claim before any statement: uuids lower-cased, an optional incident and a
 * `user` opener. The `TypeError` names the field and the rule, never the value.
 */
export function newClaim(input: unknown): NewClaim {
  if (!isRecord(input)) throw new TypeError('newClaim: input must be an object');
  const incident = input.incidentId;
  return Object.freeze({
    workOrderId: uuid(input.workOrderId, 'newClaim: workOrderId'),
    serviceRequestId: uuid(input.serviceRequestId, 'newClaim: serviceRequestId'),
    incidentId:
      incident === null || incident === undefined ? null : uuid(incident, 'newClaim: incidentId'),
    openedBy: person(input.openedBy, 'newClaim: openedBy'),
    operationId: uuid(input.operationId, 'newClaim: operationId'),
  });
}

/** True when the stored claim is what `input` asks to open (an identical retry). */
export function isSameClaimRequest(stored: ClaimAggregate, input: NewClaim): boolean {
  return (
    stored.workOrderId === input.workOrderId &&
    stored.serviceRequestId === input.serviceRequestId &&
    stored.incidentId === input.incidentId &&
    stored.openedBy.id === input.openedBy.id
  );
}

/** What `appendEvidence` inserts. */
export interface NewClaimEvidence {
  readonly claimId: string;
  readonly kind: ClaimEvidenceKind;
  readonly referenceId: string;
  readonly recordedBy: ClaimPerson;
  readonly operationId: string;
}

export function newClaimEvidence(input: unknown): NewClaimEvidence {
  if (!isRecord(input)) throw new TypeError('newClaimEvidence: input must be an object');
  if (!isClaimEvidenceKind(input.kind)) {
    throw new TypeError('newClaimEvidence: kind must be WORK_ORDER or INCIDENT');
  }
  return Object.freeze({
    claimId: uuid(input.claimId, 'newClaimEvidence: claimId'),
    kind: input.kind,
    referenceId: uuid(input.referenceId, 'newClaimEvidence: referenceId'),
    recordedBy: person(input.recordedBy, 'newClaimEvidence: recordedBy'),
    operationId: uuid(input.operationId, 'newClaimEvidence: operationId'),
  });
}

/** True when the stored evidence is what `input` asks to record (an identical retry). */
export function isSameEvidenceRequest(stored: ClaimEvidence, input: NewClaimEvidence): boolean {
  return (
    stored.claimId === input.claimId &&
    stored.kind === input.kind &&
    stored.referenceId === input.referenceId &&
    stored.recordedBy.id === input.recordedBy.id
  );
}

/** What `advance` applies: one step of section 5, version-checked, by a person. */
export interface ClaimAdvance {
  readonly claimId: string;
  readonly from: ClaimStatus;
  readonly to: ClaimStatus;
  readonly expectedVersion: number;
  /** Required exactly when `to` is `DECISION`. */
  readonly outcome: ClaimOutcome | null;
  readonly actor: ClaimPerson;
  readonly operationId: string;
}

export function claimAdvance(input: unknown): ClaimAdvance {
  if (!isRecord(input)) throw new TypeError('claimAdvance: input must be an object');
  const { from, to, expectedVersion, outcome } = input;
  if (!isClaimStatus(from) || !isClaimStatus(to) || nextClaimStatus(from) !== to) {
    throw new TypeError('claimAdvance: from and to must be one step of the claim state machine');
  }
  if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion)) {
    throw new TypeError('claimAdvance: expectedVersion must be an integer');
  }
  if (expectedVersion < 1) throw new TypeError('claimAdvance: expectedVersion must be at least 1');
  let checkedOutcome: ClaimOutcome | null = null;
  if (to === 'DECISION') {
    if (!isRecord(outcome) || !isClaimOutcomeCode(outcome.code)) {
      throw new TypeError('claimAdvance: a decision needs an outcome with an upper-case code');
    }
    checkedOutcome = Object.freeze({
      code: outcome.code,
      policyVersionId: uuid(outcome.policyVersionId, 'claimAdvance: outcome.policyVersionId'),
    });
  } else if (outcome !== null && outcome !== undefined) {
    throw new TypeError('claimAdvance: only a decision records an outcome');
  }
  return Object.freeze({
    claimId: uuid(input.claimId, 'claimAdvance: claimId'),
    from,
    to,
    expectedVersion,
    outcome: checkedOutcome,
    actor: person(input.actor, 'claimAdvance: actor'),
    operationId: uuid(input.operationId, 'claimAdvance: operationId'),
  });
}

/** What `withdraw` applies: `OPEN` or `EVIDENCE_GATHERING` -> `CLOSED`, version-checked, by a person. */
export interface ClaimWithdrawal {
  readonly claimId: string;
  readonly from: WithdrawableClaimStatus;
  readonly expectedVersion: number;
  readonly actor: ClaimPerson;
  readonly operationId: string;
}

export function claimWithdrawal(input: unknown): ClaimWithdrawal {
  if (!isRecord(input)) throw new TypeError('claimWithdrawal: input must be an object');
  const { from, expectedVersion } = input;
  if (!isWithdrawable(from)) {
    throw new TypeError('claimWithdrawal: from must be OPEN or EVIDENCE_GATHERING');
  }
  if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion)) {
    throw new TypeError('claimWithdrawal: expectedVersion must be an integer');
  }
  if (expectedVersion < 1)
    throw new TypeError('claimWithdrawal: expectedVersion must be at least 1');
  return Object.freeze({
    claimId: uuid(input.claimId, 'claimWithdrawal: claimId'),
    from,
    expectedVersion,
    actor: person(input.actor, 'claimWithdrawal: actor'),
    operationId: uuid(input.operationId, 'claimWithdrawal: operationId'),
  });
}
