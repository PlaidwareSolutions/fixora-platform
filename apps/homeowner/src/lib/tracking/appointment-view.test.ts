import { describe, expect, it } from 'vitest';

import {
  NO_ALLOWANCE,
  appointmentOutcomeOf,
  canChange,
  isUnderway,
  readAllowance,
  readAppointment,
} from './appointment-view';

const REQ = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const W = { starts_at: '2030-03-01T15:00:00.000Z', ends_at: '2030-03-01T17:00:00.000Z' };
const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: APPT,
  service_request_id: REQ,
  state: 'SCHEDULED',
  window_starts_at: W.starts_at,
  window_ends_at: W.ends_at,
  version: 2,
  ...over,
});
const ALLOWED = {
  reschedule: { windows: [W] },
  cancel: { reason_codes: ['NO_LONGER_NEEDED', 'OTHER'] },
};

describe('the appointment state table (FIX-HO-009 D4)', () => {
  it.each([
    ['UNSCHEDULED', 'unscheduled'],
    ['SCHEDULED', 'scheduled'],
    ['CONFIRMED', 'scheduled'],
    ['EN_ROUTE', 'enroute'],
    ['ARRIVED', 'arrived'],
    ['RESCHEDULED', 'replaced'],
    ['CANCELLED', 'cancelled'],
    ['NO_SHOW', 'closed'],
  ])('%s is %s', (state, outcome) => {
    expect(appointmentOutcomeOf(state)).toBe(outcome);
  });
  it('an unknown or inherited state is neutral', () => {
    for (const s of [
      'NEW',
      '',
      'scheduled',
      'toString',
      '__proto__',
      'constructor',
      3,
      null,
      undefined,
    ])
      expect(appointmentOutcomeOf(s)).toBe('neutral');
  });
  it('only a scheduled appointment can be changed', () => {
    expect(canChange('scheduled')).toBe(true);
    for (const o of [
      'unscheduled',
      'enroute',
      'arrived',
      'replaced',
      'cancelled',
      'closed',
      'neutral',
    ] as const)
      expect(canChange(o)).toBe(false);
  });
});

describe('FIX-HO-010: the progress claim comes from the state alone', () => {
  it('only EN_ROUTE and ARRIVED, exact and case-sensitive, claim progress', () => {
    for (const s of [
      'en_route',
      'EnRoute',
      'EN-ROUTE',
      ' EN_ROUTE',
      'ARRIVED ',
      'arrived',
      'ON_THE_WAY',
      'IN_PROGRESS',
    ])
      expect(isUnderway(appointmentOutcomeOf(s)), s).toBe(false);
    expect(isUnderway('enroute')).toBe(true);
    expect(isUnderway('arrived')).toBe(true);
    for (const o of [
      'unscheduled',
      'scheduled',
      'replaced',
      'cancelled',
      'closed',
      'neutral',
    ] as const)
      expect(isUnderway(o)).toBe(false);
  });
  it('a started window, a listed action or any other field never makes a claim', () => {
    const past = {
      window_starts_at: '2000-01-01T10:00:00.000Z',
      window_ends_at: '2000-01-01T12:00:00.000Z',
    };
    expect(readAppointment(raw({ ...past }), REQ)?.outcome).toBe('scheduled');
    expect(
      readAppointment(
        raw({
          allowed_actions: { MARK_EN_ROUTE: true },
          enroute_at: '2030-01-01T00:00:00.000Z',
          arrived_at: '2030-01-01T00:00:00.000Z',
          en_route: true,
          eta: 'HOSTILE',
        }),
        REQ,
      )?.outcome,
    ).toBe('scheduled');
  });
  it('absent, malformed or wrong-type state shows no claim at all', () => {
    for (const state of [undefined, null, 3, {}, ['EN_ROUTE'], true]) {
      expect(readAppointment(raw({ state }), REQ)).toBeUndefined();
    }
    expect(readAppointment(raw({ state: '' }), REQ)?.outcome).toBe('neutral');
  });
  it('the claim reads on a request other than the one on screen as nothing', () => {
    expect(
      readAppointment(raw({ state: 'EN_ROUTE' }), '66666666-6666-4666-8666-666666666666'),
    ).toBeUndefined();
    expect(
      readAppointment(raw({ state: 'EN_ROUTE', service_request_id: undefined }), REQ),
    ).toBeUndefined();
  });
  it('no action is offered while en route or arrived, whatever is listed', () => {
    for (const state of ['EN_ROUTE', 'ARRIVED'])
      expect(readAppointment(raw({ state, allowed_actions: ALLOWED }), REQ)?.allowance).toBe(
        NO_ALLOWANCE,
      );
  });
  it('the view carries no technician, position or ETA field', () => {
    const v = readAppointment(
      raw({ state: 'EN_ROUTE', eta: 'x', position: {}, technician: { n: 1 } }),
      REQ,
    );
    expect(Object.keys(v ?? {}).sort()).toEqual(['allowance', 'id', 'outcome', 'window']);
  });
});

