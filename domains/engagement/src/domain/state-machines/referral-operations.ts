import type { Referral, ReferralChange } from '../aggregates/model.js';
import { assertThat, isDate } from '../value-objects/checks.js';
import { mintChange } from './changes.js';
import { type TransitionRecord, assertReferral, moveTarget, record } from './common.js';
import { REFERRAL_MACHINE } from './transitions.js';

/**
 * The Referral operations of FIX-ENG-008 (plan D-3; OD-W9-09 option B). `markReferralShared` is the
 * referrer's client reporting that the share sheet was used (`CREATED -> SHARED`);
 * `attributeReferral` is the first attributed sign-up (`CREATED or SHARED -> ATTRIBUTED`). The row
 * is checked first: a pair the table does not hold is `ENGAGEMENT_INVALID_STATE_TRANSITION`. Nothing
 * qualifies and nothing expires: no operation enters `QUALIFIED` or `EXPIRED` until the owner names
 * them. Pure: no clock, no database.
 */
export interface ReferralResult {
  readonly change: ReferralChange;
  readonly transition: TransitionRecord;
}

export function markReferralShared(referral: Referral, at: Date): ReferralResult {
  const operation = 'markReferralShared';
  assertReferral(referral, operation);
  const to = moveTarget(REFERRAL_MACHINE, referral.state, operation);
  assertThat(isDate(at), operation, 'at', 'a valid Date');
  return Object.freeze({
    change: mintChange({
      id: referral.id,
      state: to,
      sharedAt: at,
      attributedAt: referral.attributedAt,
      version: referral.version,
    }),
    transition: record(REFERRAL_MACHINE, operation, referral, referral.state, to),
  });
}

export function attributeReferral(referral: Referral, at: Date): ReferralResult {
  const operation = 'attributeReferral';
  assertReferral(referral, operation);
  const to = moveTarget(REFERRAL_MACHINE, referral.state, operation);
  assertThat(isDate(at), operation, 'at', 'a valid Date');
  return Object.freeze({
    change: mintChange({
      id: referral.id,
      state: to,
      sharedAt: referral.sharedAt,
      attributedAt: at,
      version: referral.version,
    }),
    transition: record(REFERRAL_MACHINE, operation, referral, referral.state, to),
  });
}
