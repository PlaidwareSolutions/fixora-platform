import { describe, expect, it } from 'vitest';

import {
  EMPTY_PRICE_DRAFT,
  PRICE_NOT_FOR_RELEASE,
  amountProblemWords,
  exactAmount,
  formatAmount,
  priceCurrency,
  readPrice,
  readPriceEntry,
} from './price-entry';

/**
 * FIX-TECH-021 D-5, D-6, D-9 (ADR-0018 M-2, M-6, M-16, M-17). Every amount below is TEST DATA.
 */
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const entry = (labor: string, materials = '') => readPriceEntry({ labor, materials });

describe('readPriceEntry: typed amounts through parseDecimal only (D-6, M-17)', () => {
  it('the one currency of the table is the price currency (D-5, M-2)', () => {
    expect(priceCurrency()).toBe('USD');
  });

  it('understands 125, 125.5 and 125.50 exactly, as the minor units the server receives', () => {
    for (const text of ['125.50', '125.5', ' 125.50 ']) {
      expect(entry(text)).toMatchObject({
        kind: 'ready',
        price: { lines: [{ kind: 'LABOR', amount: usd(12550) }], total: usd(12550) },
      });
    }
    expect(entry('125')).toMatchObject({ kind: 'ready', price: { total: usd(12500) } });
  });

  it('sends both lines in the fixed order and the exact total (AC-4)', () => {
    expect(readPriceEntry({ labor: '100', materials: '25.50' })).toEqual({
      kind: 'ready',
      price: {
        lines: [
          { kind: 'LABOR', amount: usd(10000) },
          { kind: 'MATERIALS', amount: usd(2550) },
        ],
        total: usd(12550),
      },
      view: {
        lines: [
          { kind: 'LABOR', amount: { amountMinor: 10000n, currency: 'USD' } },
          { kind: 'MATERIALS', amount: { amountMinor: 2550n, currency: 'USD' } },
        ],
        total: { amountMinor: 12550n, currency: 'USD' },
      },
    });
    // materials only is one line
    expect(readPriceEntry({ labor: '', materials: '0.01' })).toMatchObject({
      kind: 'ready',
      price: { lines: [{ kind: 'MATERIALS', amount: usd(1) }], total: usd(1) },
    });
  });

  it('AC-3: more decimals than the currency has is refused, never rounded', () => {
    expect(entry('10.505')).toEqual({ kind: 'invalid', labor: 'too_precise' });
    expect(readPriceEntry({ labor: '1', materials: '0.001' })).toEqual({
      kind: 'invalid',
      materials: 'too_precise',
    });
  });

  it('refuses every text that is not a plain amount, zero, and an amount beyond M-6', () => {
    for (const text of ['-1', '1e3', '1,250.00', '.', '$10', '12.', '١٢', '10 50', 'abc']) {
      expect(entry(text), text).toEqual({ kind: 'invalid', labor: 'format' });
    }
    expect(entry('0')).toEqual({ kind: 'invalid', labor: 'zero' });
    expect(entry('0.00')).toEqual({ kind: 'invalid', labor: 'zero' });
    expect(entry('90071992547409.92')).toEqual({ kind: 'invalid', labor: 'too_large' });
    expect(entry('99999999999999999999')).toEqual({ kind: 'invalid', labor: 'too_large' });
  });

  it('the largest representable amount is exact; a total beyond it is refused, never rounded', () => {
    expect(entry('90071992547409.91')).toMatchObject({
      kind: 'ready',
      price: { total: usd(9007199254740991) },
    });
    expect(readPriceEntry({ labor: '90071992547409.91', materials: '0.01' })).toEqual({
      kind: 'invalid',
      total: 'too_large',
    });
  });

  it('nothing typed is not a price: at least one line is needed', () => {
    expect(readPriceEntry(EMPTY_PRICE_DRAFT)).toEqual({ kind: 'empty' });
    expect(readPriceEntry({ labor: '  ', materials: '' })).toEqual({ kind: 'empty' });
  });
});

describe('readPrice: a price from Fixora or from this device, read whole (D-8, D-9)', () => {
  const good = {
    total: usd(12550),
    lines: [
      { kind: 'MATERIALS', amount: usd(2550) },
      { kind: 'LABOR', amount: usd(10000) },
    ],
  };

  it('reads an exact price, the lines in the fixed order', () => {
    expect(readPrice(good)?.lines.map((l) => l.kind)).toEqual(['LABOR', 'MATERIALS']);
    expect(readPrice(good)?.total).toEqual({ amountMinor: 12550n, currency: 'USD' });
  });

  it('anything but an exact, whole price is undefined', () => {
    for (const bad of [
      null,
      'x',
      { total: usd(12550) },
      { ...good, extra: 1 },
      { ...good, total: usd(12549) },
      { total: usd(100), lines: [] },
      { total: usd(100), lines: [{ kind: 'FEE', amount: usd(100) }] },
      { total: usd(100), lines: [{ kind: 'LABOR', amount: usd(100), label: 'x' }] },
      { total: usd(0), lines: [{ kind: 'LABOR', amount: usd(0) }] },
      { total: usd(-1), lines: [{ kind: 'LABOR', amount: usd(-1) }] },
      { total: usd(1), lines: [{ kind: 'LABOR', amount: { amount_minor: 1, currency: 'EUR' } }] },
      { total: usd(1), lines: [{ kind: 'LABOR', amount: { amount_minor: 1.5, currency: 'USD' } }] },
      {
        total: usd(200),
        lines: [
          { kind: 'LABOR', amount: usd(100) },
          { kind: 'LABOR', amount: usd(100) },
        ],
      },
    ]) {
      expect(readPrice(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
});

describe('display (M-16) and wording (OD-W6-12)', () => {
  it('formats with the locale tools at the exponent, exactly, with the exact text beside it', () => {
    const view = readPrice({ total: usd(12550), lines: [{ kind: 'LABOR', amount: usd(12550) }] });
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(formatAmount(view.total)).toBe('$125.50');
    expect(exactAmount(view.total)).toBe('125.50 USD');
    const largest = readPrice({
      total: usd(9007199254740991),
      lines: [{ kind: 'LABOR', amount: usd(9007199254740991) }],
    });
    expect(largest === undefined ? '' : formatAmount(largest.total)).toBe('$90,071,992,547,409.91');
  });

  it('every problem has words, and the price wording is marked not for release', () => {
    for (const problem of ['format', 'too_precise', 'too_large', 'zero'] as const) {
      expect(amountProblemWords(problem).length, problem).toBeGreaterThan(10);
    }
    expect(amountProblemWords('too_precise')).toContain('not rounded');
    expect(amountProblemWords('too_precise')).toContain('at most 2 decimal places');
    expect(PRICE_NOT_FOR_RELEASE).toContain('not for release');
    expect(PRICE_NOT_FOR_RELEASE).toContain('OD-W6-12');
  });
});
