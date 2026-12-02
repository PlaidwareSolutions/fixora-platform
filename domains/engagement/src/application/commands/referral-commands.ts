import { randomBytes } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type ReferralDto, toReferralDto } from '../../domain/aggregates/dto.js';
import { ENGAGEMENT_REFERRAL_NOT_FOUND } from '../../domain/errors/engagement-application-errors.js';
import {
  attributeReferral,
  markReferralShared,
} from '../../domain/state-machines/referral-operations.js';
import { isDate, isUuid } from '../../domain/value-objects/checks.js';
import {
  REFERRAL_REFERENCE_BYTES,
  isReferralReference,
  referralReferenceOf,
} from '../../domain/value-objects/referral-reference.js';
import {
  type CommandResult,
  type EngagementRuntime,
  auditChange,
  creationRecord,
  handOver,
  notParticipant,
  observed,
  systemActor,
  userActor,
} from './runtime.js';

/**
 * The Referral commands of FIX-ENG-008 (plan D-1 to D-4, D-7; OD-W9-09 option B: a share link now,
 * Fixora never messages the neighbour and never tells the referrer who joined; no reward). A
 * referral belongs to the acting person: no command takes a referral id or another person's id from
 * a request, so no one can ask for, share or change someone else's. No audit row, event or log line
 * of these commands names a referred person.
 */

/**
 * An instant never earlier than the referral's creation: two instances' clocks, or an event's
 * instant, may run a little behind the one that created the row, and that must not refuse a share
 * or leave a sign-up's event to be retried without end.
 */
const notBefore = (at: Date, floor: Date): Date => (at.getTime() < floor.getTime() ? floor : at);

export interface CreateReferralInput {
  /** The authenticated user: the referrer. */
  readonly actor: unknown;
}

/**
 * `CreateReferral` (D-1): idempotent per person. The first call mints the referral with its
 * reference, `REFERRAL_CREATED` in this transaction and one audit row; a later call, and the loser
 * of two concurrent first calls, returns the same referral and writes nothing. A person whose
 * erasure is cleared or done gets no new referral (nothing personal is written after an erasure):
 * the non-participant answer.
 */
export function createReferralCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: CreateReferralInput,
): Promise<CommandResult<ReferralDto>> {
  const name = 'CreateReferral';
  const actor = userActor(input.actor, name);
  return observed(runtime, name, { type: 'Referral', id: undefined }, async () => {
    const existing = await runtime.referrals.findReferralByReferrer(tx, actor.userId);
    if (existing !== undefined) {
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: existing.id,
        data: toReferralDto(existing),
      });
    }
    if (await runtime.erasures.isErasureUnderway(tx, actor.userId)) throw notParticipant();
    const { created, referral } = await runtime.referrals.createReferral(tx, {
      referrerUserId: actor.userId,
      reference: referralReferenceOf(randomBytes(REFERRAL_REFERENCE_BYTES)),
      createdAt: runtime.clock(),
    });
    if (!created) {
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: referral.id,
        data: toReferralDto(referral),
      });
    }
    await handOver(
      runtime,
      tx,
      name,
      [creationRecord('Referral', 'createReferral', referral.id)],
      actor,
    );
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.referral.created',
      resource: { type: 'referral', id: referral.id },
      before: null,
      after: { state: referral.state, version: referral.version },
    });
    return Object.freeze({
      outcome: 'created' as const,
      aggregateId: referral.id,
      data: toReferralDto(referral),
    });
  });
}

export interface MarkReferralSharedInput {
  /** The authenticated user: the referrer. */
  readonly actor: unknown;
}

/**
 * `MarkReferralShared` (D-3): the referrer's client reports that the share sheet was used. The
 * acting person's own referral only (none: `ENGAGEMENT_REFERRAL_NOT_FOUND`); `CREATED -> SHARED`
 * with one audit row; from `SHARED` or `ATTRIBUTED` it answers the referral as it is and writes
 * nothing (a share can be reported any number of times, and a share after an attribution is not a
 * move back). The machine names no event for a share and none is published.
 */
