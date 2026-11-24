import type { ApiFailure, ApiResult, AppointmentCommandResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type ActionIntent, createActionIntentStore } from './action-intents';
import {
  VISIT_TIME_OPERATIONS,
  candidateRanges,
  loadOwnAvailability,
  proposeVisit,
  resolvesSchedule,
  sendSchedule,
  settleSchedule,
} from './visit-time';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const at = (iso: string) => Date.parse(iso);
const w = (startsAt: string, endsAt: string) => ({ startsAt, endsAt });

const failure = (status: number, code: string, details = {}): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details,
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const ok = <T>(data: T, status = 200): ApiResult<T> => ({
  ok: true,
  status,
  data,
  replayed: false,
  correlationId: 'c',
});
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(queue.shift());
      },
    } as never,
  };
}
const session = { withRenewal: <T>(run: () => Promise<T>) => run() } as never;
const confirmed: AppointmentCommandResponse = {
  appointment: {
    id: 'p1',
    service_request_id: REQUEST,
    state: 'CONFIRMED',
    window_starts_at: '2030-01-05T15:00:00Z',
    window_ends_at: '2030-01-05T17:00:00Z',
    version: 2,
  },
};

describe('candidate ranges (FIX-TECH-020 D-6)', () => {
  const now = at('2030-01-01T00:00:00Z');

  it('are the meetings of a homeowner window with an availability window, in time order', () => {
    const ranges = candidateRanges(
      [
        w('2030-01-06T14:00:00Z', '2030-01-06T18:00:00Z'),
        w('2030-01-05T14:00:00Z', '2030-01-05T18:00:00Z'),
      ],
      [w('2030-01-05T16:00:00Z', '2030-01-06T15:00:00Z')],
      now,
    );
    expect(ranges).toEqual([
      w('2030-01-05T16:00:00.000Z', '2030-01-05T18:00:00.000Z'),
      w('2030-01-06T14:00:00.000Z', '2030-01-06T15:00:00.000Z'),
    ]);
  });

  it('are never merged across two availability windows, and duplicates appear once', () => {
    const ranges = candidateRanges(
      [w('2030-01-05T14:00:00Z', '2030-01-05T18:00:00Z')],
      [
        w('2030-01-05T14:00:00Z', '2030-01-05T16:00:00Z'),
        w('2030-01-05T16:00:00Z', '2030-01-05T18:00:00Z'),
        w('2030-01-05T14:00:00Z', '2030-01-05T16:00:00Z'),
      ],
      now,
    );
    expect(ranges).toHaveLength(2);
    expect(ranges[0]?.endsAt).toBe('2030-01-05T16:00:00.000Z');
    expect(ranges[1]?.startsAt).toBe('2030-01-05T16:00:00.000Z');
  });

  it('drop a window that does not meet, a touching one, an unreadable one and one already ended', () => {
    expect(
      candidateRanges(
        [
          w('2030-01-05T14:00:00Z', '2030-01-05T16:00:00Z'),
          w('not a time', '2030-01-05T16:00:00Z'),
          w('2029-12-30T10:00:00Z', '2029-12-30T12:00:00Z'),
        ],
        [
          w('2030-01-05T16:00:00Z', '2030-01-05T20:00:00Z'),
          w('2029-12-29T00:00:00Z', '2029-12-31T00:00:00Z'),
        ],
        now,
      ),
    ).toEqual([]);
  });

  it('keep a range that has started but not ended (the server judges the start)', () => {
    expect(
      candidateRanges(
        [w('2029-12-31T22:00:00Z', '2030-01-01T04:00:00Z')],
        [w('2029-12-31T00:00:00Z', '2030-01-02T00:00:00Z')],
        now,
      ),
    ).toHaveLength(1);
  });

  it('use no length, lead time or horizon: a one-minute meeting fourteen months out is offered', () => {
    expect(
      candidateRanges(
        [w('2031-03-05T14:00:00Z', '2031-03-05T14:01:00Z')],
        [w('2031-03-05T00:00:00Z', '2031-03-06T00:00:00Z')],
        now,
      ),
    ).toHaveLength(1);
  });
});

