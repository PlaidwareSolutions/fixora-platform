import type { ApiFailure, ApiResult, TechnicianAssignmentListItem } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  JOB_OPERATIONS,
  JOB_PAGE_SIZE,
  MAX_FIND_PAGES,
  MAX_JOB_PAGES,
  findMyJob,
  loadMyJobs,
  orderJobs,
  toJob,
} from './jobs';

const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';

const item = (over: Partial<TechnicianAssignmentListItem> = {}): TechnicianAssignmentListItem => ({
  id: 'a1',
  service_request_id: R1,
  assigned_at: '2030-01-01T00:00:00Z',
  ended_at: null,
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: '88888888-8888-4888-8888-888888888888',
  availability_windows: [{ starts_at: '2030-01-05T14:00:00Z', ends_at: '2030-01-05T18:00:00Z' }],
  version: 1,
  current_appointment_id: null,
  can_schedule: true,
  arrival_window_minutes: 120,
  time_zone: 'America/Chicago',
  ...over,
});
const page = (assignments: TechnicianAssignmentListItem[], next: string | null = null) => ({
  ok: true as const,
  status: 200,
  replayed: false,
  correlationId: 'c',
  data: { assignments, next_after: next },
});
const refusal = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  } satisfies ApiFailure,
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

describe('the job list (FIX-TECH-020 D-2 to D-4)', () => {
  it('names exactly the one operation it calls', () => {
    expect(JOB_OPERATIONS).toEqual(['listMyAssignments']);
  });

  it('reads the item through an allowlist: no region id, no version, nothing hostile', () => {
    const hostile = {
      ...item(),
      street_address: '1 Hostile Street',
      customer_name: 'Pat',
    } as unknown as TechnicianAssignmentListItem;
    const job = toJob(hostile);
    expect(job).toEqual({
      assignmentId: 'a1',
      requestId: R1,
      tradeCode: 'PLUMBING',
      postalCode: '77406',
      windows: [{ startsAt: '2030-01-05T14:00:00Z', endsAt: '2030-01-05T18:00:00Z' }],
      appointmentId: null,
      canSchedule: true,
      arrivalMinutes: 120,
      timeZone: 'America/Chicago',
    });
    expect(Object.isFrozen(job)).toBe(true);
    expect(JSON.stringify(job)).not.toMatch(/Hostile|Pat|88888888/);
  });

  it('the arrival length is a whole number of minutes, at least 1, else none; an empty zone is none', () => {
    // review m6: the contract bounds it below only; a long length is kept as stated
    expect(toJob(item({ arrival_window_minutes: 24 * 60 + 1 })).arrivalMinutes).toBe(1441);
    for (const bad of [0, -5, 1.5, '120', null, Number.NaN]) {
      expect(toJob({ ...item(), arrival_window_minutes: bad } as never).arrivalMinutes).toBeNull();
    }
    expect(toJob(item({ arrival_window_minutes: 90 })).arrivalMinutes).toBe(90);
    expect(toJob(item({ time_zone: '' })).timeZone).toBeNull();
    expect(toJob(item({ time_zone: null })).timeZone).toBeNull();
  });

  it('can_schedule is true only when the server says exactly true', () => {
    expect(toJob(item({ can_schedule: false })).canSchedule).toBe(false);
    expect(toJob({ ...item(), can_schedule: 'yes' } as never).canSchedule).toBe(false);
  });

  it('puts the jobs a visit time may be set for first, keeping the server order in each group', () => {
    const jobs = [
      toJob(item({ id: 'old-set', can_schedule: false, current_appointment_id: 'p1' })),
      toJob(item({ id: 'old-open' })),
      toJob(item({ id: 'new-set', can_schedule: false })),
      toJob(item({ id: 'new-open' })),
    ];
    expect(orderJobs(jobs).map((j) => j.assignmentId)).toEqual([
      'old-open',
      'new-open',
      'old-set',
      'new-set',
    ]);
  });

  it('reads every page in turn with the server cursor', async () => {
    const { api, seen } = scripted(
      page([item({ id: 'a1' })], 'a1'),
      page([item({ id: 'a2', service_request_id: R2 })]),
    );
    const answer = await loadMyJobs(api, 'c');
    expect(answer.ok && answer.data.kind === 'jobs' && answer.data.jobs.length).toBe(2);
    expect(answer.ok && answer.data.kind === 'jobs' && answer.data.more).toBe(false);
    expect(seen.map((s) => s.input.query)).toEqual([
      { limit: JOB_PAGE_SIZE },
      { limit: JOB_PAGE_SIZE, after: 'a1' },
    ]);
  });

  it('review lesson 8: a polled load makes at most MAX_JOB_PAGES calls and says more remain', async () => {
    const pages = Array.from({ length: MAX_JOB_PAGES + 3 }, (_, i) =>
      page([item({ id: `a${String(i)}` })], `a${String(i)}`),
    );
    const { api, seen } = scripted(...pages);
    const answer = await loadMyJobs(api, 'c');
    expect(seen).toHaveLength(MAX_JOB_PAGES);
    expect(MAX_JOB_PAGES).toBe(4);
    expect(answer.ok && answer.data.kind === 'jobs' && answer.data.more).toBe(true);
    expect(answer.ok && answer.data.kind === 'jobs' && answer.data.jobs.length).toBe(MAX_JOB_PAGES);
  });

  it('a 403 is the refusal state; an outage stays a failure and no partial list is shown', async () => {
    const refused = await loadMyJobs(scripted(refusal(403, 'AUTH_FORBIDDEN')).api, 'c');
    expect(refused.ok && refused.data).toEqual({ kind: 'refused' });
    const down = await loadMyJobs(
      scripted(page([item()], 'a1'), refusal(503, 'DATABASE_UNAVAILABLE')).api,
      'c',
    );
    expect(down.ok).toBe(false);
  });

  it('finds the job of one request among the caller own jobs; anything else is absent', async () => {
    const found = await findMyJob(scripted(page([item()])).api, R1, 'c');
    expect(found.ok && found.data.kind).toBe('found');
    const absent = await findMyJob(scripted(page([item()])).api, R2, 'c');
    expect(absent.ok && absent.data).toEqual({ kind: 'absent' });
    const refused = await findMyJob(scripted(refusal(403, 'AUTH_FORBIDDEN')).api, R1, 'c');
    expect(refused.ok && refused.data).toEqual({ kind: 'absent' });
  });

  it('review 5a: the deep link pages past the list bound to the end; beyond MAX_FIND_PAGES nothing is concluded', async () => {
    const deep = Array.from({ length: MAX_JOB_PAGES + 2 }, (_, i) =>
      page([item({ id: `a${String(i)}`, service_request_id: `x${String(i)}` })], `a${String(i)}`),
    );
    deep.push(page([item({ id: 'last', service_request_id: R2 })]));
    const { api, seen } = scripted(...deep);
    const found = await findMyJob(api, R2, 'c');
    expect(found.ok && found.data.kind).toBe('found');
    expect(seen).toHaveLength(MAX_JOB_PAGES + 3);
    const endless = Array.from({ length: MAX_FIND_PAGES + 5 }, (_, i) =>
      page([item({ id: `b${String(i)}`, service_request_id: `y${String(i)}` })], `b${String(i)}`),
    );
    const bounded = scripted(...endless);
    const reached = await findMyJob(bounded.api, R2, 'c');
    expect(reached.ok && reached.data).toEqual({ kind: 'not_reached' });
    expect(bounded.seen).toHaveLength(MAX_FIND_PAGES);
  });
});
