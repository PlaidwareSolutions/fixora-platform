import type { ApiFailure, ApiResult, AppointmentCommandResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type ActionIntent, createActionIntentStore } from './action-intents';
import {
  VISIT_TIME_OPERATIONS,
  candidateRanges,
  loadOwnAvailability,
  START_STEP_MINUTES,
  isWindowRefusal,
  offerStarts,
  stillAhead,
  refusalIsForTheJob,
  sentMinutesOf,
  windowFor,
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
const session = {
  withRenewal: <T>(run: () => Promise<T>) => run(),
  // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
  current: () => true,
} as never;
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

describe('the offered starts (lead ruling items 1 and 3)', () => {
  const now = at('2030-01-01T00:00:00Z');
  const home = [w('2030-01-05T14:00:00Z', '2030-01-05T18:00:00Z')];
  const open = [w('2030-01-04T00:00:00Z', '2030-01-06T00:00:00Z')];

  it('every step from the start of the meeting while the whole arrival window fits', () => {
    const offer = offerStarts(home, open, 120, now);
    expect(START_STEP_MINUTES).toBe(30);
    expect(offer.kind === 'starts' && offer.starts.map((s) => new Date(s).toISOString())).toEqual([
      '2030-01-05T14:00:00.000Z',
      '2030-01-05T14:30:00.000Z',
      '2030-01-05T15:00:00.000Z',
      '2030-01-05T15:30:00.000Z',
      '2030-01-05T16:00:00.000Z',
    ]);
  });

  it('uses the stated length, never a constant: a 90-minute length fits one more start', () => {
    const offer = offerStarts(home, open, 90, now);
    expect(offer.kind === 'starts' && offer.starts.length).toBe(6);
  });

  it('a meeting that starts off the step offers the next step; nothing before now (device clock)', () => {
    const offer = offerStarts(
      [w('2030-01-05T14:10:00Z', '2030-01-05T18:00:00Z')],
      open,
      120,
      at('2030-01-05T14:45:00Z'),
    );
    // review m4: its latest fitting start is offered too; "now" itself never is (next test)
    expect(offer.kind === 'starts' && offer.starts.map((s) => new Date(s).toISOString())).toEqual([
      '2030-01-05T15:00:00.000Z',
      '2030-01-05T15:30:00.000Z',
      '2030-01-05T16:00:00.000Z',
    ]);
  });

  it('a window already open starts at the next half-hour mark, never at the present moment', () => {
    const first = (now: string) => {
      const offer = offerStarts(home, open, 120, at(now));
      return offer.kind === 'starts' ? new Date(offer.starts[0] ?? 0).toISOString() : offer.kind;
    };
    expect(first('2030-01-05T14:43:29.829Z')).toBe('2030-01-05T15:00:00.000Z');
    // exactly on a mark: that start is past by the time it is sent
    expect(first('2030-01-05T14:30:00.000Z')).toBe('2030-01-05T15:00:00.000Z');
    // no later start fits any more
    expect(first('2030-01-05T16:00:00.001Z')).toBe('no_fit');
  });

  it('review m4: a meeting off the step marks that holds exactly one window offers it, never no_fit', () => {
    const offer = offerStarts([w('2030-01-05T14:10:00Z', '2030-01-05T16:10:00Z')], open, 120, now);
    expect(offer.kind === 'starts' && offer.starts.map((s) => new Date(s).toISOString())).toEqual([
      '2030-01-05T14:10:00.000Z',
    ]);
    const late = offerStarts([w('2030-01-05T14:10:00Z', '2030-01-05T16:50:00Z')], open, 120, now);
    expect(late.kind === 'starts' && late.starts.map((s) => new Date(s).toISOString())).toEqual([
      '2030-01-05T14:10:00.000Z',
      '2030-01-05T14:30:00.000Z',
      '2030-01-05T14:50:00.000Z',
    ]);
  });

  it('review m5: starts whose window overlaps one of my live appointments are hidden; all hidden is all_busy', () => {
    const busy = [{ startsAt: '2030-01-05T16:00:00Z', endsAt: '2030-01-05T18:00:00Z' }];
    const offer = offerStarts(home, open, 120, now, busy);
    expect(offer.kind === 'starts' && offer.starts.map((s) => new Date(s).toISOString())).toEqual([
      '2030-01-05T14:00:00.000Z',
    ]);
    const all = [{ startsAt: '2030-01-05T13:00:00Z', endsAt: '2030-01-05T19:00:00Z' }];
    expect(offerStarts(home, open, 120, now, all).kind).toBe('all_busy');
  });

  const isoOf = (offer: ReturnType<typeof offerStarts>): readonly string[] =>
    offer.kind === 'starts'
      ? offer.starts.map((s) => new Date(s).toISOString().slice(11, 16))
      : [offer.kind];

  it('near the end of an open window the starts that still fit are offered, not lost to the next mark', () => {
    const window = [w('2030-01-05T14:00:00Z', '2030-01-05T16:20:00Z')];
    const from = (time: string) => isoOf(offerStarts(window, open, 120, at(time)));
    expect(from('2030-01-05T14:05:00Z')).toEqual(['14:10', '14:15', '14:20']);
    expect(from('2030-01-05T14:18:30Z')).toEqual(['14:20']);
    // whole minutes, and nothing at or before now
    expect(from('2030-01-05T14:19:59.999Z')).toEqual(['14:20']);
    expect(from('2030-01-05T14:20:00Z')).toEqual(['no_fit']);
    const odd = [w('2030-01-05T14:00:00Z', '2030-01-05T16:23:40Z')];
    expect(isoOf(offerStarts(odd, open, 120, at('2030-01-05T14:21:10Z')))).toEqual([
      '14:22',
      '14:23',
    ]);
  });

  it('a gap between two appointments is offered from its own first minute', () => {
    const day = [w('2030-01-05T10:00:00Z', '2030-01-05T15:00:00Z')];
    const busy = [
      w('2030-01-05T09:10:00Z', '2030-01-05T11:10:00Z'),
      w('2030-01-05T13:10:00Z', '2030-01-05T15:10:00Z'),
    ];
    // the gap holds exactly one window, touching the visit before it and the one after it
    expect(isoOf(offerStarts(day, day, 120, now, busy))).toEqual(['11:10']);
    expect(isoOf(offerStarts(day, day, 90, now, busy))).toEqual(['11:10', '11:30', '11:40']);
    expect(isoOf(offerStarts(day, day, 121, now, busy))).toEqual(['all_busy']);
    // the order of the appointments and their overlap with each other change nothing
    const more = [...busy, w('2030-01-05T10:30:00Z', '2030-01-05T11:00:00Z')].reverse();
    expect(isoOf(offerStarts(day, day, 120, now, more))).toEqual(['11:10']);
  });

  it('appointments that touch leave nothing between them; one that covers everything is all_busy', () => {
    const day = [w('2030-01-05T10:00:00Z', '2030-01-05T14:00:00Z')];
    const touching = [
      w('2030-01-05T10:00:00Z', '2030-01-05T12:00:00Z'),
      w('2030-01-05T12:00:00Z', '2030-01-05T14:00:00Z'),
    ];
    expect(isoOf(offerStarts(day, day, 60, now, touching))).toEqual(['all_busy']);
    expect(isoOf(offerStarts(day, day, 60, now, touching.slice(0, 1)))).toEqual([
      '12:00',
      '12:30',
      '13:00',
    ]);
    const cover = [w('2030-01-05T00:00:00Z', '2030-01-06T00:00:00Z')];
    expect(isoOf(offerStarts(day, day, 60, now, cover))).toEqual(['all_busy']);
    // too short even without the appointment: that is the reason, not the appointment
    expect(isoOf(offerStarts(day, day, 300, now, cover))).toEqual(['no_fit']);
  });

  it('every offered start fits one meeting, is ahead of now, is a whole minute and clashes with nothing', () => {
    const home2 = [
      w('2030-01-05T10:07:20Z', '2030-01-05T14:41:00Z'),
      w('2030-01-05T13:00:00Z', '2030-01-05T18:13:00Z'),
    ];
    const own = [
      w('2030-01-05T09:00:00Z', '2030-01-05T13:33:00Z'),
      w('2030-01-05T13:33:00Z', '2030-01-05T20:00:00Z'),
    ];
    const busy = [w('2030-01-05T11:17:00Z', '2030-01-05T11:49:00Z')];
    const length = 45 * 60_000;
    const ranges = candidateRanges(home2, own, now);
    for (let minute = 0; minute < 520; minute += 7) {
      const clock = at('2030-01-05T09:30:11Z') + minute * 60_000;
      const offer = offerStarts(home2, own, 45, clock, busy);
      const valid = (s: number) =>
        s > clock &&
        ranges.some((r) => at(r.startsAt) <= s && s + length <= at(r.endsAt)) &&
        !busy.some((b) => s < at(b.endsAt) && at(b.startsAt) < s + length);
      const starts = offer.kind === 'starts' ? offer.starts : [];
      expect(starts.filter((s) => !valid(s) || s % 60_000 !== 0)).toEqual([]);
      // when some minute is valid, something is offered
      let any = false;
      for (let s = at('2030-01-05T09:00:00Z'); s < at('2030-01-05T19:00:00Z'); s += 60_000) {
        any ||= valid(s);
      }
      expect(starts.length > 0, new Date(clock).toISOString()).toBe(any);
    }
  });

  it('a start passes while the page is open', () => {
    const starts = [at('2030-01-05T14:00:00Z'), at('2030-01-05T14:30:00Z')];
    expect(stillAhead(starts, at('2030-01-05T13:59:59Z'))).toEqual(starts);
    expect(stillAhead(starts, at('2030-01-05T14:00:00Z'))).toEqual(starts.slice(1));
    expect(stillAhead(starts, at('2030-01-05T15:00:00Z'))).toEqual([]);
  });

  it('review M1: a refusal no other start can cure', () => {
    const sent = { starts_at: '2030-01-05T15:00:00.000Z', ends_at: '2030-01-05T17:00:00.000Z' };
    expect(sentMinutesOf(sent)).toBe(120);
    expect(refusalIsForTheJob({ kind: 'window_rules_sooner' }, 120, 120)).toBe(true);
    expect(refusalIsForTheJob({ kind: 'window_rules_later' }, 120, 120)).toBe(true);
    expect(refusalIsForTheJob({ kind: 'window_length' }, 120, 120)).toBe(true);
    // a stale or tampered length: another choice (with the length read again) can cure it
    expect(refusalIsForTheJob({ kind: 'window_length' }, 60, 120)).toBe(false);
    expect(refusalIsForTheJob({ kind: 'window_length' }, 120, null)).toBe(false);
    for (const kind of ['window_past', 'window_outside_homeowner', 'overlap'] as const) {
      expect(refusalIsForTheJob({ kind }, 120, 120)).toBe(false);
    }
  });

  it('names the empty side: no homeowner time left, no overlap, overlap too short', () => {
    expect(offerStarts(home, open, 120, at('2030-01-05T18:00:00Z')).kind).toBe('no_homeowner_time');
    expect(offerStarts([], open, 120, now).kind).toBe('no_homeowner_time');
    expect(
      offerStarts(home, [w('2030-01-06T14:00:00Z', '2030-01-06T18:00:00Z')], 120, now).kind,
    ).toBe('no_overlap');
    expect(
      offerStarts(home, [w('2030-01-05T14:00:00Z', '2030-01-05T15:30:00Z')], 120, now).kind,
    ).toBe('no_fit');
  });

  it('the body: the end is the start plus the stated length', () => {
    expect(windowFor(at('2030-01-05T15:00:00Z'), 120)).toEqual({
      starts_at: '2030-01-05T15:00:00.000Z',
      ends_at: '2030-01-05T17:00:00.000Z',
    });
    // the stated length, whatever it is
    expect(windowFor(at('2030-01-05T15:00:00Z'), 90).ends_at).toBe('2030-01-05T16:30:00.000Z');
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
      skipped: 0,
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

  it('a refused (closed) record is skipped and counted; no record answering is "none"', async () => {
    const counted = await loadOwnAvailability(
      scripted(
        memberships('c1', 'c2'),
        ok(tech('t1', 'c1')),
        company,
        ok(tech('t2', 'c2')),
        company,
        failure(403, 'AUTH_FORBIDDEN'),
        held('t2', []),
      ).api,
      'c',
    );
    expect(counted.ok && counted.data).toEqual({
      kind: 'windows',
      windows: [],
      records: 1,
      skipped: 1,
    });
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
  const begun = store.begin(REQUEST, 'user-a', 'schedule', {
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
    const again = store.begin(REQUEST, 'user-a', 'schedule', { ...intent.payload });
    expect(again).toEqual({ kind: 'intent', intent });
    expect(
      store.begin(REQUEST, 'user-a', 'schedule', {
        starts_at: '2030-01-05T16:00:00.000Z',
        ends_at: 'x',
      }).kind,
    ).toBe('blocked');
  });
});

describe('the settle table (plan section 3): every refusal by its code', () => {
  const settle = async (answer: ApiResult<unknown>) => {
    const store = createActionIntentStore(undefined);
    const begun = store.begin(REQUEST, 'user-a', 'schedule', { starts_at: 'a', ends_at: 'b' });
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
    // the policy's two reasons about the homeowner's stored times have their own words (review 4)
    ['TOO_SOON', 'window_rules_sooner'],
    ['TOO_FAR', 'window_rules_later'],
    // an unknown reason, a prototype key, none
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
    // review 4: every window refusal returns the person to the choice
    expect(isWindowRefusal(settled)).toBe(true);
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
    [429, 'RATE_LIMITED'],
    [401, 'AUTH_CREDENTIAL_EXPIRED'],
  ])(
    'review 5d: %i %s is a definite "not taken": not set, the key is kept',
    async (status, code) => {
      const settled = await settle(failure(status, code));
      expect(settled).toEqual({ kind: 'not_delivered' });
      expect(resolvesSchedule(settled)).toBe(false);
    },
  );

  it.each([
    [409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'],
    [500, 'INTERNAL_UNEXPECTED'],
    // a commit the database could not report: unknown, whatever its status says
    [503, 'DATABASE_COMMIT_UNKNOWN'],
  ])('%i %s is no answer: not final, the key is kept', async (status, code) => {
    const settled = await settle(failure(status, code));
    expect(settled).toEqual({ kind: 'unconfirmed' });
    expect(resolvesSchedule(settled)).toBe(false);
  });

  it('a lost connection and a timeout are no answer; a reused key is a failure with its reference', async () => {
    expect(await settle({ ok: false, failure: { kind: 'network', correlationId: 'x' } })).toEqual({
      kind: 'unconfirmed',
    });
    expect(await settle({ ok: false, failure: { kind: 'timeout', correlationId: 'x' } })).toEqual({
      kind: 'unconfirmed',
    });
    expect(await settle(failure(409, 'IDEMPOTENCY_KEY_REUSED'))).toEqual({
      kind: 'failed',
      state: 'key_reused',
      reference: 'ref-1',
    });
  });
});
