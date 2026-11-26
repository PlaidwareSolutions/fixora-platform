import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import { isPaymentProviderFact, mintPaymentFact } from './facts.js';
import { testPaymentFact } from './testing.js';

/** FIX-COM-006 plan D-6 (ADR-0019 PC-7): a provider fact exists only as this package minted it. */
const AT = new Date('2026-11-25T10:00:00.000Z');
const minted = () =>
  mintPaymentFact({
    subject: 'CAPTURE',
    outcome: 'CONFIRMED',
    providerReference: 'ch_1',
    amount: money(100n, 'USD'),
    ask: {
      kind: 'RECORDED',
      operationId: '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b',
      amount: money(100n, 'USD'),
    },
    occurredAt: AT,
    origin: { kind: 'PROVIDER_RESPONSE', operationId: '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b' },
    needsConfirmation: false,
  });

describe('minted provider facts', () => {
  test('a minted fact is recognised; a hand-built, spread or JSON copy is not', () => {
    const fact = minted();
    expect(isPaymentProviderFact(fact)).toBe(true);
    expect(isPaymentProviderFact({ ...fact })).toBe(false);
    expect(isPaymentProviderFact(JSON.parse(JSON.stringify(fact)))).toBe(false);
    expect(isPaymentProviderFact({ subject: 'CAPTURE', outcome: 'CONFIRMED' })).toBe(false);
    for (const value of [null, undefined, 'fact', 1])
      expect(isPaymentProviderFact(value)).toBe(false);
  });

  test('a fact is frozen to its origin, and its time cannot be changed through the Date', () => {
    const fact = minted();
    expect(Object.isFrozen(fact)).toBe(true);
    expect(Object.isFrozen(fact.origin)).toBe(true);
    fact.occurredAt?.setTime(0);
    expect(fact.occurredAt).toEqual(AT);
    expect(() => {
      (fact as { outcome: string }).outcome = 'DECLINED';
    }).toThrow(TypeError);
  });

  test('a confirmed fact without the provider amount or time cannot be minted (PC-7)', () => {
    expect(() => mintPaymentFact({ ...minted(), amount: null })).toThrow(TypeError);
    expect(() => mintPaymentFact({ ...minted(), occurredAt: null })).toThrow(TypeError);
    expect(() => mintPaymentFact({ ...minted(), outcome: 'DECLINED', occurredAt: null })).toThrow(
      TypeError,
    );
    expect(
      mintPaymentFact({ ...minted(), outcome: 'UNKNOWN', amount: null, occurredAt: null }).outcome,
    ).toBe('UNKNOWN');
  });

  test('review A1: a Fixora-initiated subject carries an ask or is unjoined; a dispute carries none', () => {
    expect(() => mintPaymentFact({ ...minted(), ask: { kind: 'NONE' } })).toThrow(TypeError);
    expect(mintPaymentFact({ ...minted(), ask: { kind: 'HELD' } }).ask).toEqual({
      kind: 'HELD',
    });
    expect(() => mintPaymentFact({ ...minted(), subject: 'DISPUTE' })).toThrow(TypeError);
    expect(mintPaymentFact({ ...minted(), subject: 'DISPUTE', ask: { kind: 'NONE' } }).ask).toEqual(
      {
        kind: 'NONE',
      },
    );
  });

  test('PC-5a: a read always needs a person, whatever the minting caller says', () => {
    expect(
      mintPaymentFact({ ...minted(), origin: { kind: 'PROVIDER_READ', operationId: null } })
        .needsConfirmation,
    ).toBe(true);
    expect(minted().needsConfirmation).toBe(false);
  });

  test('the test-only builder mints facts the rules recognise', () => {
    expect(isPaymentProviderFact(testPaymentFact({ amount: money(1n, 'USD') }))).toBe(true);
  });
});
