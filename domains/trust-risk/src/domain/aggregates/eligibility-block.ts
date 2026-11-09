import type { SystemActorRegistry } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import { type ActorReference, actorReference } from '../value-objects/actor-reference.js';
import { uuid } from '../value-objects/identifiers.js';

/**
 * The Eligibility block aggregate (FIX-RISK-010 decisions D-1 to D-5; Trust & Risk specification
 * sections 3, 5 and 6), in `risk.eligibility_blocks`: a recorded hard stop on a technician or a
 * contractor that takes effect before any ranking (Constitution section 12). The subject is a plain
 * `{ type, id }` reference with no foreign key, and the block holds no free text, no credential code
 * and no licence data. Its content is fixed once recorded (`eligibility_blocks_immutable`); the only
 * change is `ACTIVE -> CLEARED`, with the clearing actor, a closed clear reason code and the
 * instant. Rows are never deleted. Nothing here carries an expiry or a duration: none is decided, so
 * `EXPIRED` belongs to the closed set of section 5 and nothing writes it (D-5).
 */

/** The subjects a block can name; refused by `eligibility_blocks_subject_type_check` too. */
export const ELIGIBILITY_BLOCK_SUBJECT_TYPES = Object.freeze(['technician', 'contractor'] as const);

export type EligibilityBlockSubjectType = (typeof ELIGIBILITY_BLOCK_SUBJECT_TYPES)[number];

export function isEligibilityBlockSubjectType(
  value: unknown,
): value is EligibilityBlockSubjectType {
  return (
    typeof value === 'string' &&
    (ELIGIBILITY_BLOCK_SUBJECT_TYPES as readonly string[]).includes(value)
  );
}

/** The reason codes of a credential block, only the credential consumer may use (D-2, D-4). */
export const CREDENTIAL_BLOCK_REASON_CODES = Object.freeze([
  'CREDENTIAL_EXPIRED',
  'INSURANCE_EXPIRED',
] as const);

/** The reason code a person may use to block (D-2, D-4). */
export const MANUAL_BLOCK_REASON_CODE = 'MANUAL_STAFF_BLOCK';

/** The closed set of block reason codes; the database CHECK and the event schema repeat it. */
export const ELIGIBILITY_BLOCK_REASON_CODES = Object.freeze([
  ...CREDENTIAL_BLOCK_REASON_CODES,
  MANUAL_BLOCK_REASON_CODE,
] as const);

export type EligibilityBlockReasonCode = (typeof ELIGIBILITY_BLOCK_REASON_CODES)[number];

export function isEligibilityBlockReasonCode(value: unknown): value is EligibilityBlockReasonCode {
  return (
    typeof value === 'string' &&
    (ELIGIBILITY_BLOCK_REASON_CODES as readonly string[]).includes(value)
  );
}

export function isCredentialBlockReasonCode(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (CREDENTIAL_BLOCK_REASON_CODES as readonly string[]).includes(value)
  );
}

/** The closed set of clear reason codes (D-2). */
export const ELIGIBILITY_BLOCK_CLEAR_REASON_CODES = Object.freeze([
  'CREDENTIAL_RENEWED',
  'ISSUED_IN_ERROR',
  'MANUAL_STAFF_CLEAR',
] as const);

export type EligibilityBlockClearReasonCode = (typeof ELIGIBILITY_BLOCK_CLEAR_REASON_CODES)[number];

export function isEligibilityBlockClearReasonCode(
  value: unknown,
): value is EligibilityBlockClearReasonCode {
  return (
    typeof value === 'string' &&
    (ELIGIBILITY_BLOCK_CLEAR_REASON_CODES as readonly string[]).includes(value)
  );
}

/**
 * Which clear reason may clear which block (FIX-RISK-012 decision D-3, closing FIX-RISK-010 N-2). A
 * renewal clears only a credential block; a manual block is cleared because it was issued in error
 * or by a person's decision; a credential block may be cleared for any of the three, and
 * `MANUAL_STAFF_CLEAR` on one is the judgment override that the governed operation records with a
 * reason. One constant, enforced under the row lock by the repository for every caller.
 */
export const CLEAR_REASON_PAIRING: Readonly<
  Record<EligibilityBlockReasonCode, readonly EligibilityBlockClearReasonCode[]>
> = Object.freeze({
  CREDENTIAL_EXPIRED: Object.freeze([
    'CREDENTIAL_RENEWED',
    'ISSUED_IN_ERROR',
    'MANUAL_STAFF_CLEAR',
  ] as const),
  INSURANCE_EXPIRED: Object.freeze([
    'CREDENTIAL_RENEWED',
    'ISSUED_IN_ERROR',
    'MANUAL_STAFF_CLEAR',
  ] as const),
  MANUAL_STAFF_BLOCK: Object.freeze(['ISSUED_IN_ERROR', 'MANUAL_STAFF_CLEAR'] as const),
});

export function isClearReasonAllowed(
  blockReason: EligibilityBlockReasonCode,
  clearReason: EligibilityBlockClearReasonCode,
): boolean {
  return CLEAR_REASON_PAIRING[blockReason].includes(clearReason);
}

/** Section 5: `ACTIVE -> CLEARED / EXPIRED`. Only `ACTIVE` and `CLEARED` are ever written (D-5). */
export const ELIGIBILITY_BLOCK_STATUSES = Object.freeze(['ACTIVE', 'CLEARED', 'EXPIRED'] as const);

