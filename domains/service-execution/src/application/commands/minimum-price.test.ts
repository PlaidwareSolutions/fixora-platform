import { money } from '@fixora/money';
import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED, noActiveVersionError } from '@fixora/platform-policy';
import type { Transaction } from '@fixora/platform-database';
import { beforeEach, describe, expect, test } from 'vitest';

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
const AREA = { country: 'US', state: 'US-TX' };
const tx = {} as Transaction;
let alerts: string[] = [];
beforeEach(() => {
  alerts = [];
});
const judge = (
  policy: ServicePolicyPort | undefined,
  total = money(4_321n, 'USD'),
  acceptPlaceholderValues = false,
  request: () => Promise<unknown> = () => Promise.resolve({ geography: AREA }),
) =>
  requireMinimumPrice(
    {
      policy,
      acceptPlaceholderValues,
      newId: () => ID,
      clock: () => new Date('2026-12-26T10:00:00Z'),
      fulfillment: { request },
      minimumPriceAlert: {
        open: (_tx: unknown, alert: { workOrderId: string }) => {
          alerts.push(`open ${alert.workOrderId}`);
          return Promise.resolve();
        },
        close: () => {
          alerts.push('close');
          return Promise.resolve();
        },
      },
    } as unknown as ServiceRuntime,
    tx,
    { workOrderId: ID, serviceRequestId: ID, actorUserId: ID },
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
      minimum_price: 'APPLIED',
    });
    expect(alerts).toEqual(['close']);
  });

  test('the policy is asked with the geography of the job, never without it', async () => {
    const scopes: unknown[] = [];
    const evaluate: ServicePolicyPort['evaluate'] = (request) => {
      scopes.push(request.scope);
      return Promise.resolve(decision);
    };
    await judge(port({ evaluate }));
    expect(scopes).toEqual([{ geography: AREA }]);
  });

  test('an unknown area: "no active version" proves nothing and refuses; a failed or empty read is the port error', async () => {
    const none = port({ evaluate: () => Promise.reject(noActiveVersionError()) });
    const unknown = () => Promise.resolve({ geography: null });
    expect(await refusal(judge(none, undefined, false, unknown))).toBe(
      'SERVICE_MINIMUM_PRICE_NOT_USABLE',
    );
    // a version without an area applies everywhere, here too
    expect(await refusal(judge(port(), money(4_320n, 'USD'), false, unknown))).toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    for (const request of [() => Promise.reject(new Error('down')), () => Promise.resolve(null)]) {
      expect(await refusal(judge(port(), undefined, false, request))).toBe(
        'SERVICE_PORT_UNAVAILABLE',
      );
    }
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
        minimum_price: 'NONE',
      });
      expect(alerts).toEqual(['close']);
    },
  );

  test('a placeholder where none is accepted is no minimum: the price passes, the audit names the version and staff are told', async () => {
    const ignored = {
      policy_name: 'service.minimum-job-price',
      policy_version: 3,
      policy_decision_id: ID,
      minimum_price: 'PLACEHOLDER_NOT_APPLIED',
    };
    const denied = {
      ...decision,
      outcome: 'deny' as const,
      reasonCodes: ['PLACEHOLDER_NOT_FOR_RELEASE'],
    };
    const byPolicy = port({ evaluate: () => Promise.resolve(denied) });
    await expect(judge(byPolicy, money(1n, 'USD'))).resolves.toEqual(ignored);
    // a policy that lets it through by a wrong wiring changes nothing
    const byWiring = port({ valuesOf: () => Promise.resolve({ ...good, placeholder: true }) });
    await expect(judge(byWiring, money(1n, 'USD'))).resolves.toEqual(ignored);
    expect(alerts).toEqual([`open ${ID}`, `open ${ID}`]);
  });

  test('a refused price tells nobody and closes nothing', async () => {
    expect(await refusal(judge(port(), money(1n, 'USD')))).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    expect(alerts).toEqual([]);
  });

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
    ['no placeholder statement', { minimumAmountMinor: 4_321, currency: 'USD' }],
    ['zero', { ...good, minimumAmountMinor: 0 }],
    ['text for the amount', { ...good, minimumAmountMinor: '4321' }],
    ['an unknown currency', { ...good, currency: 'XXX' }],
  ])('an allow whose values hold %s is "not usable"', async (_name, values) => {
    expect(await refusal(judge(port({ valuesOf: () => Promise.resolve(values as never) })))).toBe(
      'SERVICE_MINIMUM_PRICE_NOT_USABLE',
    );
  });

  test('compares whole minor units: one below is refused, exactly the minimum passes', async () => {
    expect(await refusal(judge(port(), money(4_320n, 'USD')))).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    expect(await refusal(judge(port(), money(4_321n, 'USD')))).toBe('ACCEPTED');
  });
});
