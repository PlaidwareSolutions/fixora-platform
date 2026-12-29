import { describe, expect, test } from 'vitest';

import { wrongMinimumJobPriceValues } from './minimum-job-price-values.js';
import { minimumJobPricePolicy } from '../../policies/minimum-job-price.js';

const good = { minimumAmountMinor: 9_500, currency: 'USD', placeholder: true };
const waits = { kind: 'unresolved', decision: 'OD-W6-05' };

describe('wrongMinimumJobPriceValues (FIX-MGMT-008)', () => {
  test('names each value the policy itself would call invalid, and nothing else', () => {
    const cases: [Record<string, unknown>, string[]][] = [
      [good, []],
      [{ ...good, minimumAmountMinor: 1 }, []],
      [{ ...good, minimumAmountMinor: 0 }, ['minimumAmountMinor']],
      [{ ...good, minimumAmountMinor: -9_500 }, ['minimumAmountMinor']],
      [{ ...good, minimumAmountMinor: Number.MAX_SAFE_INTEGER + 1 }, ['minimumAmountMinor']],
      [{ ...good, currency: 'usd' }, ['currency']],
      [{ ...good, minimumAmountMinor: 0, currency: '' }, ['minimumAmountMinor', 'currency']],
    ];
    for (const [values, wrong] of cases) {
      expect(wrongMinimumJobPriceValues(values)).toEqual(wrong);
      const { reasons } = minimumJobPricePolicy.evaluate(
        { placeholder_accepted: true },
        values as typeof good,
      );
      expect(reasons.includes('VALUES_INVALID')).toBe(wrong.length > 0);
    }
  });

  test('a currency Fixora has no prices in is wrong, though it is a code', () => {
    for (const currency of ['EUR', 'GBP']) {
      expect(wrongMinimumJobPriceValues({ ...good, currency })).toEqual(['currency']);
    }
  });

  test('a value that waits for a decision is not a wrong one', () => {
    expect(wrongMinimumJobPriceValues({ ...good, minimumAmountMinor: waits })).toEqual([]);
  });
});
