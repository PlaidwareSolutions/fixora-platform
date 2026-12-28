import { describe, expect, test } from 'vitest';

import { selectCandidates } from './eligibility.js';
import type { EligibilityFinding } from './eligibility.js';
import { compareFacts, rankFindings } from './ranking.js';
import { earliestArrival, hasTimeLeft, lastArrivalStart, windowStats } from './windows.js';

const at = (iso: string) => new Date(iso);
const w = (a: string, b: string) => ({ startsAt: at(a), endsAt: at(b) });
const NOW = at('2026-11-10T12:00:00Z');
const REQUEST = '11111111-1111-4111-8111-111111111111';
const tech = (n: number) => `00000000-0000-4000-8000-00000000000${String(n)}`;

describe('windowStats (rolling clock, rounding toward refusal)', () => {
  test('numbers of one window', () => {
    expect(windowStats(NOW, [w('2026-11-11T12:00:00Z', '2026-11-11T16:00:00Z')])).toEqual({
      windowCount: 1,
      earliestStartMinutesAhead: 1440,
      latestStartMinutesAhead: 1440,
      shortestWindowMinutes: 240,
    });
  });
  test('a start one second short of 24h reads as 1439 minutes (too soon)', () => {
    const stats = windowStats(NOW, [w('2026-11-11T11:59:01Z', '2026-11-11T16:00:00Z')]);
    expect(stats.earliestStartMinutesAhead).toBe(1439);
  });
  test('a start one second past the horizon rounds up (too far)', () => {
    const stats = windowStats(NOW, [w('2026-11-24T12:00:01Z', '2026-11-24T16:00:00Z')]);
    expect(stats.latestStartMinutesAhead).toBe(20161);
  });
  test('no windows, unordered windows and too many windows are refused', () => {
    expect(() => windowStats(NOW, [])).toThrow(TypeError);
    expect(() => windowStats(NOW, [w('2026-11-11T16:00:00Z', '2026-11-11T12:00:00Z')])).toThrow();
    const many = Array.from({ length: 21 }, () =>
      w('2026-11-11T12:00:00Z', '2026-11-11T16:00:00Z'),
    );
    expect(() => windowStats(NOW, many)).toThrow();
  });
});

describe('earliestArrival', () => {
  const home = [w('2026-11-12T09:00:00Z', '2026-11-12T17:00:00Z')];
  test('starts at the later of the two windows, entirely inside both', () => {
    const s = earliestArrival({
      homeowner: home,
      technician: [w('2026-11-12T10:00:00Z', '2026-11-12T18:00:00Z')],
      busy: [],
      notBefore: NOW,
      arrivalMinutes: 120,
    });
    expect(s?.toISOString()).toBe('2026-11-12T10:00:00.000Z');
  });
  test('skips a busy interval and takes the first free gap that fits', () => {
    const s = earliestArrival({
      homeowner: home,
      technician: [w('2026-11-12T09:00:00Z', '2026-11-12T17:00:00Z')],
      busy: [w('2026-11-12T09:00:00Z', '2026-11-12T12:00:00Z')],
      notBefore: NOW,
      arrivalMinutes: 120,
    });
    expect(s?.toISOString()).toBe('2026-11-12T12:00:00.000Z');
  });
  test('a gap shorter than the window is not feasible', () => {
    const s = earliestArrival({
      homeowner: home,
      technician: [w('2026-11-12T09:00:00Z', '2026-11-12T11:00:00Z')],
      busy: [w('2026-11-12T09:30:00Z', '2026-11-12T10:00:00Z')],
      notBefore: NOW,
      arrivalMinutes: 120,
    });
    expect(s).toBeNull();
  });
  test('the window must lie inside ONE homeowner window (two adjacent gaps do not combine)', () => {
    const s = earliestArrival({
      homeowner: [
        w('2026-11-12T09:00:00Z', '2026-11-12T10:00:00Z'),
        w('2026-11-12T10:30:00Z', '2026-11-12T11:30:00Z'),
      ],
      technician: [w('2026-11-12T09:00:00Z', '2026-11-12T12:00:00Z')],
      busy: [],
      notBefore: NOW,
      arrivalMinutes: 120,
    });
    expect(s).toBeNull();
  });
});

