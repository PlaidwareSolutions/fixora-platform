import { describe, expect, test } from 'vitest';

import {
  CONSENT_STATUSES,
  CONSENT_TYPES,
  type ConsentKey,
  type ConsentRecord,
  effectiveConsent,
  isConsentScope,
  isConsentStatus,
  isConsentType,
  isWordingBound,
} from './consent-ledger.js';

const USER = '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e';
const HOUSEHOLD_A = '1c9f3d4e-6e2b-4a7c-8d8e-3f5b7c9d1e2f';
const HOUSEHOLD_B = '2d0a4e5f-7f3c-4b8d-9e9f-4a6c8d0e2f3a';
const PROPERTY = 'property:7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

const key = (overrides: Partial<ConsentKey> = {}): ConsentKey => ({
  userId: USER,
  consentType: 'media_capture',
  scope: 'homeowner_account',
  householdId: null,
  ...overrides,
});

let seq = 0;
const record = (
  status: ConsentRecord['status'],
  overrides: Partial<ConsentRecord> = {},
): ConsentRecord => {
  seq += 1;
  return {
    ...key(),
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    seq: String(seq),
    status,
    policyOrTermsVersion: null,
    effectiveAt: new Date('2026-11-01T00:00:00Z'),
    recordedAt: new Date('2026-11-02T00:00:00Z'),
    ...overrides,
  };
};

describe('AC-05: the consent types are exactly the six of FD-14 statement 1 as amended on 2026-12-29', () => {
  test('the closed set, in order, with the waitlist consent of OD-0011-3 and voice input', () => {
    expect(CONSENT_TYPES).toEqual([
      'media_capture',
      'audio_narration',
      'ai_training_evaluation',
      'marketing',
      'waitlist',
      'voice_input',
    ]);
    // FIX-ID-010 D-5, D-6: the other five keep their rules until a change of their own
    expect(CONSENT_TYPES.filter(isWordingBound)).toEqual(['voice_input']);
    expect(Object.isFrozen(CONSENT_TYPES)).toBe(true);
    for (const type of CONSENT_TYPES) expect(isConsentType(type)).toBe(true);
    for (const value of ['terms', 'media', 'MARKETING', 'location', '', undefined]) {
      expect(isConsentType(value)).toBe(false);
    }
  });

  test('recorded statuses are GRANTED and WITHDRAWN; NOT_GRANTED is never recorded', () => {
    expect(CONSENT_STATUSES).toEqual(['GRANTED', 'WITHDRAWN']);
    expect(isConsentStatus('NOT_GRANTED')).toBe(false);
  });

  test('a scope is an identifier, optionally with a uuid, never free text', () => {
    for (const value of ['homeowner_account', PROPERTY, 'waitlist']) {
      expect(isConsentScope(value)).toBe(true);
    }
    for (const value of [
      'Jane Doe',
      'jane@example.com',
      'property:not-a-uuid',
      'property:7A1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D',
      `a${'b'.repeat(128)}`,
      '',
    ]) {
      expect(isConsentScope(value)).toBe(false);
    }
  });
});

describe('AC-04 (D8): effective consent is derived from the latest record by seq', () => {
  test('no record of the key is NOT_GRANTED', () => {
    expect(effectiveConsent([], key())).toBe('NOT_GRANTED');
  });

  test('grant, withdraw, grant reads GRANTED; a final withdrawal reads WITHDRAWN', () => {
    const history = [record('GRANTED'), record('WITHDRAWN'), record('GRANTED')];
    expect(effectiveConsent(history, key())).toBe('GRANTED');
    expect(effectiveConsent([...history, record('WITHDRAWN')], key())).toBe('WITHDRAWN');
  });

  test('order is seq, never effectiveAt or array position: a withdrawal recorded later with an earlier business time wins', () => {
    const grant = record('GRANTED', { effectiveAt: new Date('2026-11-02T00:00:00Z') });
    const withdrawal = record('WITHDRAWN', { effectiveAt: new Date('2026-01-01T00:00:00Z') });
    expect(effectiveConsent([withdrawal, grant], key())).toBe('WITHDRAWN');
  });

  test('seq compares as an integer, not as text', () => {
    const early = record('GRANTED', { seq: '9' });
    const late = record('WITHDRAWN', { seq: '10' });
    expect(effectiveConsent([late, early], key())).toBe('WITHDRAWN');
  });

  test('a record on another type, scope, household or user never counts (fail closed)', () => {
    const history = [
      record('GRANTED', { consentType: 'marketing' }),
      record('GRANTED', { scope: PROPERTY }),
      record('GRANTED', { householdId: HOUSEHOLD_A }),
      record('GRANTED', { userId: '3e1b5f6a-8a4d-4c9e-8f0a-5b7d9e1f3a4b' }),
    ];
    expect(effectiveConsent(history, key())).toBe('NOT_GRANTED');
    expect(effectiveConsent(history, key({ consentType: 'marketing' }))).toBe('GRANTED');
    expect(effectiveConsent(history, key({ householdId: HOUSEHOLD_A }))).toBe('GRANTED');
    expect(effectiveConsent(history, key({ householdId: HOUSEHOLD_B }))).toBe('NOT_GRANTED');
  });
});
