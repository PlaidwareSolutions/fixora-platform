import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import type { ConsumedFactRepository } from '../../domain/aggregates/model.js';
import { type CommerceConsumedEvent, createCommerceConsumers } from './consumers.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * FIX-COM-004 plan D-8: the seven consumers of section 10, their versions (the FIX-SVC-006
 * hand-off: SCOPE_CONFIRMED and SCOPE_CHANGE_APPROVED at version 2 only), the three that apply
 * nothing read nothing, and a malformed payload throws before any write. Over stubs: a transaction
 * and a repository that refuse every call.
 */
const refusingTx = {
  query: () => Promise.reject(new Error('no statement may be sent')),
} as unknown as Transaction;
const touched: string[] = [];
const refusingFacts = new Proxy({} as ConsumedFactRepository, {
  get: (_target, name) => () => {
    touched.push(String(name));
    return Promise.reject(new Error('no write may happen'));
  },
});
const runtime = {
  audit: () => Promise.reject(new Error('no audit may happen')),
} as unknown as CommerceRuntime;
const consumers = createCommerceConsumers(runtime, refusingFacts);
const byName = (name: string) => {
  const found = consumers.find((c) => c.name === name);
  if (found === undefined) throw new Error(name);
  return found;
};

/** An envelope whose every field read throws: proves a consumer reads nothing. */
const untouchable = new Proxy({} as CommerceConsumedEvent, {
  get: (_target, name) => {
    throw new Error(`read ${String(name)}`);
  },
});

describe('FIX-COM-004 D-8: the Commerce consumers', () => {
  test('the eight of section 10, with their event types and versions', () => {
    expect(consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      ['commerce.scope-confirmed', 'fixora.service_execution.scope_confirmed', [2]],
      ['commerce.scope-change-approved', 'fixora.service_execution.scope_change_approved', [2]],
      ['commerce.work-completed', 'fixora.service_execution.work_completed', [1]],
      ['commerce.customer-signed-off', 'fixora.service_execution.customer_signed_off', [1]],
      ['commerce.claim-opened', 'fixora.trust_risk.claim_opened', [1]],
      // FIX-RISK-009 withdrawal Part A (OD-RISK-009-05 A): CLAIM_CLOSED versions 1 and 2
      ['commerce.claim-closed', 'fixora.trust_risk.claim_closed', [1, 2]],
      ['commerce.eligibility-block-created', 'fixora.trust_risk.eligibility_block_created', [1]],
      ['commerce.work-order-cancelled', 'fixora.service_execution.work_order_cancelled', [1]],
    ]);
  });

  test.each([
    'commerce.scope-confirmed',
    'commerce.scope-change-approved',
    'commerce.eligibility-block-created',
  ])('%s reads no field, writes nothing and reports skipped', async (name) => {
    touched.length = 0;
    await expect(byName(name).handle(refusingTx, untouchable)).resolves.toBe('skipped');
    expect(touched).toEqual([]);
  });

  const event = (payload: Record<string, unknown>): CommerceConsumedEvent => ({
    event_id: '0f6a9a3e-6c2b-4f0e-9b1a-000000090001',
    event_type: 'x',
    event_version: 1,
    occurred_at: '2026-11-27T15:00:01.000Z',
    payload,
  });

  test.each([
    [
      'commerce.claim-opened',
      { claim_id: 'not-a-uuid', work_order_id: 'x', service_request_id: 'x' },
    ],
    ['commerce.claim-closed', { work_order_id: '5e7d1c2b-3a4f-4b6c-9d8e-000000090101' }],
    ['commerce.work-completed', { work_order_id: 'x', technician_completion_id: 'x' }],
    [
      'commerce.customer-signed-off',
      {
        work_order_id: '5e7d1c2b-3a4f-4b6c-9d8e-000000090101',
        customer_signoff_id: '5e7d1c2b-3a4f-4b6c-9d8e-000000090102',
        signed_off_at: 'not an instant',
      },
    ],
  ])('%s refuses a malformed payload before any write', async (name, payload) => {
    touched.length = 0;
    await expect(byName(name).handle(refusingTx, event(payload))).rejects.toThrow(TypeError);
    expect(touched).toEqual([]);
  });
});

