import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { HomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import type { RetentionHoldSubjectType } from '@fixora/domain-trust-risk/application';

/**
 * Whether the person or home a retention hold names exists (FIX-RISK-005, amendment of 2027-01-02;
 * ADR-0011 S2, S4, S6, P1). Trust & Risk reads no other domain, so the composition root asks the
 * owning domain's public facade, built on the decision pool, before the place command runs: a user
 * through `userExists`, a property through `propertyExists`, each in any status. `false` is an
 * unknown subject (`RETENTION_HOLD_SUBJECT_UNKNOWN`); a rejection is a failed read, passed through so
 * the route fails closed with `RISK_INPUT_SOURCE_UNAVAILABLE`. Only a boolean leaves here.
 */

export interface HoldSubject {
  readonly type: RetentionHoldSubjectType;
  readonly id: string;
}

export type HoldSubjectReader = (subject: HoldSubject) => Promise<boolean>;

export function createHoldSubjectReader(
  identity: Pick<CustomerIdentityFacade, 'userExists'>,
  home: Pick<HomeIntelligenceFacade, 'propertyExists'>,
): HoldSubjectReader {
  if (typeof identity.userExists !== 'function' || typeof home.propertyExists !== 'function') {
    throw new TypeError(
      'createHoldSubjectReader: the Customer & Identity and Home Intelligence facades are required',
    );
  }
  return (subject) =>
    subject.type === 'user' ? identity.userExists(subject.id) : home.propertyExists(subject.id);
}

/** The refusing reader of the route-table stubs: every read fails, so a hold is not placed. */
export const REFUSING_HOLD_SUBJECT: HoldSubjectReader = Object.freeze((): Promise<boolean> =>
  Promise.reject(new Error('the route-table stub reads no hold subject')),
);
