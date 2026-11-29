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
  test('the seven of section 10, with their event types and versions', () => {
    expect(consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      ['commerce.scope-confirmed', 'fixora.service_execution.scope_confirmed', [2]],
      ['commerce.scope-change-approved', 'fixora.service_execution.scope_change_approved', [2]],
      ['commerce.work-completed', 'fixora.service_execution.work_completed', [1]],
      ['commerce.customer-signed-off', 'fixora.service_execution.customer_signed_off', [1]],
      ['commerce.claim-opened', 'fixora.trust_risk.claim_opened', [1]],
      ['commerce.claim-closed', 'fixora.trust_risk.claim_closed', [1]],
      ['commerce.eligibility-block-created', 'fixora.trust_risk.eligibility_block_created', [1]],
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
