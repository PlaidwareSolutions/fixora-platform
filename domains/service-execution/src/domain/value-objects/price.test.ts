import { MAX_AMOUNT_MINOR, money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import {
  isScopePrice,
  priceChange,
  scopePrice,
  scopePriceFromWire,
  scopePriceToWire,
} from './price.js';
import { PRICE_LINE_KINDS } from './vocabulary.js';

/**
 * FIX-SVC-006 D-2, D-3 (OD-W6-04 option A; ADR-0018): the input rules of a scope version price.
 * Every refusal names the request paths at fault; nothing is rounded, defaulted or bounded beyond
 * the representation (M-6).
 */
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const wire = (lines: readonly unknown[], total: unknown) => ({ lines, total });
const fieldsOf = (value: unknown): readonly string[] => {
  const outcome = scopePriceFromWire(value);
  return outcome.ok ? [] : outcome.fields;
};

describe('a scope version price from the wire', () => {
  test('lines of the two kinds and their exact total are accepted, in the vocabulary order', () => {
    const outcome = scopePriceFromWire(
      wire(
        [
          { kind: 'MATERIALS', amount: usd(4550) },
          { kind: 'LABOR', amount: usd(8000) },
        ],
        usd(12550),
      ),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(isScopePrice(outcome.price)).toBe(true);
    expect(Object.isFrozen(outcome.price)).toBe(true);
    expect(scopePriceToWire(outcome.price)).toEqual({
      total: usd(12550),
      lines: [
        { kind: 'LABOR', amount: usd(8000) },
        { kind: 'MATERIALS', amount: usd(4550) },
      ],
    });
  });

  test('one line is a price; the kinds are exactly the two of business plan section 8.10', () => {
    expect(PRICE_LINE_KINDS).toEqual(['LABOR', 'MATERIALS']);
    expect(scopePriceFromWire(wire([{ kind: 'LABOR', amount: usd(1) }], usd(1))).ok).toBe(true);
  });

  test('the largest representable amount is exact (ADR-0018 M-6, M-8)', () => {
    const max = Number(MAX_AMOUNT_MINOR);
    const outcome = scopePriceFromWire(wire([{ kind: 'LABOR', amount: usd(max) }], usd(max)));
    expect(outcome.ok && outcome.price.total.amountMinor).toBe(MAX_AMOUNT_MINOR);
  });

  test('a total that is not the exact sum is refused, never corrected', () => {
    const lines = [
      { kind: 'LABOR', amount: usd(8000) },
      { kind: 'MATERIALS', amount: usd(4550) },
    ];
    expect(fieldsOf(wire(lines, usd(12551)))).toEqual(['price.total']);
    expect(fieldsOf(wire(lines, usd(12549)))).toEqual(['price.total']);
  });

  test('a sum beyond the representation is refused on the total', () => {
    const max = Number(MAX_AMOUNT_MINOR);
    expect(
      fieldsOf(
        wire(
          [
            { kind: 'LABOR', amount: usd(max) },
            { kind: 'MATERIALS', amount: usd(1) },
          ],
          usd(max),
        ),
      ),
    ).toEqual(['price.total']);
  });

  test('zero, negative, fractional and unsafe amounts are refused on their line', () => {
    for (const amount of [usd(0), usd(-1), usd(10.5), usd(Number.MAX_SAFE_INTEGER + 2)]) {
      expect(fieldsOf(wire([{ kind: 'LABOR', amount }], usd(1)))).toContain(
        'price.lines[0].amount',
      );
    }
  });

  test('a decimal string, a float or a bare number is not an amount (M-7)', () => {
    for (const amount of ['125.50', 125.5, 12550, { amount_minor: '12550', currency: 'USD' }]) {
      expect(fieldsOf(wire([{ kind: 'LABOR', amount }], usd(12550)))).toContain(
        'price.lines[0].amount',
      );
    }
  });

  test('an unsupported, lowercase or mixed currency is refused', () => {
    expect(
      fieldsOf(wire([{ kind: 'LABOR', amount: { amount_minor: 1, currency: 'EUR' } }], usd(1))),
    ).toContain('price.lines[0].amount');
    expect(
      fieldsOf(wire([{ kind: 'LABOR', amount: { amount_minor: 1, currency: 'usd' } }], usd(1))),
    ).toContain('price.lines[0].amount');
    expect(
      fieldsOf(wire([{ kind: 'LABOR', amount: usd(1) }], { amount_minor: 1, currency: 'EUR' })),
    ).toEqual(['price.total']);
  });

  test('an unknown kind, a repeated kind, a fee or a tax line is refused', () => {
    for (const kind of ['FEE', 'TAX', 'SERVICE_FEE', 'DISCOUNT', 'labor', undefined]) {
      expect(fieldsOf(wire([{ kind, amount: usd(1) }], usd(1)))).toContain('price.lines[0].kind');
    }
    expect(
      fieldsOf(
        wire(
          [
            { kind: 'LABOR', amount: usd(1) },
            { kind: 'LABOR', amount: usd(1) },
          ],
          usd(2),
        ),
      ),
    ).toEqual(['price.lines[1].kind']);
  });

  test('no line, too many lines, extra keys or another shape is refused', () => {
    expect(fieldsOf(wire([], usd(0)))).toEqual(['price.lines']);
    expect(
      fieldsOf(
        wire(
          [
            { kind: 'LABOR', amount: usd(1) },
            { kind: 'MATERIALS', amount: usd(1) },
            { kind: 'LABOR', amount: usd(1) },
          ],
          usd(3),
        ),
      ),
    ).toEqual(['price.lines']);
    expect(fieldsOf({ lines: [{ kind: 'LABOR', amount: usd(1) }] })).toEqual(['price']);
    expect(
      fieldsOf({ lines: [{ kind: 'LABOR', amount: usd(1) }], total: usd(1), estimate: usd(1) }),
    ).toEqual(['price']);
    expect(fieldsOf(wire([{ kind: 'LABOR', amount: usd(1), note: 'x' }], usd(1)))).toContain(
      'price.lines[0]',
    );
    expect(fieldsOf('125.50')).toEqual(['price']);
    expect(fieldsOf(wire('LABOR' as never, usd(1)))).toEqual(['price.lines']);
  });

  test('only a built price is a ScopePrice (a look-alike object is not)', () => {
    expect(isScopePrice({ total: money(1n, 'USD'), lines: [] })).toBe(false);
    const built = scopePrice([{ kind: 'LABOR', amount: money(5n, 'USD') }], money(5n, 'USD'));
    expect(built.ok && isScopePrice(built.price)).toBe(true);
    expect(scopePrice([{ kind: 'LABOR', amount: usd(5) }], money(5n, 'USD')).ok).toBe(false);
  });
});

describe('the change the homeowner approves (D-7)', () => {
  const priced = (minor: bigint) => {
    const outcome = scopePrice(
      [{ kind: 'LABOR', amount: money(minor, 'USD') }],
      money(minor, 'USD'),
    );
    if (!outcome.ok) throw new Error('fixture');
    return outcome.price;
  };

  test('the proposed total minus the base total, signed and exact', () => {
    expect(priceChange(priced(10000n), priced(12550n))?.amountMinor).toBe(2550n);
    expect(priceChange(priced(12550n), priced(10000n))?.amountMinor).toBe(-2550n);
    expect(priceChange(priced(1n), priced(1n))?.amountMinor).toBe(0n);
  });

  test('null unless both versions are priced', () => {
    expect(priceChange(null, priced(1n))).toBeNull();
    expect(priceChange(priced(1n), null)).toBeNull();
    expect(priceChange(null, null)).toBeNull();
  });
});
