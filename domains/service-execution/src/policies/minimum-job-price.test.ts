import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  MINIMUM_JOB_PRICE_POLICY_NAME,
  PLACEHOLDER_NOT_FOR_RELEASE,
  minimumJobPricePolicy,
} from './minimum-job-price.js';

/**
 * G-SVC-006-1 (OD-W6-05): the amount is a value of a version, never of the code, and a sample
 * version acts only where the composition accepts placeholders.
 */
const context = (placeholderAccepted: unknown) =>
  ({
    work_order_id: '00000000-0000-4000-8000-000000000001',
    placeholder_accepted: placeholderAccepted,
  }) as never;
const values = (fields: Record<string, unknown> = {}) =>
  ({ minimumAmountMinor: 4_321, currency: 'USD', placeholder: false, ...fields }) as never;

describe('service.minimum-job-price', () => {
  test('declares its name and the three parameters', () => {
    expect(minimumJobPricePolicy.name).toBe(MINIMUM_JOB_PRICE_POLICY_NAME);
    expect(minimumJobPricePolicy.parameters).toEqual({
      minimumAmountMinor: 'integer',
      currency: 'string',
      placeholder: 'boolean',
    });
  });

  test('an approved amount is in force everywhere', () => {
    for (const accepted of [true, false]) {
      expect(minimumJobPricePolicy.evaluate(context(accepted), values())).toEqual({
        outcome: 'allow',
        reasons: ['MINIMUM_SET'],
      });
    }
  });

  test('a placeholder acts only for the exact fact that placeholders are accepted, and says so', () => {
    const sample = values({ placeholder: true });
    expect(minimumJobPricePolicy.evaluate(context(true), sample)).toEqual({
      outcome: 'allow',
      reasons: ['PLACEHOLDER_MINIMUM_SET'],
    });
    for (const accepted of [false, undefined, 'true', 1]) {
      expect(minimumJobPricePolicy.evaluate(context(accepted), sample)).toEqual({
        outcome: 'deny',
        reasons: [PLACEHOLDER_NOT_FOR_RELEASE],
      });
    }
    expect(minimumJobPricePolicy.evaluate(null, sample).outcome).toBe('deny');
  });

  test.each([
    { minimumAmountMinor: 0 },
    { minimumAmountMinor: -1 },
    { minimumAmountMinor: 0.5 },
    { minimumAmountMinor: Number.MAX_SAFE_INTEGER + 1 },
    { currency: 'usd' },
    { currency: '' },
    { placeholder: 'no' },
  ])('%o is no usable minimum', (fields) => {
    expect(minimumJobPricePolicy.evaluate(context(true), values(fields))).toEqual({
      outcome: 'deny',
      reasons: ['VALUES_INVALID'],
    });
  });

  test('no amount is written in the policy or in the check that uses it', () => {
    for (const file of ['./minimum-job-price.ts', '../application/commands/minimum-price.ts']) {
      const code = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      const numbers = [...code.matchAll(/(?<![-\w{])\d[\d_]*\b/g)].map((m) => m[0]);
      expect([...new Set(numbers)], file).toEqual(['0']);
    }
  });
});
