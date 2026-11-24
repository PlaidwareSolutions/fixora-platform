import { describe, expect, test } from 'vitest';

import { money } from './money.js';
import {
  ROUNDING_MODES,
  type RoundingMode,
  applyRate,
  basisPoints,
  divideRounded,
  isRoundingMode,
} from './rate.js';
import { codeOf } from './support.test-support.js';

describe('rates are integer basis points from 0 to 10,000 (ADR-0018 M-10)', () => {
  test('the bounds and integers are accepted', () => {
    expect(basisPoints(0).bps).toBe(0n);
    expect(basisPoints(1250).bps).toBe(1250n);
    expect(basisPoints(10_000n).bps).toBe(10_000n);
    expect(Object.isFrozen(basisPoints(1))).toBe(true);
  });

  test('a fraction, a negative, a value above 10,000 or a non-number is MONEY_INVALID_RATE', () => {
    for (const value of [-1, 10_001, 12.5, Number.NaN, '1250', -1n, 10_001n]) {
      expect(
        codeOf(() => basisPoints(value as never)),
        String(value),
      ).toBe('MONEY_INVALID_RATE');
    }
  });
});

describe('rounding happens only by a named mode (M-11)', () => {
  test('the four modes, no default', () => {
    expect([...ROUNDING_MODES]).toEqual(['down', 'up', 'half-up', 'half-even']);
    expect(isRoundingMode('nearest')).toBe(false);
    expect(codeOf(() => divideRounded(1n, 2n, 'nearest' as never))).toBe(
      'MONEY_INVALID_ROUNDING_MODE',
    );
    expect(codeOf(() => divideRounded(1n, 2n, undefined as never))).toBe(
      'MONEY_INVALID_ROUNDING_MODE',
    );
    expect(codeOf(() => divideRounded(1n, 0n, 'down'))).toBe('MONEY_INVALID_DIVISOR');
    expect(codeOf(() => divideRounded(1n, -10n, 'down'))).toBe('MONEY_INVALID_DIVISOR');
    expect(codeOf(() => divideRounded(1 as never, 10n, 'down'))).toBe('MONEY_NOT_INTEGER');
  });

  // numerator / 10: exact, below half, exactly half (odd and even quotient), above half, both signs
  const table: readonly (readonly [bigint, Record<RoundingMode, bigint>])[] = [
    [20n, { down: 2n, up: 2n, 'half-up': 2n, 'half-even': 2n }],
    [24n, { down: 2n, up: 3n, 'half-up': 2n, 'half-even': 2n }],
    [25n, { down: 2n, up: 3n, 'half-up': 3n, 'half-even': 2n }],
    [35n, { down: 3n, up: 4n, 'half-up': 4n, 'half-even': 4n }],
    [26n, { down: 2n, up: 3n, 'half-up': 3n, 'half-even': 3n }],
    [-24n, { down: -2n, up: -3n, 'half-up': -2n, 'half-even': -2n }],
    [-25n, { down: -2n, up: -3n, 'half-up': -3n, 'half-even': -2n }],
    [-35n, { down: -3n, up: -4n, 'half-up': -4n, 'half-even': -4n }],
    [-26n, { down: -2n, up: -3n, 'half-up': -3n, 'half-even': -3n }],
    [0n, { down: 0n, up: 0n, 'half-up': 0n, 'half-even': 0n }],
    [4n, { down: 0n, up: 1n, 'half-up': 0n, 'half-even': 0n }],
    [5n, { down: 0n, up: 1n, 'half-up': 1n, 'half-even': 0n }],
    [-5n, { down: 0n, up: -1n, 'half-up': -1n, 'half-even': 0n }],
  ];

  test.each(table)('%s / 10 in every mode', (numerator, expected) => {
    for (const mode of ROUNDING_MODES) {
      expect(divideRounded(numerator, 10n, mode), mode).toBe(expected[mode]);
    }
  });

  test('applyRate multiplies in bigint, so the largest amount at the largest rate does not overflow', () => {
    const max = money(9_007_199_254_740_991n, 'USD');
    expect(applyRate(max, basisPoints(10_000), 'down')).toEqual(max);
    expect(applyRate(max, basisPoints(1), 'down').amountMinor).toBe(900_719_925_474n);
    expect(applyRate(max, basisPoints(1), 'up').amountMinor).toBe(900_719_925_475n);
    expect(applyRate(money(-1001n, 'USD'), basisPoints(5000), 'half-even').amountMinor).toBe(-500n);
  });
});
