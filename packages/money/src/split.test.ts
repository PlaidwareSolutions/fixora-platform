import { describe, expect, test } from 'vitest';

import { MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, money } from './money.js';
import { basisPoints } from './rate.js';
import { allocate, splitFee } from './split.js';
import { codeOf, randomBigInt, seededRandom } from './support.test-support.js';

/**
 * ADR-0018 M-12 and its Verification: the fee split sums exactly and the fee never exceeds the
 * rate for every price from 0 to 100,000 minor units at the six named rates and at the extremes of
 * M-6; `allocate` sums exactly, is deterministic and gives each part at most one unit more than its
 * rounded-down share.
 */
const RATES = [0n, 1n, 1250n, 3333n, 9999n, 10_000n] as const;

/** The exhaustive and randomised sweeps are CPU-bound: generous on a loaded machine, still bounded. */
const EXHAUSTIVE_TIMEOUT_MS = 120_000;

describe('the two-part fee split (M-12): fee rounded down, the payee receives the rest', () => {
  test(
    'every price from 0 to 100,000 at every named rate: the parts sum exactly and the fee never exceeds the rate',
    () => {
      let checked = 0;
      for (const bps of RATES) {
        const rate = basisPoints(bps);
        for (let minor = 0n; minor <= 100_000n; minor += 1n) {
          const { platformFee, payeeAmount } = splitFee(money(minor, 'USD'), rate);
          const fee = platformFee.amountMinor;
          // the parts sum to the price, to the minor unit
          if (fee + payeeAmount.amountMinor !== minor)
            throw new Error(`sum ${String(minor)}@${String(bps)}`);
          // never above the stated percentage, and below it by less than one minor unit
          if (fee * 10_000n > minor * bps || (fee + 1n) * 10_000n <= minor * bps) {
            throw new Error(`fee ${String(minor)}@${String(bps)}`);
          }
          if (payeeAmount.amountMinor < 0n)
            throw new Error(`payee ${String(minor)}@${String(bps)}`);
          checked += 1;
        }
      }
      expect(checked).toBe(6 * 100_001);
    },
    EXHAUSTIVE_TIMEOUT_MS,
  );

  test(
    'the extremes of M-6, and random prices across the whole range',
    () => {
      const next = seededRandom(20261124);
      const prices = [MAX_AMOUNT_MINOR, MAX_AMOUNT_MINOR - 1n, 1n, 0n];
      for (let i = 0; i < 2000; i += 1) prices.push(randomBigInt(next, MAX_AMOUNT_MINOR));
      for (const bps of RATES) {
        for (const minor of prices) {
          const { platformFee, payeeAmount } = splitFee(money(minor, 'USD'), basisPoints(bps));
          expect(platformFee.amountMinor + payeeAmount.amountMinor).toBe(minor);
          expect(platformFee.amountMinor * 10_000n <= minor * bps).toBe(true);
          expect((platformFee.amountMinor + 1n) * 10_000n > minor * bps).toBe(true);
        }
      }
    },
    EXHAUSTIVE_TIMEOUT_MS,
  );

  test('worked examples: 12.5 percent of $125.50 is $15.68 (15.6875 rounded down), the payee keeps $109.82', () => {
    const { platformFee, payeeAmount } = splitFee(money(12_550n, 'USD'), basisPoints(1250));
    expect(platformFee).toEqual(money(1568n, 'USD'));
    expect(payeeAmount).toEqual(money(10_982n, 'USD'));
    expect(splitFee(money(1n, 'USD'), basisPoints(9999)).platformFee.amountMinor).toBe(0n);
    expect(splitFee(money(1n, 'USD'), basisPoints(10_000)).payeeAmount.amountMinor).toBe(0n);
  });

  test('a negative price is refused: an approved price is a magnitude', () => {
    expect(codeOf(() => splitFee(money(-1n, 'USD'), basisPoints(1)))).toBe('MONEY_OUT_OF_RANGE');
  });
});

describe('largest-remainder allocation (M-12)', () => {
  test('worked examples, ties broken by listing order', () => {
    const parts = (total: bigint, weights: readonly number[]) =>
      allocate(money(total, 'USD'), weights).map((part) => part.amountMinor);
    expect(parts(100n, [1, 1, 1])).toEqual([34n, 33n, 33n]);
    expect(parts(101n, [1, 1, 1])).toEqual([34n, 34n, 33n]);
    // 1.5 and 3.5: the remainders tie, so the unit left over goes to the part listed first
    expect(parts(5n, [3, 7])).toEqual([2n, 3n]);
    expect(parts(5n, [7, 3])).toEqual([4n, 1n]);
    expect(parts(10n, [0, 1])).toEqual([0n, 10n]);
    expect(parts(-100n, [1, 1, 1])).toEqual([-34n, -33n, -33n]);
    expect(parts(0n, [1, 2])).toEqual([0n, 0n]);
  });

  test('random totals and weights: the parts sum exactly, each is within one unit of its exact share, the result is deterministic', () => {
    const next = seededRandom(7);
    for (let round = 0; round < 3000; round += 1) {
      const total = randomBigInt(next, round % 3 === 0 ? MAX_AMOUNT_MINOR : 1_000_000n);
      const signed = round % 5 === 0 ? -total : total;
      const count = 1 + Math.floor(next() * 7);
      const weights = Array.from({ length: count }, () => BigInt(Math.floor(next() * 1000)));
      if (!weights.some((w) => w !== 0n)) weights[0] = 1n;
      const weightSum = weights.reduce((a, b) => a + b, 0n);
      const result = allocate(money(signed, 'USD'), weights);
      expect(result.reduce((a, part) => a + part.amountMinor, 0n)).toBe(signed);
      result.forEach((part, index) => {
        const exactTimesSum = total * (weights[index] ?? 0n);
        const floor = exactTimesSum / weightSum;
        const magnitude = part.amountMinor < 0n ? -part.amountMinor : part.amountMinor;
        expect(magnitude === floor || magnitude === floor + 1n).toBe(true);
        if ((weights[index] ?? 0n) === 0n) expect(magnitude).toBe(0n);
      });
      expect(allocate(money(signed, 'USD'), weights)).toEqual(result);
    }
  });

  test('the extremes of M-6 allocate without overflow', () => {
    const parts = allocate(money(MIN_AMOUNT_MINOR, 'USD'), [1n, 1n]);
    expect(parts.map((p) => p.amountMinor)).toEqual([
      -4_503_599_627_370_496n,
      -4_503_599_627_370_495n,
    ]);
  });

  test('no weights, a negative or fractional weight, or a zero sum is MONEY_INVALID_WEIGHTS', () => {
    const total = money(10n, 'USD');
    for (const weights of [[], [-1, 2], [0.5, 1], [0, 0], ['1'], [Number.NaN]]) {
      expect(
        codeOf(() => allocate(total, weights as never)),
        JSON.stringify(weights),
      ).toBe('MONEY_INVALID_WEIGHTS');
    }
  });
});
