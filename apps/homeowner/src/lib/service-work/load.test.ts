import type { ApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  REQUEST,
  V1,
  WO,
  approvalStatus,
  currentScope,
  history,
  version,
  workOrder,
} from './fixtures.test-support';
import {
  changeRefreshes,
  loadServiceChange,
  loadServiceScope,
  loadServiceWork,
  scopeRefreshes,
} from './load';

const C = '99999999-9999-4999-8999-999999999999';

/** A fake client that answers by operation and records every call (lesson 8: the call bound of a poll). */
function fake(answers: Record<string, unknown>, status: Record<string, number> = {}) {
  const calls: { operation: string; params: unknown }[] = [];
  const api = {
    call: (operation: string, input: { params?: unknown }) => {
      calls.push({ operation, params: input.params });
      const code = status[operation];
      if (code !== undefined)
        return Promise.resolve({
          ok: false,
          failure: { kind: 'http', status: code, code: 'AUTH_FORBIDDEN', correlationId: C },
        });
      return Promise.resolve({
        ok: true,
        status: 200,
        data: answers[operation],
        replayed: false,
        correlationId: C,
      });
    },
  } as unknown as Pick<ApiClient, 'call'>;
  return { api, calls };
}

const request = (state: string) => ({
  id: REQUEST,
  state,
  state_changed_at: '2030-01-01T00:00:00.000Z',
  trade_code: 'TEST_TRADE',
  postal_code: '77406',
  version: 1,
  current_appointment_id: null,
});

describe('FIX-HO-011 D-10: the loads and their call bounds', () => {
  it('the request page adds ONE call per refresh: the work-order list', async () => {
    const { api, calls } = fake({
      listWorkOrdersForServiceRequest: { work_orders: [workOrder(WO, 'IN_PROGRESS')] },
    });
    const answer = await loadServiceWork(api, REQUEST, C);
    expect(answer).toEqual({ ok: true, data: { kind: 'work', id: WO, outcome: 'in_progress' } });
    expect(calls).toEqual([
      { operation: 'listWorkOrdersForServiceRequest', params: { requestId: REQUEST } },
    ]);
  });

  it('the scope screen makes FOUR calls per refresh: request, list, scope, history of the newest work order', async () => {
    const { api, calls } = fake({
      getServiceRequest: request('SCHEDULED'),
      listWorkOrdersForServiceRequest: { work_orders: [workOrder(WO, 'SCOPE_CONFIRMED')] },
      getCurrentScope: currentScope('SCOPE_CONFIRMED', version(V1, 1, 'Clear the line')),
      getScopeHistory: history([version(V1, 1, 'Clear the line')], V1),
    });
    const answer = await loadServiceScope(api, REQUEST, C);
    expect(answer).toMatchObject({ ok: true, data: { kind: 'scope', workOrderId: WO } });
    expect(calls.map((c) => c.operation)).toEqual([
      'getServiceRequest',
      'listWorkOrdersForServiceRequest',
      'getCurrentScope',
      'getScopeHistory',
    ]);
    expect(calls[2]?.params).toEqual({ workOrderId: WO });
  });

  it('no scope read without a current work order, and none while the request has no technician on it', async () => {
    const none = fake({
      getServiceRequest: request('ASSIGNED'),
      listWorkOrdersForServiceRequest: { work_orders: [] },
    });
    expect(await loadServiceScope(none.api, REQUEST, C)).toEqual({
      ok: true,
      data: { kind: 'none' },
    });
    expect(none.calls).toHaveLength(2);
    for (const state of ['CANCELLED', 'MANUAL_DISPATCH', 'MATCHING', 'UNFULFILLED', 'SOMETHING']) {
      const inactive = fake({ getServiceRequest: request(state) });
      expect(await loadServiceScope(inactive.api, REQUEST, C)).toEqual({
        ok: true,
        data: { kind: 'inactive' },
      });
      expect(inactive.calls).toHaveLength(1);
    }
  });

  it('a refusal of any read is returned as it came (the shared neutral state), never a reason', async () => {
    const refused = fake(
      { getServiceRequest: request('SCHEDULED') },
      { listWorkOrdersForServiceRequest: 403 },
    );
    const answer = await loadServiceScope(refused.api, REQUEST, C);
    expect(answer).toMatchObject({ ok: false, failure: { status: 403 } });
    const scope = fake(
      {
        getServiceRequest: request('SCHEDULED'),
        listWorkOrdersForServiceRequest: { work_orders: [workOrder(WO, 'CREATED')] },
        getScopeHistory: history([], null),
      },
      { getCurrentScope: 403 },
    );
    expect(await loadServiceScope(scope.api, REQUEST, C)).toMatchObject({ ok: false });
  });

  it('a request answer for another request is unreadable', async () => {
    const other = fake({ getServiceRequest: { ...request('SCHEDULED'), id: WO } });
    expect(await loadServiceScope(other.api, REQUEST, C)).toEqual({
      ok: true,
      data: { kind: 'unreadable' },
    });
  });
});

