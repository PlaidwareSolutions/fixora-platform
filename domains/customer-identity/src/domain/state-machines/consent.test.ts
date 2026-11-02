import { describe, expect, test } from 'vitest';

import {
  CONSENT_OPERATIONS,
  CONSENT_STATES,
  CONSENT_TRANSITIONS,
  grantConsent,
  transitionConsent,
  withdrawConsent,
} from './consent.js';
import {
  CONSENT_TYPES,
  type ConsentKey,
  type ConsentRecord,
  type EffectiveConsentStatus,
  effectiveConsent,
} from '../aggregates/consent-ledger.js';

/** FIX-ID-003 AC-01, AC-03 and AC-04 for the Consent machine (D1). */

const USER = '00000000-0000-4000-8000-000000000001';
const keyOf = (consentType: (typeof CONSENT_TYPES)[number]): ConsentKey => ({
  userId: USER,
  consentType,
  scope: 'homeowner_account',
  householdId: null,
});

describe('FIX-ID-003 Consent state machine', () => {
  test('the module table is the requirement table', () => {
    expect(CONSENT_TRANSITIONS).toEqual({
      GrantConsent: { from: ['NOT_GRANTED', 'WITHDRAWN'], to: 'GRANTED' },
      WithdrawConsent: { from: ['GRANTED'], to: 'WITHDRAWN' },
    });
  });

  const cases = CONSENT_OPERATIONS.flatMap((operation) =>
    CONSENT_STATES.map((state) => ({ operation, state })),
  );

  test.each(cases)('AC-01: $operation from $state', ({ operation, state }) => {
    const rule = CONSENT_TRANSITIONS[operation];
    const result = transitionConsent(state, operation, { key: keyOf('marketing') });
    if ((rule.from as readonly string[]).includes(state)) {
      expect(result.outcome).toBe('changed');
      if (result.outcome !== 'changed') return;
      // AC-04: a transition is always a new record to append, never a rewrite
      expect(result.state).toEqual({ ...keyOf('marketing'), status: rule.to });
      expect(result.audit.before.status).toBe(state);
      expect(result.audit.after.status).toBe(rule.to);
    } else {
      expect(result.outcome).toBe('refused');
      if (result.outcome !== 'refused') return;
      expect(result.error.code).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
      expect(result.error.details).toEqual({
        machine: 'consent',
        operation,
        current_state: state,
      });
      expect(result.alreadyInState).toBe(state === rule.to);
    }
  });

  test('AC-03: each of the five consents changes on its own; the others keep their effective status', () => {
    expect(CONSENT_TYPES).toHaveLength(5);
    expect(CONSENT_TYPES).toContain('waitlist');
    for (const changedType of CONSENT_TYPES) {
      const records: ConsentRecord[] = CONSENT_TYPES.map((type, index) => ({
        ...keyOf(type),
        id: `id-${type}`,
        seq: String(index + 1),
        status: 'GRANTED',
        policyOrTermsVersion: null,
        effectiveAt: new Date(0),
        recordedAt: new Date(0),
      }));
      const withdrawal = withdrawConsent('GRANTED', { key: keyOf(changedType) });
      expect(withdrawal.outcome).toBe('changed');
      if (withdrawal.outcome !== 'changed') continue;
      expect(withdrawal.state.consentType).toBe(changedType);
      records.push({
        ...withdrawal.state,
        id: 'id-new',
        seq: '99',
        policyOrTermsVersion: null,
        effectiveAt: new Date(0),
        recordedAt: new Date(0),
      });
      for (const type of CONSENT_TYPES) {
        const expected: EffectiveConsentStatus = type === changedType ? 'WITHDRAWN' : 'GRANTED';
        expect(effectiveConsent(records, keyOf(type))).toBe(expected);
      }
    }
  });

  test('a grant carries the policy version and business time through; named functions agree', () => {
    const effectiveAt = new Date('2026-11-01T00:00:00.000Z');
    const result = grantConsent('NOT_GRANTED', {
      key: keyOf('waitlist'),
      policyOrTermsVersion: 'privacy-2026-11',
      effectiveAt,
    });
    expect(result.outcome === 'changed' && result.state).toEqual({
      ...keyOf('waitlist'),
      status: 'GRANTED',
      policyOrTermsVersion: 'privacy-2026-11',
      effectiveAt,
    });
    expect(() =>
      grantConsent('MAYBE' as EffectiveConsentStatus, { key: keyOf('marketing') }),
    ).toThrow(/unknown state/);
  });
});
