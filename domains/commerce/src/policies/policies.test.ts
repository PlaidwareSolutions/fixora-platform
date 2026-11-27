import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { stripComments } from '../domain/state-machines/strip-comments.test-support.js';
import { COMMERCE_DECIDED_VALUE_POLICIES } from '../contracts/application.js';
import { PLATFORM_FEE_POLICY_NAME, platformFeePolicy } from './platform-fee.js';
import { REFUND_POLICY_NAME, refundPolicy } from './refund.js';

/**
 * FIX-COM-002 D-11, D-12 (OD-W6-05, OD-W6-06; Commerce section 14): the policies are structure only.
 * Every value is a version parameter; no rate, window or amount is a constant of the code.
 */
describe('the Commerce policies hold no founder value', () => {
  test('names, owners and parameters', () => {
    expect(platformFeePolicy.name).toBe(PLATFORM_FEE_POLICY_NAME);
    expect(platformFeePolicy.parameters).toEqual({ feeRateBasisPoints: 'integer' });
    expect(refundPolicy.name).toBe(REFUND_POLICY_NAME);
    expect(refundPolicy.parameters).toEqual({ staffRefundsAllowed: 'boolean' });
    expect(COMMERCE_DECIDED_VALUE_POLICIES).toEqual([PLATFORM_FEE_POLICY_NAME]);
  });

  test('the fee policy allows any rate a version names within 0 to 10,000 basis points, and nothing else', () => {
    const context = { payment_id: '00000000-0000-4000-8000-000000000001' };
    for (const rate of [0, 1, 1_250, 10_000]) {
      expect(platformFeePolicy.evaluate(context, { feeRateBasisPoints: rate }).outcome).toBe(
        'allow',
      );
    }
    for (const rate of [-1, 10_001, 1.5]) {
      expect(platformFeePolicy.evaluate(context, { feeRateBasisPoints: rate })).toEqual({
        outcome: 'deny',
        reasons: ['VALUES_INVALID'],
      });
    }
  });

  test('the refund policy allows only when a version says staff refunds are allowed', () => {
    const context = { payment_id: '00000000-0000-4000-8000-000000000001' };
    expect(refundPolicy.evaluate(context, { staffRefundsAllowed: true }).outcome).toBe('allow');
    expect(refundPolicy.evaluate(context, { staffRefundsAllowed: false }).outcome).toBe('deny');
  });

  test.each(['platform-fee', 'refund'])(
    '%s names no number but the basis-point bounds of ADR-0018 M-10',
    (file) => {
      const text = stripComments(
        readFileSync(fileURLToPath(new URL(`./${file}.ts`, import.meta.url)), 'utf8'),
      );
      // a decision label such as OD-W6-05 is text, not a value
      const numbers = [...text.matchAll(/(?<![-\w])\d[\d_]*\b/g)].map((m) => m[0]);
      expect(new Set(numbers)).toEqual(new Set(file === 'refund' ? [] : ['0', '10_000']));
    },
  );
});
