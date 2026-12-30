import type { AiCostResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { costWords, usd } from './cost';

const MONTH: AiCostResponse = {
  month: '2026-12',
  period_start: '2026-12-01T00:00:00.000Z',
  period_end: '2027-01-01T00:00:00.000Z',
  currency: 'USD',
  calls: 320,
  unpriced_calls: 0,
  input_units: 812_345,
  output_units: 94_321,
  unanswered_calls: 3,
  label_reading_cost_micro_usd: 345_678,
  cost_micro_usd: 12_345_678,
  monthly_ceiling_micro_usd: 50_000_000,
};
const texts = (answer: AiCostResponse) =>
  Object.fromEntries((costWords(answer)?.rows ?? []).map((row) => [row.key, row.text]));

describe('the AI cost in words (FIX-MGMT-007 Part 2, D-20 to D-22)', () => {
  it('writes whole micro-dollars as dollars exactly, never rounded (B11)', () => {
    expect(usd(0)).toBe('$0.00');
    expect(usd(50_000_000)).toBe('$50.00');
    expect(usd(12_345_678)).toBe('$12.345678');
    expect(usd(49_999_999)).toBe('$49.999999');
    expect(usd(1)).toBe('$0.000001');
    expect(usd(1_500_000)).toBe('$1.50');
    expect(usd(1_230_000)).toBe('$1.23');
    expect(usd(1_234_000)).toBe('$1.234');
    for (const bad of [-1, 1.5, Number.NaN, '5', null, undefined, 2 ** 53]) {
      expect(usd(bad)).toBeUndefined();
    }
  });

  it('shows the sums as sent beside the ceiling, with the month in UTC, and no verdict while under', () => {
    const words = costWords(MONTH);
    expect(words?.period).toBe(
      'Dec 2026: from Dec 1, 2026 up to, not including, Jan 1, 2027 (UTC)',
    );
    expect(texts(MONTH)).toEqual({
      cost: '$12.345678',
      label: '$0.345678',
      ceiling: '$50.00',
      calls: '320',
      unpriced: '0',
      unanswered: '3',
      input: '812345',
      output: '94321',
    });
    expect(words?.floor).toBeUndefined();
    expect(words?.reached).toBeUndefined();
    // nothing says the cost is under, within or below the ceiling
    expect(JSON.stringify(words)).not.toMatch(/under|within|below|remaining|left|%/i);
  });

  it('an answer with no price makes the cost a floor, and it is said so (B12)', () => {
    const one = { ...MONTH, unpriced_calls: 1 };
    expect(texts(one).cost).toBe('At least $12.345678');
    expect(costWords(one)?.floor).toBe(
      '1 recorded answer has no price, so its cost is unknown and is not in the figure: the recorded cost is a floor.',
    );
    expect(costWords({ ...MONTH, unpriced_calls: 7 })?.floor).toContain(
      '7 recorded answers have no price, so their cost is unknown',
    );
  });

  it('says the ceiling is reached at or over it, and only then (B13)', () => {
    expect(costWords({ ...MONTH, cost_micro_usd: 49_999_999 })?.reached).toBeUndefined();
    // a ceiling of zero is no ceiling to reach
    expect(
      costWords({
        ...MONTH,
        cost_micro_usd: 0,
        label_reading_cost_micro_usd: 0,
        monthly_ceiling_micro_usd: 0,
      })?.reached,
    ).toBeUndefined();
    for (const cost of [50_000_000, 50_000_001, 73_000_000]) {
      expect(costWords({ ...MONTH, cost_micro_usd: cost })?.reached).toBe(
        'The recorded cost has reached the monthly ceiling.',
      );
    }
  });

  it('an answer that is not well formed is not shown (fail closed)', () => {
    const bad: Record<string, unknown>[] = [
      { cost_micro_usd: -1 },
      { cost_micro_usd: 1.5 },
      { cost_micro_usd: '12' },
      { monthly_ceiling_micro_usd: null },
      { currency: 'EUR' },
      { month: 'December' },
      { period_start: 'soon' },
      { period_end: undefined },
      // not UTC, not the month named, or an end that is not after the start
      { period_start: '2026-12-01T00:00:00.000+02:00' },
      { period_start: '2026-11-01T00:00:00.000Z' },
      { period_end: '2020-01-01T00:00:00.000Z' },
      { calls: -3 },
      { unpriced_calls: 321 },
      { unanswered_calls: -1 },
      { label_reading_cost_micro_usd: undefined },
      // a part is never more than the whole
      { label_reading_cost_micro_usd: 12_345_679 },
      { input_units: 0.5 },
      { output_units: null },
    ];
    for (const change of bad) {
      expect(costWords({ ...MONTH, ...change }), JSON.stringify(change)).toBe(undefined);
    }
  });
});
