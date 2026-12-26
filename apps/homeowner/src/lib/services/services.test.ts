import type { ApiResult, PropertyResponse } from '@fixora/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CASE_PAGE,
  SETTLED_MS,
  type SettledCases,
  loadServices,
  readListedRequests,
  serviceHomes,
} from './load';
import { passportProgress, passportText } from './passport';
import { standingOf, statusWords, tradeName } from './words';

const id = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const HOME = { propertyId: id(1), address: '1 A St', zone: null };
const OTHER = { propertyId: id(2), address: '2 B St', zone: null };

type Answers = Record<string, (input: Record<string, unknown>) => unknown>;
const failure = (status: number, code: string) => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'm',
    retryable: false,
    details: {},
    correlationId: id(9),
  },
});

/** An API whose operations answer from a table; a value with `ok` is the answer itself. */
function api(answers: Answers) {
  const calls: string[] = [];
  let running = 0;
  let most = 0;
  return {
    calls,
    most: () => most,
    call: async (operation: string, input: Record<string, unknown>) => {
      calls.push(operation);
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
      const made = answers[operation]?.(input);
      if (made === undefined) throw new Error(`unexpected ${operation}`);
      return (
        typeof made === 'object' && made !== null && 'ok' in made
          ? made
          : { ok: true, data: made, replayed: false }
      ) as ApiResult<never>;
    },
  };
}
const oneCase = (n: number, at: string) => ({
  diagnostic_case_id: id(n),
  status: 'CUSTOMER_DECISION',
  version: 1,
  created_at: at,
});
const request = (n: number, state: string, at: string) => ({
  id: id(n),
  state,
  state_changed_at: at,
  trade_code: 'PLUMBING',
  postal_code: null,
  version: 1,
});
const load = (table: ReturnType<typeof api>, homes = [HOME]) =>
  loadServices(table as never, homes, id(9));

describe('the words of a service row', () => {
  it('names the pilot trades as the design does, and any other code of the server in plain words', () => {
    expect(['PLUMBING', 'HVAC', 'ELECTRICAL', 'POOL_CARE'].map(tradeName)).toEqual([
      'Plumbing',
      'AC & heat',
      'Electrical',
      'Pool care',
    ]);
  });

  it('says the furthest thing the server states, and never a visit of a request with no technician', () => {
    expect(statusWords({ outcome: 'matching' })).toBe('Looking for a technician');
    expect(statusWords({ outcome: 'scheduled', visit: 'enroute' })).toBe(
      'Your technician is on the way',
    );
    expect(statusWords({ outcome: 'scheduled', visit: 'arrived', work: 'in_progress' })).toBe(
      'Work in progress',
    );
    // work the server has only opened says nothing further than the visit
    expect(statusWords({ outcome: 'scheduled', visit: 'scheduled', work: 'reviewing' })).toBe(
      'Visit scheduled',
    );
    expect(statusWords({ outcome: 'matching', visit: 'arrived', work: 'completed' })).toBe(
      'Looking for a technician',
    );
  });

  it('places completed work with the finished, cancelled or closed with the ended, unknown with the open', () => {
    expect(standingOf({ outcome: 'scheduled', visit: 'arrived', work: 'completed' })).toBe(
      'finished',
    );
    expect(standingOf({ outcome: 'scheduled', visit: 'cancelled' })).toBe('ended');
    expect(standingOf({ outcome: 'cancelled' })).toBe('ended');
    expect(standingOf({ outcome: 'none' })).toBe('ended');
    expect(standingOf({ outcome: 'neutral', work: 'completed' })).toBe('open');
    expect(standingOf({ outcome: 'scheduled', visit: 'neutral', work: 'neutral' })).toBe('open');
  });
});

