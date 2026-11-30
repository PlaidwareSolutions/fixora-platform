import { describe, expect, it } from 'vitest';

import {
  CLEAR_REASON_CODES,
  CODE_PATTERN,
  PROVIDER_KEY_PATTERN,
  UUID,
  backgroundCheckBody,
  isClearReason,
  overrideBody,
  providerReferenceValid,
  reasonTextValid,
  reasonedBody,
  versionBody,
} from './bodies';

describe('the bodies are the contract shapes (FIX-OPSW-007 D-5)', () => {
  it('carry exactly the contract fields', () => {
    expect(versionBody(3)).toEqual({ expected_version: 3 });
    expect(reasonedBody(3, 'FIXTURE_REASON')).toEqual({
      expected_version: 3,
      reason_code: 'FIXTURE_REASON',
    });
    expect(backgroundCheckBody('fixture-provider', 'ref-1')).toEqual({
      provider_key: 'fixture-provider',
      provider_reference: 'ref-1',
    });
    expect(overrideBody('MANUAL_STAFF_CLEAR', 'checked with the company')).toEqual({
      clear_reason_code: 'MANUAL_STAFF_CLEAR',
      reason: 'checked with the company',
    });
  });

  it('offers the three clear reasons of the contract and nothing else', () => {
    expect([...CLEAR_REASON_CODES].sort()).toEqual([
      'CREDENTIAL_RENEWED',
      'ISSUED_IN_ERROR',
      'MANUAL_STAFF_CLEAR',
    ]);
    expect(isClearReason('MANUAL_STAFF_CLEAR')).toBe(true);
    expect(isClearReason('ANYTHING_ELSE')).toBe(false);
  });
});

describe('the local checks are the limits the server states (D-7)', () => {
  it('a reason code is the Supply pattern', () => {
    expect(CODE_PATTERN.test('FIXTURE_REASON_1')).toBe(true);
    for (const bad of ['', 'lower', '1LEADING', 'WITH SPACE', `A${'B'.repeat(64)}`]) {
      expect(CODE_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it('the override reason: non-blank, at most 1,000 code points, no control character (transitionReason)', () => {
    expect(reasonTextValid('checked with the company')).toBe(true);
    expect(reasonTextValid('   ')).toBe(false);
    expect(reasonTextValid('')).toBe(false);
    expect(reasonTextValid('a'.repeat(1000))).toBe(true);
    expect(reasonTextValid('a'.repeat(1001))).toBe(false);
    // a surrogate pair is one code point, as the server counts it
    expect(reasonTextValid('\u{1F600}'.repeat(1000))).toBe(true);
    expect(reasonTextValid('line one\nline two')).toBe(false);
    expect(reasonTextValid('tab\there')).toBe(false);
    expect(reasonTextValid('c1\u0085')).toBe(false);
  });

  it('the provider key and reference as the contract and the command check them', () => {
    expect(PROVIDER_KEY_PATTERN.test('fixture-provider')).toBe(true);
    expect(PROVIDER_KEY_PATTERN.test('Fixture')).toBe(false);
    expect(providerReferenceValid('ref-1')).toBe(true);
    expect(providerReferenceValid('')).toBe(false);
    expect(providerReferenceValid('r'.repeat(256))).toBe(true);
    expect(providerReferenceValid('r'.repeat(257))).toBe(false);
    expect(providerReferenceValid('a\nb')).toBe(false);
  });

  it('a technician id in the address is a lower-case uuid', () => {
    expect(UUID.test('00000501-0000-4000-8000-000000000000')).toBe(true);
    expect(UUID.test('not-an-id')).toBe(false);
  });
});
