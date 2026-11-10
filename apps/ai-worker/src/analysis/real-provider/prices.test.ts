import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { PRICES, costMicroUsd, priceOf } from './prices.js';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', '..');

describe('the committed price list (plan P2-3, OD-W2-12)', () => {
  test('every row names its source, and an unpriced model cannot be composed', () => {
    for (const [model, price] of Object.entries(PRICES)) {
      expect(price.model).toBe(model);
      expect(price.source.length).toBeGreaterThan(40);
      expect(price.source).toMatch(/ai-vendor-evidence-2026-11\.md|pricing/);
    }
    expect(() => priceOf('some-model-nobody-priced')).toThrow(/no sourced price/);
    expect(() => priceOf('__proto__')).toThrow(/no sourced price/);
  });

  test('the row equals the bake-off price file it was copied from', () => {
    const bakeoff = JSON.parse(
      readFileSync(join(root, 'scripts', 'ai-bakeoff', 'prices.json'), 'utf8'),
    ) as Record<
      string,
      { model: string; inputPerM: number; outputPerM: number; multiplier: number }
    >;
    const row = priceOf('claude-sonnet-5-5');
    const reference = bakeoff.anthropic;
    expect(reference?.model).toBe(row.model);
    expect(row.inputPerMillionTokens).toBe(reference?.inputPerM);
    expect(row.outputPerMillionTokens).toBe(reference?.outputPerM);
    expect(row.multiplierPercent / 100).toBe(reference?.multiplier);
  });

  test('cost is whole micro-dollars, rounded up, and reproduces the bake-off trial total', () => {
    const price = priceOf('claude-sonnet-5-5');
    // run-2026-11-09 RESULTS.md: anthropic, 13748 input and 5184 output tokens in all, "$0.0873"
    // (13748 x 2 + 5184 x 10) x 1.1 = 87,269.6 micro-USD, rounded up
    expect(costMicroUsd(price, { inputUnits: 13748, outputUnits: 5184 })).toBe(87270);
    expect(costMicroUsd(price, { inputUnits: 0, outputUnits: 0 })).toBe(0);
    // one input token is 2.2 micro-dollars: never understated
    expect(costMicroUsd(price, { inputUnits: 1, outputUnits: 0 })).toBe(3);
    // exact figures stay exact: 1,000,000 input tokens is $2.20
    expect(costMicroUsd(price, { inputUnits: 1_000_000, outputUnits: 0 })).toBe(2_200_000);
    expect(costMicroUsd(price, { inputUnits: 0, outputUnits: 1_000_000 })).toBe(11_000_000);
  });

  test('a malformed usage is refused, not priced', () => {
    const price = priceOf('claude-sonnet-5-5');
    for (const units of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => costMicroUsd(price, { inputUnits: units, outputUnits: 0 })).toThrow(TypeError);
      expect(() => costMicroUsd(price, { inputUnits: 0, outputUnits: units })).toThrow(TypeError);
    }
  });
});
