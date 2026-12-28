import { describe, expect, it } from 'vitest';

import type { RequestRow } from '../services/load';
import {
  addDays,
  calendarVisits,
  dayOf,
  dayText,
  firstDay,
  isDay,
  isNearDay,
  nextVisitDay,
  todayZone,
  weekOf,
} from './days';
import { calendarFile, calendarFileName } from './file';

const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  kind: 'request',
  key: 'r1',
  home: { propertyId: 'p', address: '1 A St, Unit 2; Fixtureville', zone: 'America/Chicago' },
  caseId: 'c',
  at: '2026-01-05T18:00:00Z',
  requestId: 'r1',
  tradeCode: 'HVAC',
  outcome: 'scheduled',
  standing: 'open',
  visit: 'scheduled',
  work: undefined,
  window: { startsAt: '2026-01-09T02:00:00Z', endsAt: '2026-01-09T04:00:00Z' },
  windowZone: 'America/Chicago',
  ...over,
});
const visits = (...rows: RequestRow[]) => calendarVisits({ open: rows });

describe('the days of the calendar', () => {
  it('a visit stands on the day its window starts in the zone the server names', () => {
    expect(visits(row())[0]?.day).toBe('2026-01-08');
    expect(visits(row({ windowZone: 'UTC' }))[0]?.day).toBe('2026-01-09');
    expect(dayOf(new Date('2026-01-01T05:59:00Z'), 'America/Chicago')).toBe('2025-12-31');
  });

  it('holds only visits the server placed: no case, no visit without a window, none that ended', () => {
    expect(visits(row({ window: undefined }))).toEqual([]);
    for (const visit of ['cancelled', 'closed', 'replaced', 'unscheduled', 'neutral'] as const)
      expect(visits(row({ visit })), visit).toEqual([]);
    expect(visits(row({ visit: undefined }))).toEqual([]);
    for (const visit of ['scheduled', 'enroute', 'arrived'] as const)
      expect(visits(row({ visit })), visit).toHaveLength(1);
    expect(
      calendarVisits({
        open: [{ kind: 'case', key: 'c', home: row().home, caseId: 'c', at: '', status: 'DRAFT' }],
      }),
    ).toEqual([]);
  });

  it('weeks start on Monday and cross months and years; a daylight change moves no day', () => {
    expect(weekOf('2026-01-01')).toEqual([
      '2025-12-29',
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
    ]);
    expect(weekOf('2026-01-04')[0]).toBe('2025-12-29');
    expect(weekOf('2026-01-05')[0]).toBe('2026-01-05');
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(dayText('2026-01-08', { weekday: 'long', day: 'numeric' })).toContain('Thursday');
    expect(['2026-02-30', '', '2026-1-1', 'x'].map(isDay)).toEqual([false, false, false, false]);
  });

  it('a year half typed is no date to move to; a date some years away is', () => {
    const near = (value: string) => isNearDay(value, '2026-06-15');
    expect(['0002-06-15', '0202-06-15', '', '2026-02-30', '2037-01-01'].filter(near)).toEqual([]);
    const meant = ['2016-01-01', '2026-06-15', '2036-12-31'];
    expect(meant.filter(near)).toEqual(meant);
  });

  it('today is read in the zone of the first home in use, never of an archived one', () => {
    const home = (status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED', time_zone: string | null) => ({
      status,
      geography: { time_zone },
    });
    expect(
      todayZone([
        home('ARCHIVED', 'Pacific/Honolulu'),
        home('DRAFT', null),
        home('ACTIVE', 'America/Chicago'),
      ]),
    ).toBe('America/Chicago');
    expect(todayZone([home('ARCHIVED', 'Pacific/Honolulu')])).toBeUndefined();
    expect(todayZone([])).toBeUndefined();
  });

  it('opens on the first visit from today on, else today; the next visit is a later day', () => {
    const list = visits(
      row({
        requestId: 'late',
        window: { startsAt: '2026-01-20T15:00:00Z', endsAt: '2026-01-20T17:00:00Z' },
      }),
      row(),
    );
    expect(list.map((one) => one.requestId)).toEqual(['r1', 'late']);
    expect(firstDay(list, '2026-01-01')).toBe('2026-01-08');
    expect(firstDay(list, '2026-01-09')).toBe('2026-01-20');
    expect(firstDay(list, '2026-02-01')).toBe('2026-02-01');
    expect(nextVisitDay(list, '2026-01-08')).toBe('2026-01-20');
    expect(nextVisitDay(list, '2026-01-20')).toBeUndefined();
  });
});

describe('the calendar file', () => {
  const visit = visits(row())[0];
  if (visit === undefined) throw new Error('no visit');
  const file = calendarFile(visit, new Date('2026-01-06T00:00:00.123Z'));

  it('is one event with the window in UTC, the trade and the home, escaped', () => {
    expect(file.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(file).toContain('\r\nDTSTAMP:20260106T000000Z\r\n');
    expect(file).toContain('\r\nDTSTART:20260109T020000Z\r\n');
    expect(file).toContain('\r\nDTEND:20260109T040000Z\r\n');
    expect(file).toContain('\r\nSUMMARY:Fixora visit: AC & heat\r\n');
    expect(file).toContain('LOCATION:1 A St\\, Unit 2\\; Fixtureville\r\n');
    expect(file.replace(/\r\n /g, '')).toContain('does not change by itself');
    expect(file).not.toContain('VALARM');
    expect(calendarFileName(visit)).toBe('fixora-visit-2026-01-08.ics');
  });

  it('an address cannot add a line, and no line is longer than 75 octets', () => {
    const [bad] = visits(
      row({
        home: { propertyId: 'p', address: `${'é'.repeat(80)}\r\nBEGIN:VALARM\n\\`, zone: null },
      }),
    );
    if (bad === undefined) throw new Error('no visit');
    const text = calendarFile(bad, new Date(0));
    const lines = text.split('\r\n');
    expect(lines).not.toContain('BEGIN:VALARM');
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    for (const line of lines) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });
});