describe('reading an appointment (allowlist)', () => {
  it('copies only the named fields', () => {
    const view = readAppointment(
      raw({ technician_name: 'HOSTILE', price: '$1', allowed_actions: undefined }),
      REQ,
    );
    expect(view).toEqual({
      id: APPT,
      outcome: 'scheduled',
      window: { startsAt: W.starts_at, endsAt: W.ends_at },
      allowance: NO_ALLOWANCE,
    });
    expect(JSON.stringify(view)).not.toMatch(/HOSTILE|\$1/);
  });
  it('is nothing for another request, a bad id or a non-object', () => {
    expect(readAppointment(raw({ service_request_id: APPT }), REQ)).toBeUndefined();
    expect(readAppointment(raw({ id: 'x' }), REQ)).toBeUndefined();
    expect(readAppointment(raw({ state: 4 }), REQ)).toBeUndefined();
    expect(readAppointment(null, REQ)).toBeUndefined();
    expect(readAppointment([], REQ)).toBeUndefined();
  });
  it('a malformed or reversed window is no window', () => {
    for (const over of [
      { window_starts_at: null },
      { window_ends_at: 'nonsense' },
      { window_ends_at: W.starts_at },
    ])
      expect(readAppointment(raw(over), REQ)?.window).toBeUndefined();
  });
});

describe("the allowance is the server's, fail closed (D5)", () => {
  it('lists the windows and reasons the server named', () => {
    expect(readAppointment(raw({ allowed_actions: ALLOWED }), REQ)?.allowance).toEqual({
      reschedule: [{ startsAt: W.starts_at, endsAt: W.ends_at }],
      cancel: ['NO_LONGER_NEEDED', 'OTHER'],
    });
  });
  it('is none when absent, malformed or for a state that cannot change', () => {
    expect(readAppointment(raw(), REQ)?.allowance).toEqual(NO_ALLOWANCE);
    for (const bad of [
      null,
      'yes',
      [],
      { reschedule: true, cancel: true },
      { reschedule: { windows: [{ starts_at: 'x', ends_at: 'y' }] } },
      { cancel: { reason_codes: ['not a code'] } },
      { cancel: { reason_codes: [1] } },
    ]) {
      const a = readAllowance(bad);
      expect(a.reschedule.length + a.cancel.length).toBe(0);
    }
    for (const state of [
      'UNSCHEDULED',
      'EN_ROUTE',
      'ARRIVED',
      'CANCELLED',
      'RESCHEDULED',
      'NO_SHOW',
      'X',
    ])
      expect(readAppointment(raw({ state, allowed_actions: ALLOWED }), REQ)?.allowance).toEqual(
        NO_ALLOWANCE,
      );
  });
  it('one malformed item drops the whole list, never a partial one', () => {
    const a = readAllowance({
      reschedule: { windows: [W, { starts_at: 'x', ends_at: 'y' }] },
      cancel: { reason_codes: ['OK', 'bad code'] },
    });
    expect(a).toEqual(NO_ALLOWANCE);
  });
  it('a repeated window or a repeated reason code drops that list only', () => {
    const dup = readAllowance({
      reschedule: { windows: [W, { ...W }] },
      cancel: { reason_codes: ['OTHER', 'NO_LONGER_NEEDED'] },
    });
    expect(dup.reschedule).toEqual([]);
    expect(dup.cancel).toEqual(['OTHER', 'NO_LONGER_NEEDED']);
    const codes = readAllowance({
      reschedule: { windows: [W] },
      cancel: { reason_codes: ['OTHER', 'OTHER'] },
    });
    expect(codes.cancel).toEqual([]);
    expect(codes.reschedule).toEqual([{ startsAt: W.starts_at, endsAt: W.ends_at }]);
  });
  it('extra fields anywhere are ignored, not refused', () => {
    const a = readAllowance({
      note: 'x',
      reschedule: { extra: 1, windows: [{ ...W, label: 'HOSTILE' }] },
      cancel: { extra: 1, reason_codes: ['OTHER'] },
    });
    expect(a).toEqual({
      reschedule: [{ startsAt: W.starts_at, endsAt: W.ends_at }],
      cancel: ['OTHER'],
    });
    expect(JSON.stringify(a)).not.toContain('HOSTILE');
  });
  it('more than 50 items drops the list; 50 are kept', () => {
    const codes = (n: number) => Array.from({ length: n }, (_, i) => `C${String(i)}`);
    expect(readAllowance({ cancel: { reason_codes: codes(50) } }).cancel).toHaveLength(50);
    expect(readAllowance({ cancel: { reason_codes: codes(51) } }).cancel).toEqual([]);
  });
  it('reschedule alone leaves cancel hidden and the reverse', () => {
    expect(readAllowance({ reschedule: { windows: [W] } }).cancel).toEqual([]);
    expect(readAllowance({ cancel: { reason_codes: ['OTHER'] } }).reschedule).toEqual([]);
  });
});

describe("the visit's zone (FIX-FUL-006 review m7)", () => {
  it("keeps the server's zone of the request's region and drops one the browser does not know", () => {
    expect(readAppointment(raw({ time_zone: 'America/New_York' }), REQ)?.timeZone).toBe(
      'America/New_York',
    );
    for (const zone of [null, undefined, '', 'Mars/Olympus', 4]) {
      expect(readAppointment(raw({ time_zone: zone }), REQ)?.timeZone).toBeUndefined();
    }
  });
});
