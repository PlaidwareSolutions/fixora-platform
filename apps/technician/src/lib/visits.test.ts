import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { AppointmentView } from './appointments';
import { calendarFile } from './calendar-file';
import type { JobView, JobsAnswer } from './jobs';
import {
  MAX_LISTED_VISITS,
  NO_JOBS_YET,
  bookedVisits,
  entryOf,
  joinVisits,
  leftVisits,
  leftWithoutJobs,
  nextJobs,
  stillBooked,
  tradeText,
  visitsOf,
} from './visits';
import { UTC_ZONE } from './zoned-time';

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

const ok = (data: JobsAnswer): ApiResult<JobsAnswer> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
const listed = (...jobs: JobView[]) => ok({ kind: 'jobs', jobs, more: false });
const failed = (status: number): ApiResult<JobsAnswer> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code: 'UNAVAILABLE',
    message: '',
    retryable: true,
    details: {},
    correlationId: 'c',
  },
});

describe('visits for the schedule and the calendar', () => {
  it('a visit takes trade, ZIP and zone from the job of its request, and only from that one', () => {
    const [first, second] = joinVisits(
      [appointment('a1'), appointment('a2', { requestId: 'other' })],
      [job('a1'), job(null, { requestId: 'third', tradeCode: 'HVAC' })],
    );
    expect(first).toMatchObject({ tradeCode: 'WATER_HEATER', postalCode: '77406' });
    expect(first?.zone.id).toBe('America/Chicago');
    expect(second).toMatchObject({ tradeCode: null, postalCode: null });
    expect(second?.zone.id).toBe('UTC');
  });
  it('a moved visit, a new appointment of the same request, keeps its zone and its calendar entry', () => {
    const before = bookedVisits(joinVisits([appointment('a1')], [job('a1')]))[0];
    const after = bookedVisits(joinVisits([appointment('a9', { version: 1 })], [job('a1')]))[0];
    if (before === undefined || after === undefined) throw new Error('no visit');
    expect(after.zone.id).toBe('America/Chicago');
    const [old, next] = [entryOf(before, 1_000_000), entryOf(after, 1_060_000)];
    expect(next.uid).toBe(old.uid);
    expect(next.sequence).toBeGreaterThan(old.sequence);
  });
  it('a visit is on the day of its own area: 02:00 UTC is the evening before in Texas', () => {
    const joined = joinVisits(
      [appointment('a1'), appointment('a2', { requestId: 'other' })],
      [job('a1')],
    );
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
  it('a trade reads as words, and HVAC keeps its capitals', () => {
    expect(tradeText('PLUMBING')).toBe('Plumbing');
    expect(tradeText('HVAC')).toBe('HVAC');
  });

  it('the calendar copy names the trade and the window, never an address, name, phone or ZIP', () => {
    const [visit] = bookedVisits(joinVisits([appointment('a1')], [job('a1')]));
    if (visit === undefined) throw new Error('no visit');
    const file = calendarFile(entryOf(visit, 0), 0) ?? '';
    expect(file).toContain('SUMMARY:Fixora • Water heater');
    expect(file).not.toMatch(/Elm|Pat|555|77406|LOCATION|VALARM/);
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

  it('the visits stand without the job list; a failed later read of it takes nothing away', () => {
    const mine = [appointment('a1')];
    expect(visitsOf(mine, NO_JOBS_YET)).toMatchObject({ jobs: 'waiting' });
    expect(visitsOf(mine, NO_JOBS_YET).visits).toHaveLength(1);
    expect(visitsOf(mine, nextJobs(NO_JOBS_YET, failed(503)))).toMatchObject({
      jobs: 'failed',
      zone: UTC_ZONE,
    });
    const good = nextJobs(NO_JOBS_YET, listed(job('a1')));
    expect(visitsOf(mine, good).jobs).toBe('read');
    const kept = visitsOf(mine, nextJobs(good, failed(503)));
    expect(kept.jobs).toBe('kept');
    expect(kept.zone.id).toBe('America/Chicago');
    expect(kept.visits[0]).toMatchObject({ tradeCode: 'WATER_HEATER', postalCode: '77406' });
  });

  it('an explicit refusal after a good read takes the trade, the ZIP and the zone away, and later failures do not bring them back', () => {
    const mine = [appointment('a1')];
    const good = nextJobs(NO_JOBS_YET, listed(job('a1')));
    const refused = nextJobs(good, ok({ kind: 'refused' }));
    expect(refused).toEqual({ jobs: undefined, read: 'refused' });
    const shown = visitsOf(mine, refused);
    expect(shown).toMatchObject({ jobs: 'refused', zone: UTC_ZONE });
    expect(shown.visits[0]).toMatchObject({ tradeCode: null, postalCode: null, zone: UTC_ZONE });
    expect(nextJobs(refused, failed(503)).jobs).toBeUndefined();
    expect(nextJobs(refused, listed(job('a1'))).read).toBe('read');
  });
});

describe('a visit that left the schedule while the page was open', () => {
  const NOW = Date.parse('2030-01-05T12:00:00Z');
  const before = bookedVisits(joinVisits([appointment('a1')], [job('a1')]));
  it('is named with the zone it was shown in', () => {
    const [left, ...more] = leftVisits(before, [], NOW);
    expect(more).toEqual([]);
    expect(left?.visit.zone.id).toBe('America/Chicago');
    expect(left?.now).toBeUndefined();
  });
  it('once the job list is refused it is named without the trade, the ZIP or the zone', () => {
    const after = joinVisits(
      [appointment('a2', { startsAt: '2030-01-07T02:00:00Z', endsAt: '2030-01-07T04:00:00Z' })],
      [job('a2')],
    );
    const [left] = leftWithoutJobs(leftVisits(before, after, NOW));
    for (const visit of [left?.visit, left?.now]) {
      expect(visit).toMatchObject({ tradeCode: null, postalCode: null, zone: UTC_ZONE });
    }
    expect(left?.visit).toMatchObject({ day: '2030-01-06', startsAt: '2030-01-06T02:00:00Z' });
  });
  it('a new appointment of the same job is a moved visit, with its new time', () => {
    const after = joinVisits(
      [appointment('a2', { startsAt: '2030-01-07T02:00:00Z', endsAt: '2030-01-07T04:00:00Z' })],
      [],
    );
    expect(leftVisits(before, after, NOW)[0]?.now?.startsAt).toBe('2030-01-07T02:00:00Z');
  });
  it('at the length the server cuts its list, no visit is said to have left', () => {
    const many = (count: number, from = 0) =>
      joinVisits(
        Array.from({ length: count }, (_, n) => appointment(`x${String(n + from)}`)),
        [],
      );
    // a new earlier visit pushed the last one off the end
    expect(leftVisits(many(MAX_LISTED_VISITS, 1), many(MAX_LISTED_VISITS), NOW)).toEqual([]);
    expect(leftVisits(many(MAX_LISTED_VISITS), many(MAX_LISTED_VISITS - 1), NOW)).toEqual([]);
    expect(leftVisits(many(MAX_LISTED_VISITS - 2), many(MAX_LISTED_VISITS), NOW)).toEqual([]);
    // below it, the comparison stands
    expect(leftVisits(many(MAX_LISTED_VISITS - 1), many(MAX_LISTED_VISITS - 2), NOW)).toHaveLength(
      1,
    );
  });
  it('one that is still there, or whose window is over, is not named', () => {
    expect(leftVisits(before, joinVisits([appointment('a1')], []), NOW)).toEqual([]);
    expect(leftVisits(before, [], Date.parse('2030-01-06T05:00:00Z'))).toEqual([]);
  });
});