describe('FIX-HO-011 review N4: when the scope screen keeps asking', () => {
  const view = (outcome: 'closed' | 'cancelled' | 'in_progress' | 'neutral') => ({
    kind: 'scope' as const,
    workOrderId: WO,
    view: { outcome, current: null, proposedId: null, versions: [] },
  });
  it('while no work order exists and while the work order can move; never once closed or cancelled', () => {
    expect(scopeRefreshes({ kind: 'none' })).toBe(true);
    expect(scopeRefreshes(view('in_progress'))).toBe(true);
    expect(scopeRefreshes(view('neutral'))).toBe(true);
    expect(scopeRefreshes(view('closed'))).toBe(false);
    expect(scopeRefreshes(view('cancelled'))).toBe(false);
    expect(scopeRefreshes({ kind: 'inactive' })).toBe(false);
    expect(scopeRefreshes({ kind: 'unreadable' })).toBe(false);
  });
});

describe('FIX-HO-012 D-9: the change page load and its call bound', () => {
  it('makes THREE calls per refresh: the request, the list, the approval status of the current work order', async () => {
    const { api, calls } = fake({
      getServiceRequest: request('SCHEDULED'),
      listWorkOrdersForServiceRequest: { work_orders: [workOrder(WO, 'SCOPE_CHANGE_PENDING')] },
      getCustomerApprovalStatus: approvalStatus('SCOPE_CHANGE_PENDING', { canApprove: true }),
    });
    const answer = await loadServiceChange(api, REQUEST, C);
    expect(answer).toMatchObject({
      ok: true,
      data: { kind: 'change', workOrderId: WO, view: { canApprove: true, canReject: false } },
    });
    expect(calls).toEqual([
      { operation: 'getServiceRequest', params: { requestId: REQUEST } },
      { operation: 'listWorkOrdersForServiceRequest', params: { requestId: REQUEST } },
      { operation: 'getCustomerApprovalStatus', params: { workOrderId: WO } },
    ]);
  });

  it('no approval read while the request has no technician on it, and none without a work order', async () => {
    const inactive = fake({ getServiceRequest: request('CANCELLED') });
    expect(await loadServiceChange(inactive.api, REQUEST, C)).toEqual({
      ok: true,
      data: { kind: 'inactive' },
    });
    expect(inactive.calls.map((c) => c.operation)).toEqual(['getServiceRequest']);
    const none = fake({
      getServiceRequest: request('ASSIGNED'),
      listWorkOrdersForServiceRequest: { work_orders: [] },
    });
    expect(await loadServiceChange(none.api, REQUEST, C)).toEqual({
      ok: true,
      data: { kind: 'none' },
    });
    expect(none.calls.map((c) => c.operation)).not.toContain('getCustomerApprovalStatus');
  });

  it('a refused approval read is the failure itself; a body for another work order is unreadable', async () => {
    const refused = fake(
      {
        getServiceRequest: request('SCHEDULED'),
        listWorkOrdersForServiceRequest: { work_orders: [workOrder(WO, 'SCOPE_CHANGE_PENDING')] },
      },
      { getCustomerApprovalStatus: 403 },
    );
    expect(await loadServiceChange(refused.api, REQUEST, C)).toMatchObject({ ok: false });
    const foreign = fake({
      getServiceRequest: request('SCHEDULED'),
      listWorkOrdersForServiceRequest: { work_orders: [workOrder(WO, 'SCOPE_CHANGE_PENDING')] },
      getCustomerApprovalStatus: { ...approvalStatus('SCOPE_CHANGE_PENDING'), work_order_id: V1 },
    });
    expect(await loadServiceChange(foreign.api, REQUEST, C)).toEqual({
      ok: true,
      data: { kind: 'unreadable' },
    });
  });

  it('keeps asking while a work order may appear or can still move; not after a closed or cancelled one', () => {
    expect(changeRefreshes({ kind: 'none' })).toBe(true);
    expect(changeRefreshes({ kind: 'inactive' })).toBe(false);
    expect(changeRefreshes({ kind: 'unreadable' })).toBe(false);
    const view = (outcome: 'change_waiting' | 'closed' | 'cancelled' | 'in_progress') => ({
      kind: 'change' as const,
      workOrderId: WO,
      view: { outcome, pending: null, canApprove: false, canReject: false },
    });
    expect(changeRefreshes(view('change_waiting'))).toBe(true);
    expect(changeRefreshes(view('in_progress'))).toBe(true);
    expect(changeRefreshes(view('closed'))).toBe(false);
    expect(changeRefreshes(view('cancelled'))).toBe(false);
  });
});
