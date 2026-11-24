import { basisPoints, money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import {
  isAmount,
  isCode,
  isNonZeroAmount,
  isPolicyName,
  isPositiveAmount,
  isProvider,
  isProviderReference,
  isRate,
  isUuid,
  isVersionNumber,
  optional,
} from './checks.js';

describe('the repository input checks (FIX-COM-001 D-8, D-13, D-28)', () => {
  test('a provider key is an opaque lower-case key, never free text', () => {
    for (const ok of ['fake', 'test-provider', 'p1']) expect(isProvider(ok), ok).toBe(true);
    for (const bad of ['', 'Fake', '1p', 'a'.repeat(33), 'with space', 'pro_vider']) {
      expect(isProvider(bad), bad).toBe(false);
    }
  });

  test('a provider reference is printable ASCII without spaces, 1 to 255 characters', () => {
    for (const ok of ['pi_123', 'ch:9/abc', 'x'.repeat(255)]) {
      expect(isProviderReference(ok)).toBe(true);
    }
    for (const bad of ['', 'x'.repeat(256), 'has space', 'tab\there', 'ünïcode', 'line\n']) {
      expect(isProviderReference(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  test('amounts: a Money of @fixora/money only; positive and non-zero variants', () => {
    expect(isAmount(money(0n, 'USD'))).toBe(true);
    expect(isAmount({ amountMinor: 1n, currency: 'USD' })).toBe(false);
    expect(isPositiveAmount(money(1n, 'USD'))).toBe(true);
    expect(isPositiveAmount(money(0n, 'USD'))).toBe(false);
    expect(isPositiveAmount(money(-1n, 'USD'))).toBe(false);
    expect(isNonZeroAmount(money(-1n, 'USD'))).toBe(true);
    expect(isNonZeroAmount(money(0n, 'USD'))).toBe(false);
  });

  test('a rate is a basis-point Rate, never a number', () => {
    expect(isRate(basisPoints(1250))).toBe(true);
    expect(isRate({ bps: 10_001n })).toBe(false);
    expect(isRate({ bps: 12.5 })).toBe(false);
    expect(isRate(1250)).toBe(false);
  });

  test('policy names, codes, uuids and versions', () => {
    expect(isPolicyName('commerce.platform-fee')).toBe(true);
    expect(isPolicyName('fee')).toBe(false);
    expect(isCode('AMOUNT_MISMATCH')).toBe(true);
    expect(isCode('amount')).toBe(false);
    expect(isUuid('0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11')).toBe(true);
    expect(isUuid('0B2A5F0E-3F65-4C34-9C4E-0F9D6F0B9A11')).toBe(false);
    expect(isVersionNumber(1)).toBe(true);
    expect(isVersionNumber(0)).toBe(false);
    expect(optional(isUuid)(null)).toBe(true);
    expect(optional(isUuid)('x')).toBe(false);
  });
});