export type EligibilityBlockStatus = (typeof ELIGIBILITY_BLOCK_STATUSES)[number];

export function isEligibilityBlockStatus(value: unknown): value is EligibilityBlockStatus {
  return (
    typeof value === 'string' && (ELIGIBILITY_BLOCK_STATUSES as readonly string[]).includes(value)
  );
}

/** A reference to the subject of a block. */
export interface EligibilityBlockSubject {
  readonly type: EligibilityBlockSubjectType;
  readonly id: string;
}

/**
 * Checks a subject reference: a known type and a uuid, lower-cased. The `TypeError` names the field
 * and the rule, never the value.
 */
export function eligibilityBlockSubject(value: unknown, field: string): EligibilityBlockSubject {
  if (!isRecord(value) || !isEligibilityBlockSubjectType(value.type)) {
    throw new TypeError(`${field}: type must be technician or contractor`);
  }
  return Object.freeze({ type: value.type, id: uuid(value.id, `${field}.id`) });
}

/** The aggregate as the repository reads it. */
export interface EligibilityBlockAggregate {
  readonly id: string;
  readonly subject: EligibilityBlockSubject;
  readonly reasonCode: EligibilityBlockReasonCode;
  readonly sourceEvent: { readonly id: string; readonly type: string } | null;
  /** What caused the block (for a credential expiry the credential id), or `null`. */
  readonly causeId: string | null;
  readonly operationId: string;
  readonly status: EligibilityBlockStatus;
  readonly createdBy: ActorReference;
  /** Set exactly when `status` is `CLEARED`. */
  readonly clear: {
    readonly reasonCode: EligibilityBlockClearReasonCode;
    readonly operationId: string;
    readonly by: ActorReference;
    readonly at: Date;
  } | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What `create` inserts; the block starts `ACTIVE`. */
export interface NewEligibilityBlock {
  readonly subject: EligibilityBlockSubject;
  readonly reasonCode: EligibilityBlockReasonCode;
  readonly sourceEvent: { readonly id: string; readonly type: string } | null;
  readonly causeId: string | null;
  readonly operationId: string;
  readonly createdBy: ActorReference;
}

/** What `clear` changes. */
export interface EligibilityBlockClearInput {
  readonly blockId: string;
  readonly reasonCode: EligibilityBlockClearReasonCode;
  readonly operationId: string;
  readonly clearedBy: ActorReference;
  readonly at: Date;
}

const EVENT_TYPE = /^fixora\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/**
 * Checks and normalises a block before any statement: a known subject type and a uuid, a reason code
 * of the closed set, uuids lower-cased, a source event as an id and a type together, and an actor
 * that satisfies ADR-0012. Which actor may use which reason code is the command's rule
 * (`CreateEligibilityBlock`), not the shape's. The `TypeError` names the field and the rule, never
 * the value.
 */
export function newEligibilityBlock(
  input: unknown,
  registry?: SystemActorRegistry,
): NewEligibilityBlock {
  if (!isRecord(input)) throw new TypeError('newEligibilityBlock: input must be an object');
  if (!isEligibilityBlockReasonCode(input.reasonCode)) {
    throw new TypeError('newEligibilityBlock: reasonCode must be a known block reason code');
  }
  let sourceEvent: NewEligibilityBlock['sourceEvent'] = null;
  if (input.sourceEvent !== undefined && input.sourceEvent !== null) {
    const source = input.sourceEvent;
    if (!isRecord(source) || typeof source.type !== 'string' || !EVENT_TYPE.test(source.type)) {
      throw new TypeError(
        'newEligibilityBlock: sourceEvent must be { id: uuid, type: event type }',
      );
    }
    sourceEvent = Object.freeze({
      id: uuid(source.id, 'newEligibilityBlock: sourceEvent.id'),
      type: source.type,
    });
  }
  const causeId =
    input.causeId === undefined || input.causeId === null
      ? null
      : uuid(input.causeId, 'newEligibilityBlock: causeId');
  return Object.freeze({
    subject: eligibilityBlockSubject(input.subject, 'newEligibilityBlock: subject'),
    reasonCode: input.reasonCode,
    sourceEvent,
    causeId,
    operationId: uuid(input.operationId, 'newEligibilityBlock: operationId'),
    createdBy: actorReference(input.createdBy, 'newEligibilityBlock: createdBy', registry),
  });
}

/** Checks a clear before any statement. */
export function eligibilityBlockClear(
  input: unknown,
  registry?: SystemActorRegistry,
): EligibilityBlockClearInput {
  if (!isRecord(input)) throw new TypeError('eligibilityBlockClear: input must be an object');
  if (!isEligibilityBlockClearReasonCode(input.reasonCode)) {
    throw new TypeError('eligibilityBlockClear: reasonCode must be a known clear reason code');
  }
  if (!(input.at instanceof Date) || Number.isNaN(input.at.getTime())) {
    throw new TypeError('eligibilityBlockClear: at must be a valid Date');
  }
  return Object.freeze({
    blockId: uuid(input.blockId, 'eligibilityBlockClear: blockId'),
    reasonCode: input.reasonCode,
    operationId: uuid(input.operationId, 'eligibilityBlockClear: operationId'),
    clearedBy: actorReference(input.clearedBy, 'eligibilityBlockClear: clearedBy', registry),
    at: input.at,
  });
}
