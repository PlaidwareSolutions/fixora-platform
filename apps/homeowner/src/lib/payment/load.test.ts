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
  type PaymentOptions,
} from './fixtures.test-support';
import { loadPaymentAsk, loadPaymentReader, loadServicePayment } from './load';
import { refreshDelay } from './status';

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
          failure: { kind: 'api', status: code, code: 'TEST_FAILURE', correlationId: C },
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
        getPayment: paymentBody({ state: 'AUTHORIZED', holds: [18550] }),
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

  describe('H-5: the hold is made exactly between the status and the payment', () => {
    /** One answer for each status read, and one for each payment read; the last one stands. */
    const reads = (
      statuses: readonly unknown[],
      versions: readonly number[],
      requests: readonly ('WAITING' | 'RESOLVED')[] = ['RESOLVED'],
    ) => {
      const { api, calls } = fake({
        getServiceRequest: request('ASSIGNED'),
        listWorkOrdersForServiceRequest: list,
        getCurrentScope: scopeBody(),
      });
      const asked = { getPaymentStatus: 0, getPayment: 0 };
      const next = <T>(of: readonly T[], operation: keyof typeof asked): T | undefined => {
        const one = of[Math.min(asked[operation], of.length - 1)];
        asked[operation] += 1;
        return one;
      };
      const both = {
        call: (operation: string, input: { params?: unknown }) => {
          if (operation !== 'getPaymentStatus' && operation !== 'getPayment') {
            return api.call(operation as never, input as never);
          }
          calls.push({ operation, params: input.params });
          if (operation === 'getPayment') {
            const version = next(versions, operation);
            const holds = version === 2 ? [12500] : [12500, 18550];
            const read = asked.getPayment - 1;
            const request = requests[Math.min(read, requests.length - 1)] ?? 'RESOLVED';
            const body = paymentBody({ state: 'AUTHORIZED', holds, requests: [request] });
            const data = { ...body, version };
            return Promise.resolve({ ok: true, status: 200, data, correlationId: C });
          }
          const status = next(statuses, operation);
          if (typeof status === 'number') {
            const code = status === 403 ? 'AUTH_FORBIDDEN' : 'INTERNAL_ERROR';
            const failure = { kind: 'api', status, code, correlationId: C };
            return Promise.resolve({ ok: false, failure });
          }
          return Promise.resolve({ ok: true, status: 200, data: status, correlationId: C });
        },
      } as unknown as Pick<ApiClient, 'call'>;
      return { api: both, calls };
    };
    const at = (version: number, raise: unknown) => {
      const body = statusBody({ state: 'AUTHORIZED', raise }) as { payment: object };
      return { ...body, payment: { ...body.payment, version } };
    };
    const load = async (api: Pick<ApiClient, 'call'>) => {
      const answer = await loadServicePayment(api, REQUEST, C);
      if (answer === 'pending' || !answer.ok || answer.data.kind !== 'payment') {
        throw new Error('no payment is shown');
      }
      return {
        raise: answer.data.raise?.standing ?? null,
        holds: answer.data.payment?.holds.length,
        moving: answer.data.moving,
        delay: refreshDelay(answer.data),
      };
    };

    it.each(['WAITING', 'CHECKING', 'NEEDED', 'NOT_RAISED'])(
      'the status still says %s: both are read again at once, and the offer is gone',
      async (raise) => {
        const { api, calls } = reads([at(2, raise), at(3, null)], [3]);
        expect(await load(api)).toEqual({
          raise: null,
          holds: 2,
          moving: undefined,
          delay: 60_000,
        });
        expect(calls).toHaveLength(8);
      },
    );

    it('nothing moved: nothing is read again', async () => {
      const { api, calls } = reads([at(2, 'NOT_RAISED')], [2]);
      expect(await load(api)).toMatchObject({ raise: 'NOT_RAISED', holds: 1, delay: 60_000 });
      expect(calls).toHaveLength(5);
    });

    it('a request ended and the payment did not move: both are read again, and show one moment', async () => {
      const ended = reads([at(2, 'WAITING'), at(2, 'NOT_RAISED')], [2]);
      expect(await load(ended.api)).toMatchObject({ raise: 'NOT_RAISED', moving: undefined });
      expect(ended.calls).toHaveLength(8);
      const asked = reads([at(2, 'NOT_RAISED'), at(2, 'WAITING')], [2], ['WAITING']);
      expect(await load(asked.api)).toMatchObject({ raise: 'WAITING', delay: 5_000 });
      expect(asked.calls).toHaveLength(8);
    });

    it('another request of the payment waits: read again once, and shown as it is', async () => {
      const { api, calls } = reads([at(2, 'NEEDED')], [2], ['WAITING']);
      expect(await load(api)).toMatchObject({ raise: 'NEEDED', moving: undefined, delay: 5_000 });
      expect(calls).toHaveLength(8);
    });

    it('a person checks it: a waiting request beside that is nothing new, and nothing is read again', async () => {
      const { api, calls } = reads([at(2, 'CHECKING')], [2], ['WAITING']);
      expect(await load(api)).toMatchObject({ raise: 'CHECKING' });
      expect(calls).toHaveLength(5);
    });

    it('it moves every time: three times in all, and the page reads again in 5 s, not in a minute', async () => {
      const { api, calls } = reads(
        [at(2, 'NOT_RAISED'), at(3, 'NOT_RAISED'), at(4, 'NOT_RAISED')],
        [3, 4, 5],
      );
      expect(await load(api)).toMatchObject({ moving: true, delay: 5_000 });
      expect(calls).toHaveLength(11);
    });

    it('the second read failed: the first is shown and read again in 5 s; a refusal stands', async () => {
      expect(await load(reads([at(2, 'NOT_RAISED'), 503], [3]).api)).toMatchObject({
        raise: 'NOT_RAISED',
        delay: 5_000,
      });
      const refused = await loadServicePayment(
        reads([at(2, 'NOT_RAISED'), 403], [3]).api,
        REQUEST,
        C,
      );
      expect(refused !== 'pending' && !refused.ok).toBe(true);
    });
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

  it('an inactive request without a work order shows no payment; a status for another work order is unreadable', async () => {
    const inactive = fake({
      getServiceRequest: request('CANCELLED'),
      listWorkOrdersForServiceRequest: { work_orders: [] },
    });
    const one = await loadServicePayment(inactive.api, REQUEST, C);
    expect(one !== 'pending' && one.ok ? one.data.kind : '').toBe('inactive');
    expect(inactive.calls).toHaveLength(2);
    const other = fake({
      getServiceRequest: request('SCHEDULED'),
      listWorkOrdersForServiceRequest: list,
      getPaymentStatus: statusBody(null, OTHER),
    });
    const two = await loadServicePayment(other.api, REQUEST, C);
    expect(two !== 'pending' && two.ok ? two.data.kind : '').toBe('unreadable');
    expect(other.calls).toHaveLength(3);
  });

  describe('FIX-COM-005 box 4: a charge for work that was not completed is never hidden', () => {
    const WO_2 = '55555555-5555-4555-8555-555555555556';
    const PAY_2 = '99999999-9999-4999-8999-999999999998';
    const two = { work_orders: [list.work_orders[0], { ...list.work_orders[0], id: WO_2 }] };
    /** Answers by work order and payment, so an older job's money can differ from the current one's. */
    const byWork = (
      state: string,
      works: unknown,
      payments: Record<string, ReturnType<typeof paymentBody>>,
      status: Record<string, number> = {},
    ) => {
      const calls: string[] = [];
      const api = {
        call: (operation: string, input: { params?: Record<string, string> }) => {
          calls.push(operation);
          const code = status[operation];
          if (code !== undefined)
            return Promise.resolve({
              ok: false,
              failure: {
                kind: 'api',
                status: code,
                code: code === 503 ? 'COMMERCE_PORT_UNAVAILABLE' : 'AUTH_FORBIDDEN',
                correlationId: C,
              },
            });
          const id = input.params?.workOrderId ?? '';
          const of = payments[id];
          const data: Record<string, unknown> = {
            getServiceRequest: request(state),
            listWorkOrdersForServiceRequest: works,
            getPaymentStatus: statusBody(of ?? null, id),
            getCurrentScope: scopeBody({ workOrderId: id }),
            getPayment: Object.values(payments).find((p) => p.id === input.params?.paymentId),
          };
          return Promise.resolve({
            ok: true,
            status: 200,
            data: data[operation],
            replayed: false,
            correlationId: C,
          });
        },
      } as unknown as Pick<ApiClient, 'call'>;
      return { api, calls };
    };
    const load = async (api: Pick<ApiClient, 'call'>) => {
      const answer = await loadServicePayment(api, REQUEST, C);
      if (answer === 'pending' || !answer.ok) throw new Error('not read');
      return answer.data;
    };
    const charged = paymentBody({ state: 'CAPTURED', capture: 4000, unfinished: { minor: 4000 } });

    it('nobody is on the request any more: every ended work order is asked for its charge', async () => {
      const seen = await load(byWork('CANCELLED', two, { [WO]: charged }).api);
      expect(seen.kind).toBe('ended');
      if (seen.kind !== 'ended') return;
      expect(seen.past.map((c) => [c.id, c.unfinishedCharge?.chargedFor])).toEqual([[PAY, 'WORK']]);
    });

    it('the hold of the ended job was to be freed and was charged all the same: the page tells it', async () => {
      const undecided = {
        state: 'CAPTURED',
        capture: 18550,
        unfinished: { minor: 18550, for: null },
      };
      const seen = await load(byWork('CANCELLED', two, { [WO]: paymentBody(undecided) }).api);
      expect(seen.kind).toBe('ended');
      if (seen.kind !== 'ended') return;
      expect(seen.past.map((c) => [c.id, c.unfinishedCharge?.chargedFor])).toEqual([[PAY, null]]);
    });

    it('a decided charge that a person checks is told too, on a request nobody is on and beside a new payment', async () => {
      const checked = paymentBody({ state: 'CAPTURE_PENDING', requests: ['RESOLVED'] });
      const ended = await load(byWork('CANCELLED', two, { [WO]: checked }).api);
      expect(ended.kind === 'ended' ? ended.past.map((c) => c.id) : ended.kind).toEqual([PAY]);
      const next = paymentBody({ id: PAY_2, workOrderId: WO_2, state: 'AUTHORIZED', holds: [100] });
      const beside = await load(byWork('SCHEDULED', two, { [WO]: checked, [WO_2]: next }).api);
      expect(beside.kind === 'payment' ? beside.earlier.map((c) => c.id) : beside.kind).toEqual([
        PAY,
      ]);
    });

    it('a new work order took its place: the earlier charge stands beside the current payment', async () => {
      const seen = await load(
        byWork('SCHEDULED', two, {
          [WO]: charged,
          [WO_2]: paymentBody({ id: PAY_2, workOrderId: WO_2, state: 'AUTHORIZED', holds: [100] }),
        }).api,
      );
      expect(seen.kind).toBe('payment');
      if (seen.kind !== 'payment') return;
      expect(seen.payment?.id).toBe(PAY_2);
      expect(seen.earlier.map((c) => c.id)).toEqual([PAY]);
    });

    it('a card that was used is told in every outcome that can be recorded, of an ended and of an earlier job', async () => {
      const holds = [18550];
      const outcomes: Record<string, PaymentOptions> = {
        'waits for the provider': { state: 'CAPTURE_PENDING', holds, requests: ['WAITING'] },
        'a person checks it': { state: 'CAPTURE_PENDING', holds, requests: ['RESOLVED'] },
        'charged as usual': { state: 'CAPTURED', holds, capture: 18550 },
        'refunded in part': { state: 'PARTIALLY_REFUNDED', holds, capture: 18550 },
        'given back': { state: 'REFUNDED', holds, capture: 18550 },
        disputed: { state: 'DISPUTED', holds, capture: 18550 },
        'still held': { state: 'AUTHORIZED', holds },
        'being freed': { state: 'AUTHORIZED', holds, release: 'PENDING' },
        freed: { state: 'CREATED', release: 'RELEASED' },
        'ended without a charge': { state: 'AUTH_FAILED', holds },
        'an unclear hold': { state: 'AUTHORIZATION_PENDING', requests: ['RESOLVED'] },
      };
      const next = paymentBody({ id: PAY_2, workOrderId: WO_2, state: 'AUTHORIZED', holds: [100] });
      for (const [name, body] of Object.entries(outcomes)) {
        const past = paymentBody(body);
        const ended = await load(byWork('CANCELLED', two, { [WO]: past }).api);
        expect(ended.kind === 'ended' ? ended.past.map((c) => c.id) : ended.kind, name).toEqual([
          PAY,
        ]);
        const beside = await load(byWork('SCHEDULED', two, { [WO]: past, [WO_2]: next }).api);
        expect(
          beside.kind === 'payment' ? beside.earlier.map((c) => c.id) : beside.kind,
          name,
        ).toEqual([PAY]);
      }
    });

    it('a card that was never held is not told: refused at once, still being asked, or never entered', async () => {
      const never: readonly PaymentOptions[] = [
        { state: 'AUTH_FAILED' },
        { state: 'CREATED' },
        { state: 'AUTHORIZATION_PENDING', requests: ['WAITING'] },
      ];
      for (const body of never) {
        const { api } = byWork('CANCELLED', list, { [WO]: paymentBody(body) });
        expect((await load(api)).kind, body.state).toBe('inactive');
      }
    });

    it('a refusal tells nothing; a read that failed is never "no payment to show"', async () => {
      for (const operation of ['listWorkOrdersForServiceRequest', 'getPaymentStatus']) {
        for (const code of [403, 404]) {
          const { api } = byWork('CANCELLED', list, { [WO]: charged }, { [operation]: code });
          expect((await load(api)).kind, `${operation} ${String(code)}`).toBe('inactive');
        }
        const { api } = byWork('CANCELLED', list, { [WO]: charged }, { [operation]: 503 });
        const answer = await loadServicePayment(api, REQUEST, C);
        expect(answer !== 'pending' && !answer.ok, operation).toBe(true);
      }
    });
  });

  it('G-COM-005-16: an earlier payment of the same work that was charged is read beside the current one', async () => {
    const difference = { reason: 'OTHER_PAYMENT', authorized: 18550, owed: 18550 };
    const bodies: Record<string, unknown> = {
      [PAY]: paymentBody({ state: 'AUTHORIZED', holds: [18550] }),
      [OTHER]: paymentBody({ id: OTHER, state: 'CAPTURED', capture: 18550, difference }),
    };
    const reads = async (state: string, broken = false) => {
      const { api, calls } = fake({
        getServiceRequest: request(state),
        listWorkOrdersForServiceRequest: list,
        getPaymentStatus: statusBody({ state: 'AUTHORIZED', beside: [OTHER] }),
        getCurrentScope: scopeBody(),
      });
      const each = {
        call: (operation: string, input: { params: { paymentId: string } }) =>
          operation === 'getPayment'
            ? Promise.resolve({
                ok: true,
                data: broken ? bodies[PAY] : bodies[input.params.paymentId],
              })
            : (api.call as unknown as (o: string, i: unknown) => unknown)(operation, input),
      } as unknown as Pick<ApiClient, 'call'>;
      const answer = await loadServicePayment(each, REQUEST, C);
      if (answer === 'pending' || !answer.ok) throw new Error('not read');
      return { data: answer.data, calls };
    };
    const { data: now, calls } = await reads('ASSIGNED');
    if (now.kind !== 'payment') throw new Error(now.kind);
    expect(calls).toHaveLength(4);
    expect(now.payment?.id).toBe(PAY);
    expect(now.beside.map((p) => p.id)).toEqual([OTHER]);
    // the job ended meanwhile: both are still told, the charged one first
    const { data: ended } = await reads('CANCELLED');
    expect(ended.kind === 'ended' ? ended.past.map((p) => p.id) : ended.kind).toEqual([OTHER, PAY]);
    // never half of it
    expect((await reads('ASSIGNED', true)).data.kind).toBe('unreadable');
    expect((await reads('CANCELLED', true)).data.kind).toBe('unreadable');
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

describe('what the pages of the work say that the payment page waits for', () => {
  const asked = async (
    payment: Parameters<typeof statusBody>[0],
    scope: Parameters<typeof scopeBody>[0] = {},
    failing: Record<string, number> = {},
  ) => {
    const { api, calls } = fake(
      { getPaymentStatus: statusBody(payment), getCurrentScope: scopeBody(scope) },
      failing,
    );
    const answer = await loadPaymentAsk(api, WO, C);
    return {
      said: answer !== 'pending' && answer.ok ? answer.data : answer,
      calls: calls.map((call) => call.operation),
    };
  };

  it('a card, while a confirmed price has none; another one after a refusal', async () => {
    expect((await asked(null)).said).toBe('card');
    expect((await asked({ state: 'CREATED' })).said).toBe('card');
    expect((await asked({ state: 'AUTH_FAILED' })).said).toBe('another_card');
    // the payment page has nothing to authorize then
    expect((await asked(null, { priced: false })).said).toBe('none');
    expect((await asked(null, { current: false })).said).toBe('none');
    // a change waits for the answer: the server takes no card before it
    for (const payment of [null, { state: 'CREATED' }, { state: 'AUTH_FAILED' }]) {
      expect((await asked(payment, { changeWaits: true })).said).toBe('none');
    }
  });

  it('a new total, or a hold that ran out, only while the server lets the person ask', async () => {
    const held = (raise: string, reason?: string) =>
      asked({
        state: 'AUTHORIZED',
        raise,
        ...(reason === undefined
          ? {}
          : { newHold: { reason, standing: raise, both_holds_may_show: false } }),
      });
    expect(await held('NEEDED')).toEqual({ said: 'new_total', calls: ['getPaymentStatus'] });
    expect((await held('NOT_RAISED')).said).toBe('new_total');
    expect((await held('NEEDED', 'NEW_TOTAL')).said).toBe('new_total');
    expect((await held('NEEDED', 'HOLD_RAN_OUT')).said).toBe('hold_again');
    for (const raise of ['WAITING', 'CHECKING']) expect((await held(raise)).said).toBe('none');
  });

  it('nothing while a card is held, charged or awaited, or while an earlier charge stands beside', async () => {
    for (const state of ['AUTHORIZATION_PENDING', 'AUTHORIZED', 'CAPTURE_PENDING', 'CAPTURED']) {
      expect(await asked({ state }), state).toEqual({ said: 'none', calls: ['getPaymentStatus'] });
    }
    expect((await asked({ state: 'AUTH_FAILED', beside: [OTHER] })).said).toBe('none');
    // the job ended and its hold is being freed, or was
    for (const release of ['PENDING', 'RELEASED']) {
      for (const state of ['CREATED', 'AUTH_FAILED', 'AUTHORIZED']) {
        expect((await asked({ state, release, raise: null })).said).toBe('none');
      }
    }
  });

  it('the server takes no payment: `off` in place of each of them, and only then', async () => {
    const said = async (
      payment: Parameters<typeof statusBody>[0],
      available: boolean | undefined,
    ) => {
      const { api } = fake({
        getPaymentStatus: statusBody(payment, WO, available),
        getCurrentScope: scopeBody({}),
      });
      const answer = await loadPaymentAsk(api, WO, C);
      return answer !== 'pending' && answer.ok ? answer.data : answer;
    };
    const raise = { state: 'AUTHORIZED', raise: 'NEEDED' };
    for (const payment of [null, { state: 'CREATED' }, { state: 'AUTH_FAILED' }, raise]) {
      expect(await said(payment, false)).toBe('off');
      for (const available of [true, undefined])
        expect(await said(payment, available)).not.toBe('off');
    }
    expect(await said({ state: 'AUTHORIZED' }, false)).toBe('none');
  });

  it('the payment page reads the same word', async () => {
    for (const [available, off] of [
      [false, true],
      [true, undefined],
      [undefined, undefined],
    ] as const) {
      const { api } = fake({
        getServiceRequest: request('SCHEDULED'),
        listWorkOrdersForServiceRequest: list,
        getPaymentStatus: statusBody(null, WO, available),
        getCurrentScope: scopeBody({}),
      });
      const answer = await loadServicePayment(api, REQUEST, C);
      expect(answer).toMatchObject({ ok: true, data: { kind: 'payment' } });
      if (answer === 'pending' || !answer.ok || answer.data.kind !== 'payment') return;
      expect(answer.data.paymentOff).toBe(off);
    }
  });

  it('after the work ended: one read says whether this reader is refused, and nothing is asked for', async () => {
    const reader = async (status: Record<string, number> = {}) => {
      const { api, calls } = fake({ getPaymentStatus: statusBody(null) }, status);
      const answer = await loadPaymentReader(api, WO, C);
      expect(calls.map((call) => call.operation)).toEqual(['getPaymentStatus']);
      return answer !== 'pending' && answer.ok ? answer.data : answer;
    };
    expect(await reader()).toBe('none');
    for (const code of [403, 404]) expect(await reader({ getPaymentStatus: code })).toBe('refused');
    expect(await reader({ getPaymentStatus: 500 })).toBe('none');
    expect(await reader({ getPaymentStatus: 401 })).toMatchObject({ ok: false });
  });

  it('a reader who does not pay is refused by the first read; a failed read asks for nothing', async () => {
    for (const code of [403, 404]) {
      expect(await asked(null, {}, { getPaymentStatus: code })).toEqual({
        said: 'refused',
        calls: ['getPaymentStatus'],
      });
    }
    expect((await asked(null, {}, { getPaymentStatus: 500 })).said).toBe('none');
    expect((await asked(null, {}, { getCurrentScope: 500 })).said).toBe('none');
    // an ended session is the screen's own sign-in, never read as "nothing"
    expect((await asked(null, {}, { getPaymentStatus: 401 })).said).toMatchObject({ ok: false });
  });
});
