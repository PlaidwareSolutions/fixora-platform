import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it, vi } from 'vitest';

import { type ActedOn, afterAction, isStillOpen, isUnclear, statementOf } from './after-action';
import type { AppointmentOutcome, AppointmentView } from './appointment-view';

const APPT = '44444444-4444-4444-8444-444444444444';
const NEXT = '55555555-5555-4555-8555-555555555555';
const ASKED = { startsAt: '2030-03-03T15:00:00.000Z', endsAt: '2030-03-03T17:00:00.000Z' };
const OTHER = { startsAt: '2030-03-02T15:00:00.000Z', endsAt: '2030-03-02T17:00:00.000Z' };
const moved = (answered = true): ActedOn => ({
  step: 'reschedule',
  appointmentId: APPT,
  window: ASKED,
  answered,
});
const cancelled = (answered = true): ActedOn => ({ step: 'cancel', appointmentId: APPT, answered });
const shown = (
  id: string,
  outcome: AppointmentOutcome,
  window: AppointmentView['window'],
): AppointmentView => ({ id, outcome, window, allowance: { reschedule: [], cancel: [] } });

describe('what the visit read after a reschedule proves', () => {
  it('confirms only when the visit now has the time that was asked for', () => {
    for (const answered of [true, false])
      for (const outcome of ['scheduled', 'enroute', 'arrived'] as const)
        expect(statementOf(moved(answered), shown(NEXT, outcome, ASKED))).toBe('rescheduled');
    // the same instants, written another way
    expect(
      statementOf(
        moved(),
        shown(NEXT, 'scheduled', {
          startsAt: '2030-03-03T15:00:00Z',
          endsAt: '2030-03-03T18:00:00+01:00',
        }),
      ),
    ).toBe('rescheduled');
  });
  it('says the time was changed since when the visit now has another one', () => {
    for (const answered of [true, false])
      expect(statementOf(moved(answered), shown(NEXT, 'scheduled', OTHER))).toBe('time_changed');
  });
  it('compares the end as well as the start', () => {
    const longer = { ...ASKED, endsAt: '2030-03-03T18:00:00.000Z' };
    const earlier = { ...ASKED, startsAt: '2030-03-03T14:00:00.000Z' };
    for (const window of [longer, earlier])
      expect(statementOf(moved(), shown(NEXT, 'scheduled', window))).toBe('time_changed');
  });
  it('says the visit was changed since when it was cancelled, replaced or closed, or cannot be read', () => {
    for (const outcome of ['cancelled', 'replaced', 'closed', 'unscheduled', 'neutral'] as const)
      expect(statementOf(moved(), shown(NEXT, outcome, ASKED)), outcome).toBe('visit_changed');
    expect(statementOf(moved(), shown(NEXT, 'scheduled', undefined))).toBe('visit_changed');
  });
  it('confirms nothing while the page still shows the visit from before', () => {
    expect(statementOf(moved(), shown(APPT, 'scheduled', OTHER))).toBe('reading');
    expect(statementOf(moved(), shown(APPT, 'replaced', ASKED))).toBe('reading');
  });
});

describe('what the visit read after a cancel proves', () => {
  it('confirms only when that visit is the current one and is cancelled', () => {
    for (const answered of [true, false])
      expect(statementOf(cancelled(answered), shown(APPT, 'cancelled', OTHER))).toBe('cancelled');
    expect(statementOf(cancelled(), shown(APPT, 'scheduled', OTHER))).toBe('reading');
  });
  it('never stands above another visit', () => {
    for (const outcome of ['scheduled', 'enroute', 'cancelled'] as const)
      expect(statementOf(cancelled(), shown(NEXT, outcome, OTHER)), outcome).toBe('visit_changed');
  });
});

describe('without an answer', () => {
  it('says nothing and stays open while the same visit can still take the change', () => {
    for (const acted of [moved(false), cancelled(false)]) {
      expect(isStillOpen(acted, shown(APPT, 'scheduled', OTHER))).toBe(true);
      expect(statementOf(acted, shown(APPT, 'scheduled', OTHER))).toBeUndefined();
      expect(isStillOpen(acted, shown(APPT, 'enroute', OTHER))).toBe(false);
      expect(isStillOpen(acted, shown(NEXT, 'scheduled', OTHER))).toBe(false);
      expect(statementOf(acted, shown(APPT, 'enroute', OTHER))).toBe('unclear');
    }
    expect(isStillOpen(moved(true), shown(APPT, 'scheduled', OTHER))).toBe(false);
    expect(statementOf(undefined, shown(APPT, 'scheduled', OTHER))).toBeUndefined();
  });
  it('a visit already replaced is still being read: the change is not called unconfirmed', () => {
    for (const acted of [moved(false), cancelled(false)])
      expect(statementOf(acted, shown(APPT, 'replaced', OTHER))).toBe('replaced');
  });
  it('a send still running, a timeout and a server failure are unclear; a refusal is not', () => {
    const api = (status: number, code: string): ApiFailure => ({
      kind: 'api',
      status,
      code,
      message: '',
      retryable: false,
      details: {},
      correlationId: 'c',
    });
    expect(isUnclear(api(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'))).toBe(true);
    expect(isUnclear(api(503, 'DATABASE_UNAVAILABLE'))).toBe(true);
    expect(isUnclear(api(500, 'INTERNAL_ERROR'))).toBe(true);
    expect(isUnclear(api(422, 'FULFILLMENT_RESCHEDULE_LIMIT'))).toBe(false);
    expect(isUnclear(api(409, 'FULFILLMENT_INVALID_STATE_TRANSITION'))).toBe(false);
    expect(isUnclear(api(403, 'AUTH_FORBIDDEN'))).toBe(false);
    // turned away for now, as before
    expect(isUnclear(api(429, 'RATE_LIMITED'))).toBe(true);
    // given up while it was on its way, and before it was sent
    expect(isUnclear({ kind: 'aborted', correlationId: 'c' })).toBe(true);
    expect(isUnclear({ kind: 'aborted', correlationId: 'c', notSent: true })).toBe(false);
  });
});

describe('after a change was sent (m3, m6; FIX-FUL-007 D-9)', () => {
  const deps = () => ({ setMode: vi.fn(), retryAppointment: vi.fn(), retryRequest: vi.fn() });
  it('re-reads the request (it names the current visit) and the appointment', () => {
    for (const result of ['answered', 'unclear'] as const) {
      const d = deps();
      afterAction(result, d);
      expect(d.retryRequest).toHaveBeenCalledTimes(1);
      expect(d.retryAppointment).toHaveBeenCalledTimes(1);
      // an unclear answer keeps the form, and with it the choice and its key
      expect(d.setMode).toHaveBeenCalledTimes(result === 'answered' ? 1 : 0);
    }
  });
  it('does nothing after a refusal or when nothing was sent', () => {
    const d = deps();
    afterAction(undefined, d);
    for (const f of Object.values(d)) expect(f).not.toHaveBeenCalled();
  });
});
