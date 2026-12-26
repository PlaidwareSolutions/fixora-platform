import { money } from '@fixora/money';
import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED, noActiveVersionError } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import type { ServicePolicyPort } from '../ports/policy.js';
import { requireMinimumPrice } from './minimum-price.js';
import type { ServiceRuntime } from './runtime.js';

/**
 * G-SVC-006-1: whatever the policy source answers, a price passes only a usable minimum or none at all. The
 * amounts are test data.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const decision = {
  decisionId: ID,
  policyName: 'service.minimum-job-price',
  policyVersion: 'v3',
  outcome: 'allow' as const,
  reasonCodes: ['MINIMUM_SET'],
};
const good = { minimumAmountMinor: 4_321, currency: 'USD', placeholder: false };
const port = (fields: Partial<ServicePolicyPort> = {}): ServicePolicyPort => ({
  evaluate: () => Promise.resolve(decision),
  valuesOf: () => Promise.resolve(good),
  ...fields,
});
const judge = (
  policy: ServicePolicyPort | undefined,
  total = money(4_321n, 'USD'),
  acceptPlaceholderValues = false,
) =>
  requireMinimumPrice(
    { policy, acceptPlaceholderValues, newId: () => ID } as unknown as ServiceRuntime,
    { workOrderId: ID, actorUserId: ID },
    total,
  );
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'ACCEPTED',
    (error: unknown) => (error as AppError).code,
  );

describe('requireMinimumPrice', () => {
  test('answers the version and decision that judged an accepted price', async () => {
    await expect(judge(port())).resolves.toEqual({
      policy_name: 'service.minimum-job-price',
      policy_version: 3,
      policy_decision_id: ID,
    });
  });

  test('a source that cannot answer is the retryable port error, never a pass', async () => {
    const down = () => Promise.reject(new Error('down'));
    expect(await refusal(judge(port({ evaluate: down })))).toBe('SERVICE_PORT_UNAVAILABLE');
    expect(await refusal(judge(port({ valuesOf: down })))).toBe('SERVICE_PORT_UNAVAILABLE');
    const label = { ...decision, policyVersion: 'latest' };
    expect(await refusal(judge(port({ evaluate: () => Promise.resolve(label) })))).toBe(
      'SERVICE_PORT_UNAVAILABLE',
    );
    const other = { ...decision, policyName: 'service.completion-evidence' };
    expect(await refusal(judge(port({ evaluate: () => Promise.resolve(other) })))).toBe(
      'SERVICE_PORT_UNAVAILABLE',
    );
  });

  test.each([true, false])(
    'no active version means that no minimum applies, whether or not placeholders are accepted (%s)',
    async (accepts) => {
      const none = port({ evaluate: () => Promise.reject(noActiveVersionError()) });
      await expect(judge(none, money(1n, 'USD'), accepts)).resolves.toEqual({
        policy_name: 'service.minimum-job-price',
        policy_version: null,
        policy_decision_id: null,
      });
    },
  );

  test('no port, a version that waits for a decision, and any outcome but allow are "not usable"', async () => {
    expect(await refusal(judge(undefined))).toBe('SERVICE_MINIMUM_PRICE_NOT_USABLE');
    const waits = () => Promise.reject(new AppError(POLICY_UNRESOLVED));
    expect(await refusal(judge(port({ evaluate: waits })))).toBe(
      'SERVICE_MINIMUM_PRICE_NOT_USABLE',
    );
    for (const outcome of ['deny', 'review'] as const) {
      expect(
        await refusal(judge(port({ evaluate: () => Promise.resolve({ ...decision, outcome }) }))),
        outcome,
      ).toBe('SERVICE_MINIMUM_PRICE_NOT_USABLE');
    }
  });

  test.each([
    ['a placeholder', { ...good, placeholder: true }],
    ['no placeholder statement', { minimumAmountMinor: 4_321, currency: 'USD' }],
    ['zero', { ...good, minimumAmountMinor: 0 }],
    ['text for the amount', { ...good, minimumAmountMinor: '4321' }],
    ['an unknown currency', { ...good, currency: 'XXX' }],
  ])(
    'an allow whose values hold %s is "not usable" where placeholders are not accepted',
    async (_name, values) => {
      expect(await refusal(judge(port({ valuesOf: () => Promise.resolve(values as never) })))).toBe(
        'SERVICE_MINIMUM_PRICE_NOT_USABLE',
      );
    },
  );

  test('compares whole minor units: one below is refused, exactly the minimum passes', async () => {
    expect(await refusal(judge(port(), money(4_320n, 'USD')))).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    expect(await refusal(judge(port(), money(4_321n, 'USD')))).toBe('ACCEPTED');
  });
});
