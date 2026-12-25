import { describe, expect, it } from 'vitest';

import { missingPayoutItem } from './charge-check';
import { type Item, item, payment, payout, usd } from './fixtures';

/** When "read the charge again" is shown (FIX-OPSW-008): from the fields the server sent. */
const capture = { id: 'capture', amount: usd(30000), captured_at: '2026-12-20T11:00:00.000Z' };
const differs = (change: Partial<Item> = {}) =>
  item({ kind: 'PAYOUT_NOT_CREATED', difference: usd(-500), ...change });
const shown = (...reconciliation_items: Item[]) =>
  missingPayoutItem(payment({ state: 'CAPTURED', capture, reconciliation_items }));

describe('read the charge again', () => {
  it.each([-500, 500])('an item with a difference of %i, open or closed', (cents) => {
    expect(shown(differs({ difference: usd(cents) }))).toBeDefined();
    expect(shown(differs({ difference: usd(cents), status: 'RESOLVED' }))).toBeDefined();
  });

  it('one item with a difference among others is enough', () => {
    expect(shown(item(), differs({ difference: usd(0) }), differs({ id: 'second' }))?.id).toBe(
      'second',
    );
  });

  it('not for a fee that is not read yet, for another kind of item, or without one', () => {
    expect(shown(differs({ difference: usd(0) }))).toBeUndefined();
    expect(shown(differs({ kind: 'PROVIDER_CALL_MISMATCH' }))).toBeUndefined();
    expect(shown()).toBeUndefined();
  });

  it('a difference that cannot be read still shows it: the server decides', () => {
    expect(shown(differs({ difference: { amount_minor: 1.5, currency: 'USD' } }))).toBeDefined();
  });

  it('not once a payout exists, and not without a charge', () => {
    const { id, amount, state, state_changed_at, version } = payout();
    const data = payment({ state: 'CAPTURED', capture, reconciliation_items: [differs()] });
    expect(
      missingPayoutItem({
        ...data,
        payouts: [{ id, amount, state, state_changed_at, version }],
      }),
    ).toBeUndefined();
    expect(missingPayoutItem({ ...data, capture: null })).toBeUndefined();
  });
});
