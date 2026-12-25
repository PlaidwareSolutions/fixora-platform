import type { ApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  OTHER,
  PAY,
  REQUEST,
  WO,
  paymentBody,
  scopeBody,
  statusBody,
} from './fixtures.test-support';
import { loadServicePayment } from './load';

const C = '12121212-1212-4121-8121-121212121212';

/** A fake client answering by operation, recording every call (the call bound of a poll). */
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
const list = {
  work_orders: [
    {
      id: WO,
      service_request_id: REQUEST,
      state: 'SCOPE_CONFIRMED',
      state_changed_at: '2030-01-01T00:00:00.000Z',
      version: 3,
    },
  ],
};

describe('FIX-HO-013 D-2: the payment read and its call bound', () => {
  it('FOUR calls with no payment: the request, the work orders, the status, the scope', async () => {
    const { api, calls } = fake({
      getServiceRequest: request('SCHEDULED'),
      listWorkOrdersForServiceRequest: list,
      getPaymentStatus: statusBody(null),
      getCurrentScope: scopeBody(),
    });
    const answer = await loadServicePayment(api, REQUEST, C);
    expect(calls.map((c) => c.operation)).toEqual([
      'getServiceRequest',
      'listWorkOrdersForServiceRequest',
      'getPaymentStatus',
      'getCurrentScope',
    ]);
    expect(answer !== 'pending' && answer.ok ? answer.data.kind : '').toBe('payment');
    if (answer === 'pending' || !answer.ok || answer.data.kind !== 'payment') return;
    expect(answer.data.payment).toBeNull();
    expect(answer.data.scope?.text).toBe('Clear the condensate line');
  });

  it('FIVE calls with a payment: the newest payment is read by the id the status named', async () => {
    const { api, calls } = fake({
      getServiceRequest: request('ASSIGNED'),
      listWorkOrdersForServiceRequest: list,
      getPaymentStatus: statusBody({ state: 'AUTHORIZED' }),
      getCurrentScope: scopeBody(),
      getPayment: paymentBody({ state: 'AUTHORIZED', holds: [18550] }),
    });
    const answer = await loadServicePayment(api, REQUEST, C);
    expect(calls).toHaveLength(5);
    expect(calls.find((c) => c.operation === 'getPayment')?.params).toEqual({ paymentId: PAY });
    expect(
      answer !== 'pending' && answer.ok && answer.data.kind === 'payment'
        ? answer.data.payment?.state
        : '',
    ).toBe('AUTHORIZED');
  });

  it('H-5: the raise is passed on with the version of the same read; an unknown word is unreadable', async () => {
    const reads = (raise: unknown) =>
      fake({
        getServiceRequest: request('ASSIGNED'),
        listWorkOrdersForServiceRequest: list,
        getPaymentStatus: statusBody({ state: 'AUTHORIZED', raise }),
        getCurrentScope: scopeBody(),
        // the payment moved between the two reads: its version is not the raise's
        getPayment: { ...paymentBody({ state: 'AUTHORIZED', holds: [18550] }), version: 3 },
      }).api;
    const one = await loadServicePayment(reads('NEEDED'), REQUEST, C);
    expect(
      one !== 'pending' && one.ok && one.data.kind === 'payment' ? one.data.raise : null,
    ).toEqual({ standing: 'NEEDED', paymentId: PAY, version: 2 });
    const none = await loadServicePayment(reads(null), REQUEST, C);
    expect(none !== 'pending' && none.ok && none.data.kind === 'payment' && none.data.raise).toBe(
      null,
    );
    for (const raise of ['RAISED', 1, {}]) {
      const two = await loadServicePayment(reads(raise), REQUEST, C);
      expect(two !== 'pending' && two.ok ? two.data.kind : '').toBe('unreadable');
    }
  });

  it('AC-4: a 403 on the status (not the payer) ends the read as the refusal: no scope, no payment read', async () => {
    const { api, calls } = fake(
      { getServiceRequest: request('SCHEDULED'), listWorkOrdersForServiceRequest: list },
      { getPaymentStatus: 403 },
    );
    const answer = await loadServicePayment(api, REQUEST, C);
    expect(answer !== 'pending' && !answer.ok).toBe(true);
    expect(calls.map((c) => c.operation)).toEqual([
      'getServiceRequest',
      'listWorkOrdersForServiceRequest',
      'getPaymentStatus',
    ]);
  });

  it('an inactive request reads nothing more; a status for another work order is unreadable', async () => {
    const inactive = fake({ getServiceRequest: request('CANCELLED') });
    const one = await loadServicePayment(inactive.api, REQUEST, C);
    expect(one !== 'pending' && one.ok ? one.data.kind : '').toBe('inactive');
    expect(inactive.calls).toHaveLength(1);
    const other = fake({
      getServiceRequest: request('SCHEDULED'),
      listWorkOrdersForServiceRequest: list,
      getPaymentStatus: statusBody(null, OTHER),
    });
    const two = await loadServicePayment(other.api, REQUEST, C);
    expect(two !== 'pending' && two.ok ? two.data.kind : '').toBe('unreadable');
    expect(other.calls).toHaveLength(3);
  });

  it('a payment body for another payment is unreadable, never shown', async () => {
    const { api } = fake({
      getServiceRequest: request('SCHEDULED'),
      listWorkOrdersForServiceRequest: list,
      getPaymentStatus: statusBody({ state: 'AUTHORIZED' }),
      getCurrentScope: scopeBody(),
      getPayment: paymentBody({ id: OTHER, state: 'AUTHORIZED', holds: [100] }),
    });
    const answer = await loadServicePayment(api, REQUEST, C);
    expect(answer !== 'pending' && answer.ok ? answer.data.kind : '').toBe('unreadable');
  });
});
