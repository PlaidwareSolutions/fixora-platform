import { AppError } from '@fixora/platform-errors';

import {
  type NewRetentionHold,
  type RetentionHoldAggregate,
  type RetentionHoldKind,
  type RetentionHoldState,
  newRetentionHold,
  retentionHoldRelease,
} from '../aggregates/retention-hold.js';
import type { RetentionHoldChanges } from '../aggregates/retention-hold-repository.js';
import { RETENTION_HOLD_TRANSITION_INVALID } from '../errors/risk-errors.js';
import type { ActorReference } from '../value-objects/actor-reference.js';
import { type SubjectReference, validDate } from '../value-objects/identifiers.js';
import { type LifecycleActorOptions, permittedActor } from './actor-permissions.js';
import { transitionReason } from './transition-reason.js';

/**
 * The `RetentionHold` state machine (FIX-RISK-003 decision D10; FD-14 statement 5 and follow-up
 * F-6; the `RetentionHold` amendment of the Trust & Risk specification): `(none) -place-> ACTIVE`
 * and `ACTIVE -release-> RELEASED`. `RELEASED` is terminal: a new hold is placed instead. No hold
 * expires: there is no expiry, duration or automatic transition, and no operation but release
 * ends one. Both operations need a `user` and a reason. No criterion for placing or releasing a
 * hold is encoded (the F-6 criteria stay with the founder and counsel). Migration `0013` refuses a
 * reopen in the database (`retention_holds_released_terminal`).
 */

export const RETENTION_HOLD_OPERATIONS = Object.freeze(['place', 'release'] as const);

export type RetentionHoldOperation = (typeof RETENTION_HOLD_OPERATIONS)[number];

export interface RetentionHoldTransitionRule {
  readonly from: RetentionHoldState | null;
  readonly operation: RetentionHoldOperation;
  readonly to: RetentionHoldState;
}

/** Every legal transition; every other pair is illegal. */
export const RETENTION_HOLD_TRANSITIONS: readonly RetentionHoldTransitionRule[] = Object.freeze([
  Object.freeze({ from: null, operation: 'place', to: 'ACTIVE' } as const),
  Object.freeze({ from: 'ACTIVE', operation: 'release', to: 'RELEASED' } as const),
]);

/** What a hold transition returns for the audit row. The reason is the audit row's; no log carries it. */
export interface HoldTransitionRecord {
  readonly operation: RetentionHoldOperation;
  readonly holdId: string;
  readonly kind: RetentionHoldKind;
  readonly subject: SubjectReference;
  readonly before: RetentionHoldState | null;
  readonly after: RetentionHoldState;
  readonly reason: string;
  readonly actor: ActorReference;
  readonly at: Date;
}

export interface PlaceHoldInput {
  readonly subject: SubjectReference;
  readonly kind: string;
  readonly reason: unknown;
  readonly placedBy: unknown;
  readonly at: Date;
}

/**
 * `(none) -place-> ACTIVE`: the placing actor must be a `user` (D11), then the reason is required
 * (`RISK_TRANSITION_REASON_REQUIRED`), then `newRetentionHold` checks the subject and kind (a
 * malformed one stays a `TypeError`, FIX-RISK-001 deviation 4). Returns the hold to insert, placed
 * at `at`.
 */
export function placeHold(
  input: PlaceHoldInput,
  options: LifecycleActorOptions = {},
): NewRetentionHold {
  const placedBy = permittedActor('place', input.placedBy, options);
  const reason = transitionReason(input.reason);
  return newRetentionHold(
    {
      subject: input.subject,
      kind: input.kind,
      reason,
      placedBy,
      placedAt: validDate(input.at, 'at'),
    },
    options.registry,
  );
}

/** The record of a placed hold, once the repository has inserted it. */
export function holdPlaced(hold: RetentionHoldAggregate, at: Date): HoldTransitionRecord {
  return Object.freeze({
    operation: 'place',
    holdId: hold.id,
    kind: hold.kind,
    subject: hold.subject,
    before: null,
    after: 'ACTIVE',
    reason: hold.reason,
    actor: hold.placedBy,
    at: validDate(at, 'at'),
  });
}

export interface ReleaseHoldInput {
  readonly releasedBy: unknown;
  readonly at: Date;
  readonly reason: unknown;
}

/** A release: the change `save` writes and the record. */
export interface HoldRelease {
  readonly changes: RetentionHoldChanges;
  readonly record: HoldTransitionRecord;
}

/**
 * `ACTIVE -release-> RELEASED`: the releasing actor must be a `user` (D11); a hold that is not
 * `ACTIVE` is `RETENTION_HOLD_TRANSITION_INVALID` with `details { from, operation: 'release' }`;
 * then the reason is required (`RISK_TRANSITION_REASON_REQUIRED`). A hold is never released before
 * it was placed (`retention_holds_released_at_check`): the placement time is the placing
 * instance's clock, so an `at` earlier than `placedAt` (clock skew between instances) is recorded
 * at the placement instant, in the change and the record alike, rather than refused by the
 * database.
 */
export function releaseHold(
  hold: RetentionHoldAggregate,
  input: ReleaseHoldInput,
  options: LifecycleActorOptions = {},
): HoldRelease {
  const releasedBy = permittedActor('release', input.releasedBy, options);
  if (hold.state !== 'ACTIVE') {
    throw new AppError(RETENTION_HOLD_TRANSITION_INVALID, {
      details: { from: hold.state, operation: 'release' },
    });
  }
  const reason = transitionReason(input.reason);
  const requested = validDate(input.at, 'at');
  const at =
    requested.getTime() < hold.placedAt.getTime() ? new Date(hold.placedAt.getTime()) : requested;
  const release = retentionHoldRelease({ releasedBy, releasedAt: at, reason }, options.registry);
  return Object.freeze({
    changes: Object.freeze({ id: hold.id, version: hold.version, state: 'RELEASED', release }),
    record: Object.freeze({
      operation: 'release',
      holdId: hold.id,
      kind: hold.kind,
      subject: hold.subject,
      before: hold.state,
      after: 'RELEASED',
      reason,
      actor: releasedBy,
      at,
    }),
  });
}