/**
 * FIX-RISK-009 withdrawal plan, Part A (founder round 31, OD-RISK-009-05 option A): one release
 * path. A version 1 close, a version 2 DECIDED close and a version 2 WITHDRAWN_IN_ERROR withdrawal
 * of the same claim make the same repository call with the same input and the same audit row; the
 * consumer never reads `closed_reason` or the codes.
 */
describe('FIX-RISK-009 withdrawal: commerce.claim-closed has one release path for versions 1 and 2', () => {
  const ids = {
    claim_id: '8a1b2c3d-4e5f-4a6b-8c9d-000000090201',
    work_order_id: '5e7d1c2b-3a4f-4b6c-9d8e-000000090101',
    service_request_id: '5e7d1c2b-3a4f-4b6c-9d8e-000000090102',
  };
  const closes: [string, number, Record<string, unknown>][] = [
    [
      'version 1',
      1,
      { ...ids, outcome_code: 'A', policy_version_id: ids.work_order_id, status: 'CLOSED' },
    ],
    [
      'version 2 DECIDED',
      2,
      {
        ...ids,
        outcome_code: 'A',
        policy_version_id: ids.work_order_id,
        closed_reason: 'DECIDED',
        status: 'CLOSED',
      },
    ],
    [
      'version 2 WITHDRAWN_IN_ERROR',
      2,
      {
        ...ids,
        outcome_code: null,
        policy_version_id: null,
        closed_reason: 'WITHDRAWN_IN_ERROR',
        status: 'CLOSED',
      },
    ],
  ];

  async function run(version: number, payload: Record<string, unknown>) {
    const calls: [string, unknown][] = [];
    const audits: unknown[] = [];
    const facts = new Proxy({} as ConsumedFactRepository, {
      get: (_target, name) => (_tx: unknown, input: unknown) => {
        calls.push([String(name), input]);
        return Promise.resolve('RELEASED');
      },
    });
    const recording = {
      audit: (_tx: unknown, row: unknown) => {
        audits.push(row);
        return Promise.resolve();
      },
    } as unknown as CommerceRuntime;
    const consumer = createCommerceConsumers(recording, facts).find(
      (c) => c.name === 'commerce.claim-closed',
    );
    if (consumer === undefined) throw new Error('no claim-closed consumer');
    const effect = await consumer.handle(refusingTx, {
      event_id: '0f6a9a3e-6c2b-4f0e-9b1a-000000090003',
      event_type: 'fixora.trust_risk.claim_closed',
      event_version: version,
      occurred_at: '2026-11-29T15:00:01.000Z',
      payload,
    });
    return { effect, calls, audits };
  }

  test.each(closes)(
    '%s releases through releaseClaimHold with the three ids only',
    async (_l, v, p) => {
      const { effect, calls, audits } = await run(v, p);
      expect(effect).toBe('applied');
      expect(calls).toEqual([
        [
          'releaseClaimHold',
          {
            claimId: ids.claim_id,
            workOrderId: ids.work_order_id,
            serviceRequestId: ids.service_request_id,
            eventId: '0f6a9a3e-6c2b-4f0e-9b1a-000000090003',
            at: new Date('2026-11-29T15:00:01.000Z'),
          },
        ],
      ]);
      expect(audits).toEqual([
        {
          actor: expect.objectContaining({ type: 'system' }) as unknown,
          action: 'payout.claim-hold.release',
          resource: { type: 'claim', id: ids.claim_id },
          after: { work_order_id: ids.work_order_id, change: 'RELEASED' },
        },
      ]);
    },
  );

  test('the three make identical calls and identical audit rows', async () => {
    const results = await Promise.all(closes.map(([, v, p]) => run(v, p)));
    const [first, ...rest] = results;
    for (const result of rest) {
      expect(result.calls).toEqual(first?.calls);
      expect(result.audits).toEqual(first?.audits);
    }
  });
});
