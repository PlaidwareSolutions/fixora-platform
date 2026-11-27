import type { ApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { N1, REC, REQ, inboxItem, inboxPage } from './fixtures.test-support';
import { recordTarget } from './links';
import { loadInboxPage, loadUnreadCount, resolveTarget } from './load';

const C = '99999999-9999-4999-8999-999999999999';

/** A fake client that answers by operation and records every call with its input. */
function fake(answers: Record<string, unknown>, status: Record<string, number> = {}) {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      calls.push({ operation, input });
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

describe('FIX-HO-017 D-8: the inbox pages', () => {
  it('page one is one listNotifications with no after and no limit', async () => {
    const { api, calls } = fake({ listNotifications: inboxPage([inboxItem(N1)], N1) });
    const answer = await loadInboxPage(api, null, C);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.operation).toBe('listNotifications');
    expect(calls[0]?.input.query).toEqual({});
    expect(answer).toMatchObject({ ok: true, data: { kind: 'page', page: { nextAfter: N1 } } });
  });

  it('an older page sends exactly the next_after it was given', async () => {
    const { api, calls } = fake({ listNotifications: inboxPage([]) });
    await loadInboxPage(api, N1, C);
    expect(calls[0]?.input.query).toEqual({ after: N1 });
  });

  it('a failed read is returned as it is', async () => {
    const { api } = fake({}, { listNotifications: 403 });
    expect(await loadInboxPage(api, null, C)).toMatchObject({ ok: false });
  });
});

describe('FIX-HO-017 D-7: the badge read', () => {
  it('is one getUnreadNotificationCount; a failure or an unreadable answer is no number', async () => {
    const ok = fake({ getUnreadNotificationCount: { unread_count: 4 } });
    expect(await loadUnreadCount(ok.api, C)).toBe(4);
    expect(ok.calls.map((c) => c.operation)).toEqual(['getUnreadNotificationCount']);
    expect(await loadUnreadCount(fake({}, { getUnreadNotificationCount: 503 }).api, C)).toBe(
      undefined,
    );
    expect(
      await loadUnreadCount(fake({ getUnreadNotificationCount: { unread_count: -2 } }).api, C),
    ).toBe(undefined);
  });
});

describe('FIX-HO-017 D-5: where Open goes', () => {
  it('a direct route makes no call', async () => {
    const { api, calls } = fake({});
    expect(await resolveTarget(api, recordTarget({ type: 'SERVICE_REQUEST', id: REQ }), C)).toEqual(
      { ok: true, data: `/diagnose/request?request=${REQ}` },
    );
    expect(calls).toHaveLength(0);
  });

  it('a work order is read once for its request, then the request page', async () => {
    const { api, calls } = fake({
      getWorkOrder: { id: REC, service_request_id: REQ, state: 'COMPLETED', version: 1 },
    });
    expect(await resolveTarget(api, recordTarget({ type: 'WORK_ORDER', id: REC }), C)).toEqual({
      ok: true,
      data: `/diagnose/request?request=${REQ}`,
    });
    expect(calls.map((c) => [c.operation, c.input.params])).toEqual([
      ['getWorkOrder', { workOrderId: REC }],
    ]);
  });

  it('an appointment is read once for its request', async () => {
    const { api, calls } = fake({ getAppointment: { id: REC, service_request_id: REQ } });
    expect(await resolveTarget(api, recordTarget({ type: 'APPOINTMENT', id: REC }), C)).toEqual({
      ok: true,
      data: `/diagnose/request?request=${REQ}`,
    });
    expect(calls.map((c) => [c.operation, c.input.params])).toEqual([
      ['getAppointment', { appointmentId: REC }],
    ]);
  });

  it('an answer about another record, or with no readable request, goes nowhere', async () => {
    const other = fake({ getWorkOrder: { id: N1, service_request_id: REQ } });
    expect(await resolveTarget(other.api, { kind: 'work_order', id: REC }, C)).toEqual({
      ok: true,
      data: undefined,
    });
    const none = fake({ getWorkOrder: { id: REC, service_request_id: 'x' } });
    expect(await resolveTarget(none.api, { kind: 'work_order', id: REC }, C)).toEqual({
      ok: true,
      data: undefined,
    });
  });

  it('a refused read is returned as the failure it is', async () => {
    const { api } = fake({}, { getWorkOrder: 403 });
    expect(await resolveTarget(api, { kind: 'work_order', id: REC }, C)).toMatchObject({
      ok: false,
      failure: { status: 403 },
    });
  });
});
