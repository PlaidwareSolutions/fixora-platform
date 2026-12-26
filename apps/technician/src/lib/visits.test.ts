import type { ApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { AppointmentView } from './appointments';
import { calendarFile } from './calendar-file';
import type { JobView } from './jobs';
import { bookedVisits, entryOf, joinVisits, loadVisits, stillBooked } from './visits';

const appointment = (id: string, over: Partial<AppointmentView> = {}): AppointmentView => ({
  id,
  state: 'SCHEDULED',
  startsAt: '2030-01-06T02:00:00Z',
  endsAt: '2030-01-06T04:00:00Z',
  version: 2,
  requestId: 'REQUEST-ID',
  allowed: [],
  disclosure: { address: '12 Elm St', contactName: 'Pat', contactPhone: '555-0100' },
  timeZone: null,
  ...over,
});
const job = (appointmentId: string | null, over: Partial<JobView> = {}): JobView => ({
  assignmentId: 'as1',
  requestId: 'REQUEST-ID',
  tradeCode: 'WATER_HEATER',
  postalCode: '77406',
  windows: [],
  appointmentId,
  canSchedule: false,
  arrivalMinutes: 120,
  timeZone: 'America/Chicago',
  ...over,
});

describe('visits for the schedule and the calendar', () => {
  it('a visit takes trade, ZIP and zone from the job that names it, and only from that one', () => {
    const [first, second] = joinVisits(
      [appointment('a1'), appointment('a2')],
      [job('a1'), job(null, { tradeCode: 'HVAC' })],
    );
    expect(first).toMatchObject({ tradeCode: 'WATER_HEATER', postalCode: '77406' });
    expect(first?.zone.id).toBe('America/Chicago');
    expect(second).toMatchObject({ tradeCode: null, postalCode: null });
    expect(second?.zone.id).toBe('UTC');
  });
  it('a visit is on the day of its own area: 02:00 UTC is the evening before in Texas', () => {
    const joined = joinVisits([appointment('a1'), appointment('a2')], [job('a1')]);
    expect(bookedVisits(joined).map((v) => [v.appointment.id, v.day])).toEqual([
      ['a1', '2030-01-05'],
      ['a2', '2030-01-06'],
    ]);
  });
  it('only booked visits with a real window are on the calendar, soonest first', () => {
    const visits = joinVisits(
      [
        appointment('late', { startsAt: '2030-02-01T15:00:00Z', endsAt: '2030-02-01T17:00:00Z' }),
        ...['CANCELLED', 'RESCHEDULED', 'NO_SHOW', 'UNSCHEDULED', '__proto__'].map((state) =>
          appointment(state, { state }),
        ),
        appointment('none', { startsAt: null }),
        appointment('bad', { startsAt: 'soon' }),
        ...['CONFIRMED', 'EN_ROUTE', 'ARRIVED'].map((state) => appointment(state, { state })),
      ],
      [],
    );
    expect(bookedVisits(visits).map((v) => v.appointment.id)).toEqual([
      'CONFIRMED',
      'EN_ROUTE',
      'ARRIVED',
      'late',
    ]);
  });
  it('the calendar copy names the trade and the window, never an address, name, phone, ZIP or request', () => {
    const [visit] = bookedVisits(joinVisits([appointment('a1')], [job('a1')]));
    if (visit === undefined) throw new Error('no visit');
    const file = calendarFile(entryOf(visit), 0) ?? '';
    expect(file).toContain('SUMMARY:Fixora • Water heater');
    expect(file).not.toMatch(/Elm|Pat|555|77406|REQUEST-ID|LOCATION|VALARM/);
  });
  it('a copy is refused once the visit moved or is gone', () => {
    const [visit] = bookedVisits(joinVisits([appointment('a1')], []));
    if (visit === undefined) throw new Error('no visit');
    const now = (over: Partial<AppointmentView>) =>
      bookedVisits(joinVisits([appointment('a1', over)], []));
    expect(stillBooked(visit, now({ version: 9, state: 'CONFIRMED' }))).toBe(true);
    expect(stillBooked(visit, now({ startsAt: '2030-01-06T03:00:00Z' }))).toBe(false);
    expect(stillBooked(visit, now({ state: 'CANCELLED' }))).toBe(false);
    expect(stillBooked(visit, [])).toBe(false);
  });

  const failure = { kind: 'api', status: 503, code: 'DATABASE_UNAVAILABLE', correlationId: 'c' };
  const api = (jobsOk: boolean, listOk = true): Pick<ApiClient, 'call'> =>
    ({
      call: (operation: string) =>
        Promise.resolve(
          operation === 'listMyAppointments'
            ? listOk
              ? { ok: true, status: 200, data: { appointments: [] }, correlationId: 'c' }
              : { ok: false, failure }
            : jobsOk
              ? {
                  ok: true,
                  status: 200,
                  data: { assignments: [], next_after: null },
                  correlationId: 'c',
                }
              : { ok: false, failure },
        ),
    }) as unknown as Pick<ApiClient, 'call'>;
  it('a failed job list still shows the visits and says so; a failed appointment list is a failure', async () => {
    expect(await loadVisits(api(true), 'c')).toMatchObject({ ok: true, data: { jobsRead: true } });
    expect(await loadVisits(api(false), 'c')).toMatchObject({
      ok: true,
      data: { kind: 'visits', jobsRead: false },
    });
    expect(await loadVisits(api(true, false), 'c')).toMatchObject({ ok: false });
  });
});
