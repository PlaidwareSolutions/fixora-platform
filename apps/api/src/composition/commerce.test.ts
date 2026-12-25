import { WORK_ORDER_STATES_KNOWN } from '@fixora/domain-commerce/application';
import { WORK_ORDER_STATES } from '@fixora/domain-service-execution';
import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import { createApprovedScopeAdapter, createWorkOrderClaimsAdapter } from './commerce.js';

/**
 * FIX-COM-004 review MAJOR-1: the approved-scope adapter carries Service Execution's work-order state
 * to Commerce as the facade returns it (it dropped it before), with the price `Money` unchanged.
 */
describe('createApprovedScopeAdapter', () => {
  const view = (workOrderState: string) => ({
    workOrderId: '11111111-1111-4111-8111-111111111111',
    serviceRequestId: '22222222-2222-4222-8222-222222222222',
    workOrderState,
    current: {
      scopeVersionId: '33333333-3333-4333-8333-333333333333',
      versionNumber: 1,
      price: { total: money(12_550n, 'USD'), lines: [] },
    },
    changePending: false,
  });

  test.each(['CANCELLED', 'IN_PROGRESS', 'CLOSED'])('carries the state %s', async (state) => {
    const adapter = createApprovedScopeAdapter({
      getApprovedScopeVersion: () => Promise.resolve(view(state) as never),
    });
    const read = await adapter.approvedScope('11111111-1111-4111-8111-111111111111');
    expect(read?.workOrderState).toBe(state);
    expect(read?.current?.total).toEqual(money(12_550n, 'USD'));
  });

  test('an unknown work order stays undefined', async () => {
    const adapter = createApprovedScopeAdapter({
      getApprovedScopeVersion: () => Promise.resolve(undefined),
    });
    expect(await adapter.approvedScope('x')).toBeUndefined();
  });
});

/** G-COM-004-3: Trust & Risk's answer about the asked work order reaches Commerce unchanged. */
describe('createWorkOrderClaimsAdapter', () => {
  test.each(['NONE', 'OPEN', 'UNKNOWN'] as const)('passes %s on', async (state) => {
    const asked: string[] = [];
    const adapter = createWorkOrderClaimsAdapter({
      stateOf: (id) => {
        asked.push(id);
        return Promise.resolve(state);
      },
    });
    expect(await adapter.openClaimState('w')).toBe(state);
    expect(asked).toEqual(['w']);
  });
});

/**
 * Re-review N-4: a work-order state added to Service Execution's code must be known to Commerce,
 * or every payment of a work order in it would be refused as WORK_ORDER_STATE_UNKNOWN.
 */
describe('Commerce knows every work-order state Service Execution exports', () => {
  test('the two lists are equal', () => {
    expect([...WORK_ORDER_STATES_KNOWN].sort()).toEqual([...WORK_ORDER_STATES].sort());
  });
});
