import type { SystemActorRegistry } from '@fixora/platform-events';

import { type ActorReference, actorReference } from '../value-objects/actor-reference.js';
import {
  type SubjectReference,
  isBoundedText,
  subjectReference,
  uuid,
  validDate,
} from '../value-objects/identifiers.js';

/**
 * The Retention hold aggregate (FIX-RISK-001, decision D9; FD-14 statement 5 and follow-up F-6): a
 * legal or claim hold on another domain's aggregate, held as a plain `{ type, id }` subject
 * reference with no foreign key, in `risk.retention_holds`. A subject is held while at least one
 * `ACTIVE` hold names it. A hold has no expiry date, duration or default period (invariant 9). Its
 * subject, kind, reason and placement are fixed (`retention_holds_immutable`); its rows are never
 * deleted. When a hold applies and who may place one stay open (FD-14 F-6 criteria); transition
 * rules, "RELEASED is terminal" included, are FIX-RISK-003's.
 */

/** FD-14 statement 5 and FIX-RISK-003's hold table; refused by `retention_holds_kind_check` too. */
export const RETENTION_HOLD_KINDS = Object.freeze(['legal', 'claim'] as const);

export type RetentionHoldKind = (typeof RETENTION_HOLD_KINDS)[number];

export function isRetentionHoldKind(value: unknown): value is RetentionHoldKind {
  return typeof value === 'string' && (RETENTION_HOLD_KINDS as readonly string[]).includes(value);
}

/**
 * What the place-hold route accepts as a subject (FIX-RISK-005, amendment of 2027-01-02): the
 * counsel brief (section 4) names a person and a home. A guard against typing mistakes, not a rule of what a
 * hold does: a stored hold on another kind stays readable and releasable.
 */
export const RETENTION_HOLD_SUBJECT_TYPES = Object.freeze(['user', 'property'] as const);

export type RetentionHoldSubjectType = (typeof RETENTION_HOLD_SUBJECT_TYPES)[number];

export function isRetentionHoldSubjectType(value: unknown): value is RetentionHoldSubjectType {
  return (
    typeof value === 'string' && (RETENTION_HOLD_SUBJECT_TYPES as readonly string[]).includes(value)
  );
}

/** Refused by `retention_holds_state_check` too. */
export const RETENTION_HOLD_STATES = Object.freeze(['ACTIVE', 'RELEASED'] as const);

export type RetentionHoldState = (typeof RETENTION_HOLD_STATES)[number];

export function isRetentionHoldState(value: unknown): value is RetentionHoldState {
  return typeof value === 'string' && (RETENTION_HOLD_STATES as readonly string[]).includes(value);
}

/**
 * The longest hold or release reason: an implementation safety bound equal to the `platform/policy`
 * text bound, not a business rule. The reason is legally sensitive minimal text, never document
 * content (Trust & Risk specification section 18), and no error or log ever carries it.
 */
export const MAX_HOLD_REASON_LENGTH = 1000;

/** The release of a hold: actor, time and reason, all present exactly when `RELEASED`. */
export interface RetentionHoldRelease {
  readonly releasedBy: ActorReference;
  readonly releasedAt: Date;
  readonly reason: string;
}

/** The aggregate as the repository reads it. */
export interface RetentionHoldAggregate {
  readonly id: string;
  readonly subject: SubjectReference;
  readonly kind: RetentionHoldKind;
  readonly state: RetentionHoldState;
  readonly reason: string;
  readonly placedBy: ActorReference;
  readonly placedAt: Date;
  /** `null` while `ACTIVE`. */
  readonly release: RetentionHoldRelease | null;
  /** The optimistic-concurrency version (FIX-API-004 `versionedUpdate`). */
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What `place` inserts; the hold starts `ACTIVE`. */
export interface NewRetentionHold {
  readonly id?: string;
  readonly subject: SubjectReference;
  readonly kind: RetentionHoldKind;
  readonly reason: string;
  readonly placedBy: ActorReference;
  /** Defaults to the database time. */
  readonly placedAt?: Date;
}

export interface NewRetentionHoldInput {
  readonly id?: string;
  readonly subject: SubjectReference;
  readonly kind: string;
  readonly reason: string;
  readonly placedBy: ActorReference;
  readonly placedAt?: Date;
}

function holdReason(value: unknown, field: string): string {
  if (!isBoundedText(value, MAX_HOLD_REASON_LENGTH)) {
    throw new TypeError(
      `${field} must be non-blank text of 1 to ${String(MAX_HOLD_REASON_LENGTH)} characters with no control character`,
    );
  }
  return value;
}

/**
 * Checks a hold before any statement and returns a frozen copy: the subject within the
 * `PolicySubject` bounds, the kind `legal` or `claim`, the reason (1 to 1,000 characters, not
 * blank, no control character) and the placing actor through `actorViolation` (`registry`
 * defaults to `SYSTEM_ACTORS`). Every fault is a `TypeError` naming the field, never the value.
 */
export function newRetentionHold(
  input: NewRetentionHoldInput,
  registry?: SystemActorRegistry,
): NewRetentionHold {
  const id = input.id === undefined ? undefined : uuid(input.id, 'id');
  const subject = subjectReference(input.subject, 'subject');
  if (!isRetentionHoldKind(input.kind)) {
    throw new TypeError(`kind must be one of ${RETENTION_HOLD_KINDS.join(', ')}`);
  }
  const reason = holdReason(input.reason, 'reason');
  const placedBy = actorReference(input.placedBy, 'placedBy', registry);
  const placedAt = input.placedAt === undefined ? undefined : validDate(input.placedAt, 'placedAt');
  return Object.freeze({
    ...(id === undefined ? {} : { id }),
    subject,
    kind: input.kind,
    reason,
    placedBy,
    ...(placedAt === undefined ? {} : { placedAt }),
  });
}

/**
 * Checks a release before it is saved: the releasing actor through `actorViolation`, a valid time
 * and a release reason with the bounds of the hold reason. Whether the hold may be released is
 * FIX-RISK-003's.
 */
export function retentionHoldRelease(
  input: RetentionHoldRelease,
  registry?: SystemActorRegistry,
): RetentionHoldRelease {
  return Object.freeze({
    releasedBy: actorReference(input.releasedBy, 'releasedBy', registry),
    releasedAt: validDate(input.releasedAt, 'releasedAt'),
    reason: holdReason(input.reason, 'release reason'),
  });
}
