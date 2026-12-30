import type { TransitionResult, TransitionRule } from './transition.js';
import { applyRule, changed, isRefused, ruleFor, stateInvalid } from './transition.js';
import {
  type ConsentKey,
  type EffectiveConsent,
  type EffectiveConsentStatus,
  type NewConsentRecord,
  isConsentStatus,
  isConsentType,
  isWordingBound,
} from '../aggregates/consent-ledger.js';

/**
 * The Consent state machine per user and type (specification section 5; FIX-ID-003 D1). A grant
 * after a withdrawal appends a new `GRANTED` record; no record is ever rewritten. Each of the five
 * FD-14 consents has its own stream, so a transition reads and writes exactly one key; terms
 * acceptance writes none (invariant 3). The state is the effective status of the key, `NOT_GRANTED`
 * when no record exists.
 *
 * **A consent bound to its wording** (`isWordingBound`; FIX-ID-010, amendment of 2026-12-29;
 * G-HO-CONSENT-1): a grant that names another wording version than the effective grant is a change
 * from `GRANTED` to `GRANTED` and appends a record; the same version stays a repeat, and a grant that
 * names none never replaces one. A withdrawal records the version of the grant it withdraws.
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
  effective: EffectiveConsentStatus | EffectiveConsent,
  operation: ConsentOperation,
  change: ConsentChange,
): TransitionResult<NewConsentRecord> {
  const { status: stated, policyOrTermsVersion: held } =
    typeof effective === 'string' ? { status: effective, policyOrTermsVersion: null } : effective;
  const current = stated === 'NOT_GRANTED' || isConsentStatus(stated) ? stated : stateInvalid();
  if (!isConsentType(change.key.consentType)) stateInvalid();
  const rule = ruleFor(CONSENT_TRANSITIONS, operation, 'transitionConsent');
  const bound = isWordingBound(change.key.consentType);
  const renewed =
    bound &&
    operation === 'GrantConsent' &&
    current === 'GRANTED' &&
    change.policyOrTermsVersion !== undefined &&
    change.policyOrTermsVersion !== held;
  const outcome = renewed ? { to: rule.to } : applyRule('consent', operation, rule, current);
  if (isRefused(outcome)) return outcome;
  const version =
    bound && operation === 'WithdrawConsent' ? (held ?? undefined) : change.policyOrTermsVersion;
  const status = outcome.to === 'GRANTED' ? 'GRANTED' : 'WITHDRAWN';
  const record: NewConsentRecord = {
    userId: change.key.userId,
    consentType: change.key.consentType,
    scope: change.key.scope,
    householdId: change.key.householdId,
    status,
    ...(version === undefined ? {} : { policyOrTermsVersion: version }),
    ...(change.effectiveAt === undefined ? {} : { effectiveAt: change.effectiveAt }),
  };
  const summary = (state: string, wording: string | null) => ({
    user_id: change.key.userId,
    consent_type: change.key.consentType,
    scope: change.key.scope,
    household_id: change.key.householdId,
    status: state,
    // a renewed grant changes nothing else, so the audit has to name the wording
    ...(bound ? { policy_or_terms_version: wording } : {}),
  });
  return changed(Object.freeze(record), summary(current, held), summary(status, version ?? null));
}

export const grantConsent = (
  effective: EffectiveConsentStatus | EffectiveConsent,
  change: ConsentChange,
): TransitionResult<NewConsentRecord> => transitionConsent(effective, 'GrantConsent', change);

export const withdrawConsent = (
  effective: EffectiveConsentStatus | EffectiveConsent,
  change: ConsentChange,
): TransitionResult<NewConsentRecord> => transitionConsent(effective, 'WithdrawConsent', change);
