import { describe, expect, it } from 'vitest';

import { entryKindFor, fixtureReference, isMethodReference } from './entry';
import { addressWithoutReturn, isProviderReturn } from './provider-return';

describe('FIX-HO-013 D-6: the card entry port', () => {
  it('the fixture exists in development only; staging and production have no fake provider', () => {
    expect(entryKindFor('development')).toBe('fixture');
    expect(entryKindFor('staging')).toBe('unavailable');
    expect(entryKindFor('production')).toBe('unavailable');
  });

  it('the fixture reference is opaque, fits the contract and is never shaped like a card number', () => {
    const reference = fixtureReference(() => '0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b');
    expect(reference).toBe('fixture-method-0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b');
    expect(isMethodReference(reference)).toBe(true);
    expect(/\d{13,19}/.test(reference.replace(/-/g, ''))).toBe(false);
  });

  it('AC-5: a card-number-shaped value is never a method reference the app would send', () => {
    for (const value of [
      '4242424242424242',
      '4242 4242 4242 4242',
      '4242-4242-4242-4242',
      '',
      ' x',
    ])
      expect(isMethodReference(value), value).toBe(false);
    expect(isMethodReference('pm_1Abc')).toBe(true);
  });
});

describe('FIX-HO-013 D-7, rule 1: a provider return is a refetch, never a result', () => {
  it('any query is a return; its values are never read, and the address keeps the path alone', () => {
    expect(isProviderReturn('?redirect_status=succeeded&payment_intent=pi_1')).toBe(true);
    expect(isProviderReturn('?redirect_status=failed')).toBe(true);
    expect(isProviderReturn('')).toBe(false);
    expect(isProviderReturn('?')).toBe(false);
    expect(addressWithoutReturn('/service/x/payment')).toBe('/service/x/payment');
  });

  it('the module takes the query as one opaque string and returns only booleans and the path', () => {
    // the return's words decide nothing: success and failure answers are the same signal
    expect(isProviderReturn('?redirect_status=succeeded')).toBe(
      isProviderReturn('?redirect_status=failed'),
    );
  });
});