describe('loadServices', () => {
  it('lists cases with no request and requests under way of every home, newest first', async () => {
    const table = api({
      listDiagnosticCases: ({ query }) => ({
        cases:
          (query as { property_id: string }).property_id === HOME.propertyId
            ? [oneCase(10, '2026-01-01T00:00:00Z'), oneCase(11, '2026-01-02T00:00:00Z')]
            : [oneCase(12, '2026-01-04T00:00:00Z')],
      }),
      listCaseServiceRequests: ({ query }) => ({
        service_requests:
          (query as { diagnostic_case_id: string }).diagnostic_case_id === id(11)
            ? [
                request(21, 'MATCHING', '2026-01-05T00:00:00Z'),
                request(20, 'CANCELLED', '2026-01-03T00:00:00Z'),
              ]
            : [],
      }),
    });
    const answer = await load(table, [HOME, OTHER]);
    if (answer === 'pending' || !answer.ok) throw new Error('expected data');
    expect(answer.data.open.map((row) => row.key)).toEqual([id(21), id(12), id(10)]);
    expect(answer.data.ended.map((row) => row.key)).toEqual([id(20)]);
    expect(answer.data.open[1]?.home).toBe(OTHER);
    expect(answer.data.mayHaveOlder).toBe(false);
    // no technician on it: neither the visit nor the work is asked for
    expect(table.calls).not.toContain('getServiceRequest');
  });

  it('reads the visit and the work of a scheduled request, and leaves completed work out', async () => {
    const booked = (state: string): Answers => ({
      listDiagnosticCases: () => ({ cases: [oneCase(10, '2026-01-01T00:00:00Z')] }),
      listCaseServiceRequests: () => ({
        service_requests: [request(20, 'SCHEDULED', '2026-01-03T00:00:00Z')],
      }),
      getServiceRequest: () => ({
        ...request(20, 'SCHEDULED', '2026-01-03T00:00:00Z'),
        current_appointment_id: id(30),
      }),
      getAppointment: () => ({
        id: id(30),
        service_request_id: id(20),
        state: 'SCHEDULED',
        window_starts_at: '2026-02-01T15:00:00Z',
        window_ends_at: '2026-02-01T17:00:00Z',
      }),
      listWorkOrdersForServiceRequest: () => ({
        work_orders: [{ id: id(40), service_request_id: id(20), state }],
      }),
    });
    const open = await load(api(booked('CREATED')));
    if (open === 'pending' || !open.ok) throw new Error('expected data');
    expect(open.data.open).toMatchObject([
      { kind: 'request', visit: 'scheduled', window: { startsAt: '2026-02-01T15:00:00Z' } },
    ]);
    const done = await load(api(booked('COMPLETED')));
    if (done === 'pending' || !done.ok) throw new Error('expected data');
    expect(done.data).toMatchObject({ open: [], ended: [] });
  });

  it('a refused read leaves its home out; any other failure fails the whole load', async () => {
    const cases = (refused: unknown) =>
      api({
        listDiagnosticCases: ({ query }) =>
          (query as { property_id: string }).property_id === HOME.propertyId
            ? refused
            : { cases: [oneCase(12, '2026-01-04T00:00:00Z')] },
        listCaseServiceRequests: () => ({ service_requests: [] }),
      });
    const partly = await load(cases(failure(403, 'AUTH_FORBIDDEN')), [HOME, OTHER]);
    if (partly === 'pending' || !partly.ok) throw new Error('expected data');
    expect(partly.data.open.map((row) => row.key)).toEqual([id(12)]);
    expect(await load(cases(failure(503, 'DATABASE_UNAVAILABLE')), [HOME, OTHER])).toMatchObject({
      ok: false,
      failure: { status: 503 },
    });
  });

  it('says older cases may be missing at the server page size, and runs few reads at a time', async () => {
    const table = api({
      listDiagnosticCases: () => ({
        cases: Array.from({ length: CASE_PAGE }, (_, n) =>
          oneCase(100 + n, '2026-01-01T00:00:00Z'),
        ),
      }),
      listCaseServiceRequests: () => ({ service_requests: [] }),
    });
    const answer = await load(table);
    if (answer === 'pending' || !answer.ok) throw new Error('expected data');
    expect(answer.data.mayHaveOlder).toBe(true);
    expect(table.most()).toBeLessThanOrEqual(4);
  });

  describe('a second load of the same page', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('asks again only for the cases with something open, until the others are old or changed', async () => {
      vi.useFakeTimers();
      let version = 1;
      const table = api({
        listDiagnosticCases: () => ({
          cases: [
            { ...oneCase(10, '2026-01-01T00:00:00Z'), version },
            oneCase(11, '2026-01-02T00:00:00Z'),
            oneCase(12, '2026-01-03T00:00:00Z'),
          ],
        }),
        listCaseServiceRequests: ({ query }) => {
          const { diagnostic_case_id } = query as { diagnostic_case_id: string };
          if (diagnostic_case_id === id(10)) return { service_requests: [] };
          const state = diagnostic_case_id === id(11) ? 'CANCELLED' : 'MATCHING';
          return { service_requests: [request(20, state, '2026-01-05T00:00:00Z')] };
        },
      });
      const settled: SettledCases = new Map();
      const again = async () => {
        table.calls.length = 0;
        const answer = await loadServices(table as never, [HOME], id(9), undefined, settled);
        return { answer, asked: table.calls.filter((one) => one === 'listCaseServiceRequests') };
      };
      const first = await again();
      expect(first.asked).toHaveLength(3);
      const second = await again();
      expect(second.asked).toHaveLength(1);
      expect(second.answer).toEqual(first.answer);
      version = 2;
      expect((await again()).asked).toHaveLength(2);
      vi.advanceTimersByTime(SETTLED_MS);
      expect((await again()).asked).toHaveLength(3);
    });
  });

  it('keeps only an id, a state, a trade and an instant of a listed request', () => {
    const good = request(20, 'MATCHING', '2026-01-03T00:00:00Z');
    expect(
      readListedRequests({
        service_requests: [
          { ...good, requester: 'x' },
          { ...good, id: 'no' },
          { ...good, trade_code: '<b>' },
          { ...good, state_changed_at: 'soon' },
          null,
        ],
      }),
    ).toEqual([
      { id: id(20), state: 'MATCHING', tradeCode: 'PLUMBING', changedAt: '2026-01-03T00:00:00Z' },
    ]);
    expect(readListedRequests(undefined)).toEqual([]);
  });
});

describe('the home passport', () => {
  const property = (address: unknown) =>
    ({
      property_id: id(1),
      address,
      geography: { time_zone: null },
    }) as unknown as PropertyResponse;
  const address = { line1: '1 A St', line2: null, city: 'C', region_code: 'TX', postal_code: '1' };

  it('counts only the steps the server can answer for: the address and the equipment', () => {
    const none = passportProgress({ property: property(address), equipment: [] });
    expect(none).toEqual({ done: 1, steps: 2, equipment: 0, next: 'equipment' });
    expect(passportText(none)).toBe('1 of 2 saved • Add your equipment next');
    const one = passportProgress({ property: property(address), equipment: [{}] as never });
    expect(one.done).toBe(one.steps);
    expect(passportText(one)).toBe('1 equipment item saved');
    const unplaced = passportProgress({ property: property(null), equipment: [{}] as never });
    expect(passportText(unplaced)).toBe('1 of 2 saved • Add your address next');
  });

  it('a home keeps its address line and the zone the server names', () => {
    expect(serviceHomes([property(address)])).toEqual([
      { propertyId: id(1), address: '1 A St, C, TX 1', zone: null },
    ]);
  });
});
