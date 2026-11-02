import type { TransitionResult, TransitionRule } from './transition.js';
import { applyRule, changed, isRefused, ruleFor, stateInvalid } from './transition.js';
import {
  type ConsentKey,
  type EffectiveConsentStatus,
  type NewConsentRecord,
  isConsentStatus,
  isConsentType,
} from '../aggregates/consent-ledger.js';

/**
 * The Consent state machine per user and type (specification section 5; FIX-ID-003 D1). A grant
 * after a withdrawal appends a new `GRANTED` record; no record is ever rewritten. Each of the five
 * FD-14 consents has its own stream, so a transition reads and writes exactly one key; terms
 * acceptance writes none (invariant 3). The state is the effective status of the key, `NOT_GRANTED`
 * when no record exists.
 */

export const CONSENT_OPERATIONS = Object.freeze(['GrantConsent', 'WithdrawConsent'] as const);

export type ConsentOperation = (typeof CONSENT_OPERATIONS)[number];

export const CONSENT_STATES = Object.freeze(['NOT_GRANTED', 'GRANTED', 'WITHDRAWN'] as const);

export const CONSENT_TRANSITIONS: Readonly<
  Record<ConsentOperation, TransitionRule<EffectiveConsentStatus>>
> = Object.freeze({
  GrantConsent: Object.freeze({
    from: Object.freeze(['NOT_GRANTED', 'WITHDRAWN'] as const),
    to: 'GRANTED',
  }),
  WithdrawConsent: Object.freeze({ from: Object.freeze(['GRANTED'] as const), to: 'WITHDRAWN' }),
});

export interface ConsentChange {
  readonly key: ConsentKey;
  readonly policyOrTermsVersion?: string;
  readonly effectiveAt?: Date;
}

/** The record to append for one consent transition, or the D2 refusal (`alreadyInState` on a repeat). */
export function transitionConsent(
  effective: EffectiveConsentStatus,
  operation: ConsentOperation,
  change: ConsentChange,
): TransitionResult<NewConsentRecord> {
  const current =
    effective === 'NOT_GRANTED' || isConsentStatus(effective) ? effective : stateInvalid();
  if (!isConsentType(change.key.consentType)) stateInvalid();
  const rule = ruleFor(CONSENT_TRANSITIONS, operation, 'transitionConsent');
  const outcome = applyRule('consent', operation, rule, current);
  if (isRefused(outcome)) return outcome;
  const status = outcome.to === 'GRANTED' ? 'GRANTED' : 'WITHDRAWN';
  const record: NewConsentRecord = {
    userId: change.key.userId,
    consentType: change.key.consentType,
    scope: change.key.scope,
    householdId: change.key.householdId,
    status,
    ...(change.policyOrTermsVersion === undefined
      ? {}
      : { policyOrTermsVersion: change.policyOrTermsVersion }),
    ...(change.effectiveAt === undefined ? {} : { effectiveAt: change.effectiveAt }),
  };
  const summary = (state: string) => ({
    user_id: change.key.userId,
    consent_type: change.key.consentType,
    scope: change.key.scope,
    household_id: change.key.householdId,
    status: state,
  });
  return changed(Object.freeze(record), summary(current), summary(status));
}

export const grantConsent = (
  effective: EffectiveConsentStatus,
  change: ConsentChange,
): TransitionResult<NewConsentRecord> => transitionConsent(effective, 'GrantConsent', change);

export const withdrawConsent = (
  effective: EffectiveConsentStatus,
  change: ConsentChange,
): TransitionResult<NewConsentRecord> => transitionConsent(effective, 'WithdrawConsent', change);