export function markReferralSharedCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: MarkReferralSharedInput,
): Promise<CommandResult<ReferralDto>> {
  const name = 'MarkReferralShared';
  const actor = userActor(input.actor, name);
  return observed(runtime, name, { type: 'Referral', id: undefined }, async () => {
    const found = await runtime.referrals.findReferralByReferrer(tx, actor.userId);
    if (found === undefined) throw new AppError(ENGAGEMENT_REFERRAL_NOT_FOUND);
    // two reports at once, or a report racing the first attribution: the row is locked and read
    // again before the move, so the later one answers the referral as it is and never a conflict
    const referral =
      found.state === 'CREATED'
        ? ((await runtime.referrals.lockReferralByReference(tx, found.reference)) ?? found)
        : found;
    if (referral.state !== 'CREATED') {
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: referral.id,
        data: toReferralDto(referral),
      });
    }
    const { change, transition } = markReferralShared(
      referral,
      notBefore(runtime.clock(), referral.createdAt),
    );
    const saved = await runtime.referrals.saveReferral(tx, change);
    await handOver(runtime, tx, name, [transition], actor);
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.referral.shared',
      resource: { type: 'referral', id: referral.id },
      before: { state: referral.state, version: referral.version },
      after: { state: saved.state, version: saved.version },
    });
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: referral.id,
      data: toReferralDto(saved),
    });
  });
}

export interface AttributeReferralInput {
  /** A registered system actor (the consumer of `USER_REGISTERED`, Part B). */
  readonly actor: unknown;
  /** The reference the sign-up carried, as received: any value. */
  readonly reference: unknown;
  readonly referredUserId: unknown;
  /** The event the sign-up was announced by: a replay records nothing. */
  readonly sourceEventId: unknown;
  readonly attributedAt: unknown;
}

/** Why an attribution was not recorded: closed codes for the consumer's telemetry, never a person. */
export type AttributionOutcome =
  | 'ATTRIBUTED'
  | 'NO_REFERENCE'
  | 'UNKNOWN_REFERENCE'
  | 'OWN_REFERENCE'
  | 'ALREADY_ATTRIBUTED'
  | 'ERASURE_UNDERWAY';

export interface AttributionResult {
  readonly outcome: AttributionOutcome;
}

/**
 * The attribution of a sign-up (D-4, D-7). A malformed or unknown reference, the referrer's own
 * reference, a person or an event already attributed, and a referrer or a referred person whose
 * erasure is cleared or done are no-ops: nothing is written and nothing fails, so a bad reference
 * can never change a sign-up. Otherwise one attribution row, and on the referral's first the move
 * to `ATTRIBUTED`. The audit row names the referral, never the referred person; no event is
 * published (section 9 names none for an attribution).
 */
export function attributeReferralCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: AttributeReferralInput,
): Promise<AttributionResult> {
  const name = 'AttributeReferral';
  const actor = systemActor(runtime, input.actor, name);
  if (!isUuid(input.referredUserId)) throw new TypeError(`${name}: referredUserId must be a uuid`);
  if (!isUuid(input.sourceEventId)) throw new TypeError(`${name}: sourceEventId must be a uuid`);
  if (!isDate(input.attributedAt)) throw new TypeError(`${name}: attributedAt must be a Date`);
  const referredUserId = input.referredUserId;
  const sourceEventId = input.sourceEventId;
  const attributedAt = input.attributedAt;
  const done = (outcome: AttributionOutcome): AttributionResult => Object.freeze({ outcome });
  return observed(runtime, name, { type: 'Referral', id: undefined }, async () => {
    if (!isReferralReference(input.reference)) return done('NO_REFERENCE');
    const referral = await runtime.referrals.lockReferralByReference(tx, input.reference);
    if (referral === undefined) return done('UNKNOWN_REFERENCE');
    if (referral.referrerUserId === referredUserId) return done('OWN_REFERENCE');
    if (
      (await runtime.erasures.isErasureUnderway(tx, referral.referrerUserId)) ||
      (await runtime.erasures.isErasureUnderway(tx, referredUserId))
    ) {
      return done('ERASURE_UNDERWAY');
    }
    const { recorded } = await runtime.referrals.recordAttribution(tx, {
      referralId: referral.id,
      referredUserId,
      sourceEventId,
      attributedAt,
    });
    if (!recorded) return done('ALREADY_ATTRIBUTED');
    if (referral.state !== 'ATTRIBUTED') {
      const { change, transition } = attributeReferral(
        referral,
        notBefore(attributedAt, referral.createdAt),
      );
      const saved = await runtime.referrals.saveReferral(tx, change);
      await handOver(runtime, tx, name, [transition], actor);
      await auditChange(runtime, tx, {
        actor,
        action: 'engagement.referral.attributed',
        resource: { type: 'referral', id: referral.id },
        before: { state: referral.state, version: referral.version },
        after: { state: saved.state, version: saved.version },
      });
    }
    return done('ATTRIBUTED');
  });
}