describe('compareFacts: ties with no history never produce NaN (F2)', () => {
  const a = {
    technicianId: tech(1),
    earliestArrival: at('2026-11-12T10:00:00Z'),
    lastOfferedAt: null,
  };
  const b = {
    technicianId: tech(2),
    earliestArrival: at('2026-11-12T10:00:00Z'),
    lastOfferedAt: null,
  };
  test('equal arrival and no offer history: the id decides, in both input orders', () => {
    expect(Number.isNaN(compareFacts(a, b))).toBe(false);
    expect([a, b].sort(compareFacts).map((f) => f.technicianId)).toEqual([tech(1), tech(2)]);
    expect([b, a].sort(compareFacts).map((f) => f.technicianId)).toEqual([tech(1), tech(2)]);
  });
  test('two technicians with no feasible window tie without NaN, then the id decides', () => {
    const x = { ...a, earliestArrival: null };
    const y = { ...b, earliestArrival: null };
    expect(Number.isNaN(compareFacts(x, y))).toBe(false);
    expect([y, x].sort(compareFacts).map((f) => f.technicianId)).toEqual([tech(1), tech(2)]);
  });
});

describe('rankFindings and eligibility-before-ranking (invariants 1 and 4)', () => {
  const finding = (n: number, outcome: 'ELIGIBLE' | 'INELIGIBLE'): EligibilityFinding => ({
    technicianId: tech(n),
    serviceRequestId: REQUEST,
    outcome,
    blocks: outcome === 'ELIGIBLE' ? [] : ['CREDENTIAL'],
    evaluatedAt: NOW,
  });
  const facts = (table: Record<string, [string | null, string | null]>) => (id: string) => {
    const [arrival, offered] = table[id] ?? [null, null];
    return {
      technicianId: id,
      earliestArrival: arrival === null ? null : at(arrival),
      lastOfferedAt: offered === null ? null : at(offered),
    };
  };

  test('soonest first; ties by least recently offered (never offered first); then id', () => {
    const ranked = rankFindings(
      [
        finding(1, 'ELIGIBLE'),
        finding(2, 'ELIGIBLE'),
        finding(3, 'ELIGIBLE'),
        finding(4, 'ELIGIBLE'),
      ],
      facts({
        [tech(1)]: ['2026-11-12T12:00:00Z', '2026-11-01T00:00:00Z'],
        [tech(2)]: ['2026-11-12T10:00:00Z', null],
        [tech(3)]: ['2026-11-12T12:00:00Z', null],
        [tech(4)]: [null, null],
      }),
    );
    const byTech = Object.fromEntries(ranked.map((r) => [r.finding.technicianId, r.rank]));
    expect(byTech).toEqual({ [tech(1)]: 3, [tech(2)]: 1, [tech(3)]: 2, [tech(4)]: null });
  });

  test('a better rank never admits an ineligible technician', () => {
    const entries = rankFindings(
      [finding(1, 'INELIGIBLE'), finding(2, 'ELIGIBLE')],
      facts({
        [tech(1)]: ['2026-11-12T08:00:00Z', null],
        [tech(2)]: ['2026-11-12T16:00:00Z', null],
      }),
    );
    const selection = selectCandidates(entries, { serviceRequestId: REQUEST, now: NOW });
    expect(selection.admitted.map((a) => a.technicianId)).toEqual([tech(2)]);
    expect(selection.refused.map((r) => r.technicianId)).toEqual([tech(1)]);
  });
});

describe('the time left in the times booked', () => {
  const span = (from: string, to: string) => ({
    startsAt: new Date(`2026-11-12T${from}Z`),
    endsAt: new Date(`2026-11-12T${to}Z`),
  });

  test('is the rule of the earliest arrival, for every moment around its ends', () => {
    const sets = [
      [span('09:00:00', '17:00:00')],
      // the last one is too short for a visit
      [span('09:00:00', '12:00:00'), span('16:00:00', '17:00:00')],
      [span('13:00:00', '15:00:00'), span('09:00:00', '11:30:00')],
      [span('09:00:00', '10:00:00')],
      [],
    ];
    for (const homeowner of sets) {
      const last = lastArrivalStart(homeowner, 120);
      const around = (last ?? span('09:00:00', '10:00:00').startsAt).getTime();
      for (const by of [-86_400_000, -1, 0, 1, 86_400_000]) {
        const now = new Date(around + by);
        const found = earliestArrival({
          homeowner,
          technician: homeowner,
          busy: [],
          notBefore: now,
          arrivalMinutes: 120,
        });
        expect(hasTimeLeft(homeowner, now, 120)).toBe(found !== null);
      }
    }
  });
});
