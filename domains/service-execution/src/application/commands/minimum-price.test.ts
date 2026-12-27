import { money } from '@fixora/money';
import { AppError } from '@fixora/platform-errors';
import {
  POLICY_UNRESOLVED,
  noActiveVersionError,
  undecidedVersionError,
} from '@fixora/platform-policy';
import type { Transaction } from '@fixora/platform-database';
import { beforeEach, describe, expect, test } from 'vitest';

import type { ActivePolicyValues, ServicePolicyPort } from '../ports/policy.js';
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
let openVersions: number[] = [];
beforeEach(() => {
  alerts = [];
  openVersions = [];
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
        openVersions: () => Promise.resolve(openVersions),
        open: (_tx: unknown, alert: { workOrderId: string; version: number }) => {
          alerts.push(`open v${String(alert.version)} ${alert.workOrderId}`);
          return Promise.resolve();
        },
        close: (_tx: unknown, version: number) => {
          alerts.push(`close v${String(version)}`);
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
    expect(alerts).toEqual([]);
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

  const none = () => Promise.reject(noActiveVersionError());
  const unknown = () => Promise.resolve({ geography: null });
  const active = (...versions: ActivePolicyValues[]) => ({
    activeValues: () => Promise.resolve(versions),
  });
  const SAMPLE = { policyVersion: 'v7', values: { ...good, placeholder: true } };

  test('an unknown area: a version without an area applies here too; a failed or empty read is the port error', async () => {
    expect(await refusal(judge(port(), money(4_320n, 'USD'), false, unknown))).toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    for (const request of [() => Promise.reject(new Error('down')), () => Promise.resolve(null)]) {
      expect(await refusal(judge(port(), undefined, false, request))).toBe(
        'SERVICE_PORT_UNAVAILABLE',
      );
    }
  });

  test('an unknown area with no version for everywhere: accepted unless a minimum is in force somewhere', async () => {
    const at = (fields: Partial<ServicePolicyPort>, accepts = false) =>
      refusal(judge(port({ evaluate: none, ...fields }), money(1n, 'USD'), accepts, unknown));
    const waits = { policyVersion: 'v8', values: null };
    expect(await at(active())).toBe('ACCEPTED');
    expect(await at(active(SAMPLE, waits))).toBe('ACCEPTED');
    // a sample is a minimum where samples are accepted
    expect(await at(active(SAMPLE), true)).toBe('SERVICE_MINIMUM_PRICE_NOT_USABLE');
    expect(await at(active(waits), true)).toBe('ACCEPTED');
    expect(await at(active(SAMPLE, { policyVersion: 'v9', values: good }))).toBe(
      'SERVICE_MINIMUM_PRICE_NOT_USABLE',
    );
    // the same when the version for everywhere is a sample
    const sample = { evaluate: () => Promise.reject(undecidedVersionError('v7')) };
    expect(await at({ ...sample, ...active(waits) })).toBe('ACCEPTED');
    expect(await at({ ...sample, ...active({ policyVersion: 'v9', values: good }) })).toBe(
      'SERVICE_MINIMUM_PRICE_NOT_USABLE',
    );
    // no answer is no proof
    expect(await at({})).toBe('SERVICE_MINIMUM_PRICE_NOT_USABLE');
    expect(await at({ activeValues: () => Promise.reject(new Error('down')) })).toBe(
      'SERVICE_PORT_UNAVAILABLE',
    );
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
      await expect(judge(port({ evaluate: none }), money(1n, 'USD'), accepts)).resolves.toEqual({
        policy_name: 'service.minimum-job-price',
        policy_version: null,
        policy_decision_id: null,
        minimum_price: 'NONE',
      });
      expect(alerts).toEqual([]);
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
    expect(alerts).toEqual([`open v3 ${ID}`, `open v3 ${ID}`]);
  });

  test.each([true, false])(
    'a version whose amount waits for a decision is no minimum either, and is told (placeholders accepted: %s)',
    async (accepts) => {
      const waits = port({ evaluate: () => Promise.reject(undecidedVersionError('v4')) });
      await expect(judge(waits, money(1n, 'USD'), accepts)).resolves.toEqual({
        policy_name: 'service.minimum-job-price',
        policy_version: 4,
        policy_decision_id: null,
        minimum_price: 'PLACEHOLDER_NOT_APPLIED',
      });
      expect(alerts).toEqual([`open v4 ${ID}`]);
    },
  );

  test('a placeholder of a narrower area hides no approved minimum of a wider one', async () => {
    const scopes: unknown[] = [];
    /** v9 waits in the market, v8 is a sample in the state, v3 is approved everywhere. */
    const evaluate: ServicePolicyPort['evaluate'] = (request) => {
      const area = (request.scope as { geography: Record<string, string> }).geography;
      scopes.push(Object.keys(area));
      if (area.market !== undefined) return Promise.reject(undecidedVersionError('v9'));
      return Promise.resolve(
        area.state === undefined ? decision : { ...decision, policyVersion: 'v8' },
      );
    };
    const layered = port({
      evaluate,
      valuesOf: ({ policyVersion }) =>
        Promise.resolve({ ...good, placeholder: policyVersion === 'v8' }),
    });
    // the order of the stored names does not matter
    const deep = () =>
      Promise.resolve({
        geography: { serviceRegion: 'r', market: 'm', state: 'US-TX', country: 'US' },
      });
    expect(await refusal(judge(layered, money(4_320n, 'USD'), false, deep))).toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    expect(alerts).toEqual([]);
    scopes.length = 0;
    await expect(judge(layered, undefined, false, deep)).resolves.toMatchObject({
      policy_version: 3,
      minimum_price: 'APPLIED',
    });
    expect(scopes.map((names) => (names as string[]).toSorted())).toEqual([
      ['country', 'market', 'serviceRegion', 'state'],
      ['country', 'market', 'state'],
      ['country', 'state'],
      ['country'],
    ]);
    // each version is told once, however often it answered
    expect(alerts).toEqual([`open v9 ${ID}`, `open v8 ${ID}`]);
  });

  test('an accepted price closes the record of a version that is no longer in force, and only that one', async () => {
    openVersions = [7, 6];
    await judge(port(active(SAMPLE)));
    expect(alerts).toEqual(['close v6']);
    // an unread list closes nothing and fails nothing
    alerts = [];
    await judge(port({ activeValues: () => Promise.reject(new Error('down')) }));
    await judge(port());
    expect(alerts).toEqual([]);
  });

  test('a refused price tells nobody and closes nothing', async () => {
    expect(await refusal(judge(port(), money(1n, 'USD')))).toBe('SERVICE_PRICE_BELOW_MINIMUM');
    openVersions = [6];
    expect(await refusal(judge(port(active()), money(1n, 'USD')))).toBe(
      'SERVICE_PRICE_BELOW_MINIMUM',
    );
    expect(alerts).toEqual([]);
  });

  test('no port, a resolution fault, and any outcome but allow are "not usable"', async () => {
    expect(await refusal(judge(undefined))).toBe('SERVICE_MINIMUM_PRICE_NOT_USABLE');
    const fault = () => Promise.reject(new AppError(POLICY_UNRESOLVED));
    expect(await refusal(judge(port({ evaluate: fault })))).toBe(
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