describe('the typed window (structure only)', () => {
  const range = w('2030-01-05T14:00:00.000Z', '2030-01-05T18:00:00.000Z');
  it('is the body when both ends are real minutes inside the chosen range and in order', () => {
    expect(proposeVisit(range, '2030-01-05T14:30', '2030-01-05T16:30')).toEqual({
      ok: true,
      payload: { starts_at: '2030-01-05T14:30:00.000Z', ends_at: '2030-01-05T16:30:00.000Z' },
    });
    // the length is the server's: any ordered window inside the range goes
    expect(proposeVisit(range, '2030-01-05T14:00', '2030-01-05T14:05').ok).toBe(true);
    expect(proposeVisit(range, '2030-01-05T14:00', '2030-01-05T18:00').ok).toBe(true);
  });
  it.each([
    ['no range chosen', undefined, '2030-01-05T14:30', '2030-01-05T16:30', 'range'],
    ['no start', range, '', '2030-01-05T16:30', 'start'],
    ['February 30', range, '2030-02-30T14:30', '2030-01-05T16:30', 'start'],
    ['no end', range, '2030-01-05T14:30', 'x', 'end'],
    ['end before start', range, '2030-01-05T16:30', '2030-01-05T14:30', 'order'],
    ['equal ends', range, '2030-01-05T16:30', '2030-01-05T16:30', 'order'],
    ['start before the range', range, '2030-01-05T13:59', '2030-01-05T15:00', 'outside'],
    ['end after the range', range, '2030-01-05T17:00', '2030-01-05T18:01', 'outside'],
  ])('%s', (_name, r, start, end, problem) => {
    expect(proposeVisit(r, start, end)).toEqual({ ok: false, problem });
  });
});

describe("the technician's own availability (FIX-SUP-006 self routes, D-7)", () => {
  const membership = (id: string) => ({
    organization_membership_id: `m-${id}`,
    organization_id: id,
    started_at: '2026-11-01T00:00:00Z',
    role_keys: [],
  });
  const tech = (id: string, contractorId: string) => ({
    id,
    contractor_id: contractorId,
    status: 'ACTIVE',
    status_changed_at: '2026-11-02T00:00:00Z',
    version: 1,
    service_profile_approved: true,
  });
  const held = (id: string, windows: { starts_at: string; ends_at: string }[]) =>
    ok({ technician_id: id, version: 1, windows });
  const memberships = (...ids: string[]) => ok({ user_id: 'u', memberships: ids.map(membership) });
  const company = ok({ id: 'c', legal_name: 'Acme', version: 1 });

  it('reads the self route of every record and returns the union', async () => {
    const { api, seen } = scripted(
      memberships('c1', 'c2'),
      ok(tech('t1', 'c1')),
      company,
      ok(tech('t2', 'c2')),
      company,
      held('t1', [{ starts_at: '2030-01-05T14:00:00Z', ends_at: '2030-01-05T18:00:00Z' }]),
      held('t2', [{ starts_at: '2030-01-06T14:00:00Z', ends_at: '2030-01-06T18:00:00Z' }]),
    );
    const answer = await loadOwnAvailability(api, 'c');
    expect(answer.ok && answer.data).toEqual({
      kind: 'windows',
      records: 2,
      windows: [
        { startsAt: '2030-01-05T14:00:00Z', endsAt: '2030-01-05T18:00:00Z' },
        { startsAt: '2030-01-06T14:00:00Z', endsAt: '2030-01-06T18:00:00Z' },
      ],
    });
    // only the self routes, never the administrator ones
    expect(
      seen.filter((s) => s.operation.includes('Availability')).map((s) => s.operation),
    ).toEqual(['getMyAvailability', 'getMyAvailability']);
  });

  it('a refused (closed) record is skipped; no record answering is "none"', async () => {
    const one = await loadOwnAvailability(
      scripted(memberships('c1'), ok(tech('t1', 'c1')), company, failure(403, 'AUTH_FORBIDDEN'))
        .api,
      'c',
    );
    expect(one.ok && one.data).toEqual({ kind: 'none' });
    const none = await loadOwnAvailability(
      scripted(memberships('c1'), failure(404, 'SUPPLY_TECHNICIAN_NOT_FOUND')).api,
      'c',
    );
    expect(none.ok && none.data).toEqual({ kind: 'none' });
  });

  it('an outage is the answer, never a partial union', async () => {
    const answer = await loadOwnAvailability(
      scripted(
        memberships('c1', 'c2'),
        ok(tech('t1', 'c1')),
        company,
        ok(tech('t2', 'c2')),
        company,
        held('t1', []),
        failure(503, 'DATABASE_UNAVAILABLE'),
      ).api,
      'c',
    );
    expect(answer.ok).toBe(false);
  });
});

describe('the send (D-8): one key per intent, reused unchanged on every retry', () => {
  const store = createActionIntentStore(undefined);
  const begun = store.begin(REQUEST, 'schedule', {
    starts_at: '2030-01-05T15:00:00.000Z',
    ends_at: '2030-01-05T17:00:00.000Z',
  });
  const intent = (begun as { intent: ActionIntent }).intent;

  it('calls scheduleAppointment with the stored body and key; a retried outage keeps the key', async () => {
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok(confirmed, 201),
    );
    const outcome = await sendSchedule(api, session, REQUEST, intent, {
      sleep: () => Promise.resolve(),
    });
    expect(outcome.ok).toBe(true);
    expect(VISIT_TIME_OPERATIONS).toEqual(['scheduleAppointment']);
    expect(seen.map((s) => s.operation)).toEqual(['scheduleAppointment', 'scheduleAppointment']);
    for (const call of seen) {
      expect(call.input).toMatchObject({
        params: { requestId: REQUEST },
        body: { starts_at: '2030-01-05T15:00:00.000Z', ends_at: '2030-01-05T17:00:00.000Z' },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      });
    }
  });

  it('a double tap begins the same intent (one key), a different window is blocked', () => {
    const again = store.begin(REQUEST, 'schedule', { ...intent.payload });
    expect(again).toEqual({ kind: 'intent', intent });
    expect(
      store.begin(REQUEST, 'schedule', { starts_at: '2030-01-05T16:00:00.000Z', ends_at: 'x' })
        .kind,
    ).toBe('blocked');
  });
});

