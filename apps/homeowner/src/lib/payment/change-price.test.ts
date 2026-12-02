import { describe, expect, it } from 'vitest';

import { type ChangePrice, changePricesOf, readChangePrice } from './change-price';
import { describePriceChange, formatAmount, readPrice, readPriceChange } from './money';

const CHANGE = '88888888-8888-4888-8888-888888888888';
const usd = (minor: number, currency = 'USD') => ({ amount_minor: minor, currency });
const price = (labor: number, materials?: number, currency = 'USD') => ({
  total: usd(labor + (materials ?? 0), currency),
  lines: [
    { kind: 'LABOR', amount: usd(labor, currency) },
    ...(materials === undefined ? [] : [{ kind: 'MATERIALS', amount: usd(materials, currency) }]),
  ],
});
const body = (pending: unknown): Record<string, unknown> => ({
  work_order_id: '66666666-6666-4666-8666-666666666666',
  work_order_state: 'SCOPE_CHANGE_PENDING',
  pending,
  last_decision: null,
  can_approve_scope_change: true,
  can_reject_scope_change: true,
});
const pending = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  scope_change_id: CHANGE,
  version: 2,
  base_work_description: 'Clear the condensate line',
  proposed_work_description: 'Clear the line and replace the trap',
  base_price: price(12500),
  proposed_price: price(15000, 3550),
  price_change: usd(6050),
  ...over,
});
const UNREADABLE: ChangePrice = { kind: 'unreadable' };

describe('FIX-HO-022 D-2, D-3: the prices of a scope change, exactly as the server sent them', () => {
  it('reads both prices and the signed change that makes the proposed total from the base total', () => {
    const read = readChangePrice(body(pending()));
    if (read.kind !== 'prices') throw new Error(read.kind);
    expect(read.changeId).toBe(CHANGE);
    expect(read.base === null ? '' : formatAmount(read.base.total)).toBe('$125.00');
    expect(read.proposed?.lines.map((l) => l.kind)).toEqual(['LABOR', 'MATERIALS']);
    expect(read.proposed === null ? '' : formatAmount(read.proposed.total)).toBe('$185.50');
    expect(read.change?.amountMinor).toBe(6050n);
    // only the allowlist leaves: no words, no version, no id but the change's
    expect(Object.keys(read).sort()).toEqual(['base', 'change', 'changeId', 'kind', 'proposed']);
  });

  it('reads a lower total as a negative change and an equal total as zero', () => {
    const lower = readChangePrice(
      body(
        pending({
          base_price: price(15000),
          proposed_price: price(12500),
          price_change: usd(-2500),
        }),
      ),
    );
    expect(lower).toMatchObject({ kind: 'prices', change: { amountMinor: -2500n } });
    const same = readChangePrice(
      body(pending({ proposed_price: price(12500), price_change: usd(0) })),
    );
    expect(same).toMatchObject({ kind: 'prices', change: { amountMinor: 0n } });
  });

  it('no change waiting is none; nulls are read as the server not showing this reader a price', () => {
    expect(readChangePrice(body(null))).toEqual({ kind: 'none' });
    expect(
      readChangePrice(
        body(pending({ base_price: null, proposed_price: null, price_change: null })),
      ),
    ).toEqual({ kind: 'prices', changeId: CHANGE, base: null, proposed: null, change: null });
    // a base version recorded without a price: the proposed price is shown, no change is stated
    expect(readChangePrice(body(pending({ base_price: null, price_change: null })))).toMatchObject({
      kind: 'prices',
      base: null,
      proposed: { total: { amountMinor: 18550n } },
      change: null,
    });
  });

  it('fails closed: a change that does not agree with the prices, stands beside a missing price, or is missing beside two prices', () => {
    for (const over of [
      { price_change: usd(6051) },
      { price_change: usd(-6050) },
      { price_change: usd(6050, 'CAD') },
      { price_change: null },
      { price_change: { amount_minor: 6050 } },
      { price_change: { amount_minor: 6050.5, currency: 'USD' } },
      { price_change: { amount_minor: '6050', currency: 'USD' } },
      { base_price: null },
      { proposed_price: null },
      { base_price: null, proposed_price: null },
    ]) {
      expect(readChangePrice(body(pending(over))), JSON.stringify(over)).toEqual(UNREADABLE);
    }
  });

  it('fails closed: a price that cannot be read whole, two currencies, a missing key or another shape', () => {
    const missing = pending();
    delete missing.price_change;
    for (const raw of [
      body(pending({ base_price: { ...price(12500), total: usd(12501) } })),
      body(pending({ proposed_price: { ...price(15000, 3550), fee: usd(100) } })),
      body(pending({ base_price: price(12500, undefined, 'CAD') })),
      body(pending({ base_price: 12500 })),
      body(pending({ scope_change_id: 7 })),
      body(missing),
      body('pending'),
      body([pending()]),
      null,
      'body',
      [],
    ]) {
      expect(readChangePrice(raw), JSON.stringify(raw)).toEqual(UNREADABLE);
    }
  });

  it('a key on a prototype is not the body own key', () => {
    const inherited = Object.create(pending()) as Record<string, unknown>;
    inherited.scope_change_id = CHANGE;
    expect(readChangePrice(body(inherited))).toEqual(UNREADABLE);
  });
});

