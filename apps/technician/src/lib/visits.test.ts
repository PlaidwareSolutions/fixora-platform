import type { ApiResult } from '@fixora/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppointmentView } from './appointments';
import { calendarFile } from './calendar-file';
import type { JobView, JobsAnswer } from './jobs';
import {
  type HeldJobs,
  NO_JOBS_YET,
  bookedVisits,
  entryOf,
  joinVisits,
  nextJobs,
  stillBooked,
  visitsOf,
} from './visits';
import { deviceZone, zoneOf } from './zoned-time';

const WINDOW = { startsAt: '2030-01-06T02:00:00Z', endsAt: '2030-01-06T04:00:00Z' };
const appointment = (id: string, over: Partial<AppointmentView> = {}): AppointmentView => ({
  id,
  state: 'SCHEDULED',
  ...WINDOW,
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
const failed = (status: number, code = 'UNAVAILABLE'): ApiResult<JobsAnswer> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: '',
    retryable: true,
    details: {},
    correlationId: 'c',
  },
});

describe('visits for the schedule and the calendar', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it('a visit takes trade, ZIP and zone from the job of its request, and only from that one', () => {
    const [first, second] = joinVisits(
      [appointment('a1'), appointment('a2', { requestId: 'other' })],
      [job('a1'), job(null, { requestId: 'third', tradeCode: 'HVAC' })],
    );
    expect(first).toMatchObject({ tradeCode: 'WATER_HEATER', postalCode: '77406' });
    expect(first?.zone.id).toBe('America/Chicago');
    expect(second).toMatchObject({ tradeCode: null, postalCode: null });
    expect(second?.zone).toBe(deviceZone());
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
    // the other visit states no zone: it is on the day of this device
    vi.stubEnv('TZ', 'UTC');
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
  it('the calendar copy names the trade and the window, never an address, name, phone or ZIP', () => {
    const [visit] = bookedVisits(joinVisits([appointment('a1')], [job('a1')]));
    if (visit === undefined) throw new Error('no visit');
    const file = calendarFile(entryOf(visit, 0), 0) ?? '';
    expect(file).toContain('SUMMARY:Fixora • Water heater');
    expect(file).not.toMatch(/Elm|Pat|555|77406|LOCATION|VALARM/);
  });
  it('a copy is refused once the visit moved or is gone', () => {
    const asked = { id: 'a1', ...WINDOW };
    const now = (over: Partial<AppointmentView>) =>
      bookedVisits(joinVisits([appointment('a1', over)], []));
    expect(stillBooked(asked, now({ version: 9, state: 'CONFIRMED' }))).toMatchObject(WINDOW);
    expect(stillBooked(asked, now({ startsAt: '2030-01-06T03:00:00Z' }))).toBeUndefined();
    expect(stillBooked(asked, now({ state: 'CANCELLED' }))).toBeUndefined();
    expect(stillBooked(asked, [])).toBeUndefined();
  });
  it('a copy says nothing of the job once the job list is refused', () => {
    const asked = { id: 'a1', ...WINDOW };
    const saved = (held: HeldJobs) => {
      const latest = stillBooked(asked, bookedVisits(visitsOf([appointment('a1')], held).visits));
      if (latest === undefined) throw new Error('no visit');
      return calendarFile(entryOf(latest, 0), 0) ?? '';
    };
    expect(saved({ jobs: [job('a1')], read: 'read' })).toContain('SUMMARY:Fixora • Water heater');
    expect(saved({ jobs: undefined, read: 'refused' })).toContain('SUMMARY:Fixora • Visit');
  });

  it('the visits stand without the job list; a failed later read of it takes nothing away', () => {
    const mine = [appointment('a1')];
    expect(visitsOf(mine, NO_JOBS_YET)).toMatchObject({ jobs: 'waiting' });
    expect(visitsOf(mine, NO_JOBS_YET).visits).toHaveLength(1);
    // without a stated zone, every time of the page is in the one zone it is drawn in
    const drawn = visitsOf(mine, NO_JOBS_YET, zoneOf('America/Denver'));
    expect([drawn.zone.id, drawn.visits[0]?.zone.id]).toEqual(['America/Denver', 'America/Denver']);
    expect(visitsOf(mine, nextJobs(NO_JOBS_YET, failed(503)))).toMatchObject({
      jobs: 'failed',
      zone: deviceZone(),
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
    expect(shown).toMatchObject({ jobs: 'refused', zone: deviceZone() });
    expect(shown.visits[0]).toMatchObject({
      tradeCode: null,
      postalCode: null,
      zone: deviceZone(),
    });
    expect(nextJobs(refused, failed(503)).jobs).toBeUndefined();
    expect(nextJobs(refused, listed(job('a1'))).read).toBe('read');
    // an account the server no longer knows, or restricts, is a refusal as well
    expect(nextJobs(good, failed(403, 'API_ACTOR_NOT_REGISTERED'))).toEqual(refused);
    expect(nextJobs(good, failed(403, 'IDENTITY_ACCOUNT_RESTRICTED'))).toEqual(refused);
  });
});