describe('the settle table (plan section 3): every refusal by its code', () => {
  const settle = async (answer: ApiResult<unknown>) => {
    const store = createActionIntentStore(undefined);
    const begun = store.begin(REQUEST, 'schedule', { starts_at: 'a', ends_at: 'b' });
    const outcome = await sendSchedule(
      scripted(answer, answer, answer).api,
      session,
      REQUEST,
      (begun as { intent: ActionIntent }).intent,
      { sleep: () => Promise.resolve() },
    );
    return settleSchedule(outcome);
  };

  it('201 is the confirmed appointment', async () => {
    const settled = await settle(ok(confirmed, 201));
    expect(settled.kind).toBe('scheduled');
    expect(settled.kind === 'scheduled' && settled.appointment.id).toBe('p1');
    expect(resolvesSchedule(settled)).toBe(true);
  });

  it.each([
    ['LENGTH', 'window_length'],
    ['IN_THE_PAST', 'window_past'],
    ['OUTSIDE_HOMEOWNER_WINDOWS', 'window_outside_homeowner'],
    ['OUTSIDE_TECHNICIAN_AVAILABILITY', 'window_outside_availability'],
    // a reason the technician's choice cannot cause, an unknown one, a prototype key, none
    ['TOO_FAR', 'window_invalid'],
    ['SOMETHING_NEW', 'window_invalid'],
    ['__proto__', 'window_invalid'],
    [undefined, 'window_invalid'],
  ])('the window refusal with reason %s reads %s', async (reason, kind) => {
    const settled = await settle(
      failure(
        422,
        'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
        reason === undefined ? {} : { reason },
      ),
    );
    expect(settled).toEqual({ kind });
    expect(resolvesSchedule(settled)).toBe(true);
  });

  it.each([
    [409, 'FULFILLMENT_APPOINTMENT_OVERLAP', 'overlap'],
    [422, 'FULFILLMENT_NOT_ELIGIBLE', 'not_eligible'],
    [422, 'FULFILLMENT_ELIGIBILITY_STALE', 'eligibility_unconfirmed'],
    [422, 'FULFILLMENT_ELIGIBILITY_UNDETERMINED', 'eligibility_unconfirmed'],
    [422, 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE', 'policy_absent'],
    [409, 'FULFILLMENT_INVALID_STATE_TRANSITION', 'changed'],
    [409, 'FULFILLMENT_PRECONDITION_NOT_MET', 'changed'],
    [409, 'VERSION_CONFLICT', 'changed'],
    [409, 'FULFILLMENT_WRITE_CONFLICT', 'changed'],
    [403, 'FULFILLMENT_ACTOR_NOT_PERMITTED', 'forbidden'],
    [403, 'AUTH_FORBIDDEN', 'forbidden'],
    [404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND', 'forbidden'],
    [400, 'FULFILLMENT_REQUEST_INVALID', 'invalid'],
  ])('%i %s reads %s and resolves the key', async (status, code, kind) => {
    const settled = await settle(failure(status, code));
    expect(settled).toEqual({ kind });
    expect(resolvesSchedule(settled)).toBe(true);
  });

  it.each([
    [503, 'FULFILLMENT_POLICY_UNAVAILABLE'],
    [503, 'FULFILLMENT_PORT_UNAVAILABLE'],
    [503, 'DATABASE_UNAVAILABLE'],
    [409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'],
    [401, 'AUTH_CREDENTIAL_EXPIRED'],
    [500, 'INTERNAL_UNEXPECTED'],
  ])('%i %s is no answer: not final, the key is kept', async (status, code) => {
    const settled = await settle(failure(status, code));
    expect(settled).toEqual({ kind: 'unconfirmed' });
    expect(resolvesSchedule(settled)).toBe(false);
  });

  it('a lost connection is no answer; a reused key is a failure with its reference', async () => {
    expect(await settle({ ok: false, failure: { kind: 'network', correlationId: 'x' } })).toEqual({
      kind: 'unconfirmed',
    });
    expect(await settle(failure(409, 'IDEMPOTENCY_KEY_REUSED'))).toEqual({
      kind: 'failed',
      state: 'key_reused',
      reference: 'ref-1',
    });
  });
});