describe('FIX-HO-022 D-2: the prices are those of the change the page shows', () => {
  it('gives the prices for the same change (any letter case), null while none waits, and nothing otherwise', () => {
    expect(changePricesOf(body(pending()), CHANGE)).toMatchObject({ kind: 'prices' });
    expect(
      changePricesOf(body(pending({ scope_change_id: CHANGE.toUpperCase() })), CHANGE),
    ).toMatchObject({
      kind: 'prices',
    });
    expect(changePricesOf(body(null), null)).toBeNull();
    // another change than the page's, a change the page does not show, a page change the body lacks
    expect(changePricesOf(body(pending()), '99999999-8888-4888-8888-888888888888')).toBeUndefined();
    expect(changePricesOf(body(pending()), null)).toBeUndefined();
    expect(changePricesOf(body(null), CHANGE)).toBeUndefined();
    expect(changePricesOf(body(pending({ price_change: usd(1) })), CHANGE)).toBeUndefined();
  });
});

describe('FIX-HO-022 D-3, D-4: the change is checked, never computed, and said with a positive amount', () => {
  it('readPriceChange accepts exactly the amount that makes the proposed total', () => {
    const base = readPrice(price(12500));
    const proposed = readPrice(price(15000));
    if (base === undefined || proposed === undefined) throw new Error('fixture');
    expect(readPriceChange(usd(2500), base, proposed)?.amountMinor).toBe(2500n);
    expect(readPriceChange(usd(2499), base, proposed)).toBeUndefined();
    expect(readPriceChange(usd(-2500), proposed, base)?.amountMinor).toBe(-2500n);
    expect(readPriceChange({ ...usd(2500), note: 'x' }, base, proposed)).toBeUndefined();
  });

  it('describes a higher, a lower and an equal total', () => {
    const base = readPrice(price(12500));
    const proposed = readPrice(price(15000));
    if (base === undefined || proposed === undefined) throw new Error('fixture');
    const up = readPriceChange(usd(2500), base, proposed);
    const down = readPriceChange(usd(-2500), proposed, base);
    const same = readPriceChange(usd(0), base, base);
    if (up === undefined || down === undefined || same === undefined) throw new Error('fixture');
    expect(describePriceChange(up)).toEqual({ direction: 'higher', by: '$25.00' });
    expect(describePriceChange(down)).toEqual({ direction: 'lower', by: '$25.00' });
    expect(describePriceChange(same)).toEqual({ direction: 'same' });
  });
});
