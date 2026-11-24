import { describe, expect, test } from 'vitest';

import {
  type BlockValues,
  blockContextOf,
  blockFactsOf,
  blockWindows,
  instantAt,
  isTimeZone,
  localDateOf,
  weekdayOf,
} from './booking-blocks.js';

/**
 * FIX-FUL-006 plan D-2, D-3: the wall clock of the booking blocks in the region's zone. The values
 * below are TEST DATA in the decided shape (OD-W4-17), never code constants of the system.
 */
const CHICAGO = 'America/Chicago';
const at = (iso: string) => new Date(iso);
const VALUES: BlockValues = {
  morningStartMinute: 480,
  morningEndMinute: 720,
  afternoonStartMinute: 720,
  afternoonEndMinute: 1020,
  offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'],
};
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe('instantAt: a wall-clock time in a zone is one instant, or none', () => {
  test('standard and daylight time in Chicago', () => {
    expect(iso(instantAt({ year: 2026, month: 11, day: 24 }, 480, CHICAGO))).toBe(
      '2026-11-24T14:00:00.000Z',
    );
    expect(iso(instantAt({ year: 2026, month: 7, day: 1 }, 480, CHICAGO))).toBe(
      '2026-07-01T13:00:00.000Z',
    );
  });

  test('March 2027: the day before, the day of and the day after the change', () => {
    expect(iso(instantAt({ year: 2027, month: 3, day: 13 }, 480, CHICAGO))).toBe(
      '2027-03-13T14:00:00.000Z',
    );
    expect(iso(instantAt({ year: 2027, month: 3, day: 14 }, 480, CHICAGO))).toBe(
      '2027-03-14T13:00:00.000Z',
    );
    expect(iso(instantAt({ year: 2027, month: 3, day: 15 }, 720, CHICAGO))).toBe(
      '2027-03-15T17:00:00.000Z',
    );
    // 2:30 am does not exist on 14 March 2027 in Chicago
    expect(instantAt({ year: 2027, month: 3, day: 14 }, 150, CHICAGO)).toBeNull();
  });

  test('November 2026: the day before, the day of and the day after the change', () => {
    expect(iso(instantAt({ year: 2026, month: 10, day: 31 }, 1020, CHICAGO))).toBe(
      '2026-10-31T22:00:00.000Z',
    );
    expect(iso(instantAt({ year: 2026, month: 11, day: 1 }, 480, CHICAGO))).toBe(
      '2026-11-01T14:00:00.000Z',
    );
    expect(iso(instantAt({ year: 2026, month: 11, day: 2 }, 480, CHICAGO))).toBe(
      '2026-11-02T14:00:00.000Z',
    );
    // 1:30 am happens twice on 1 November 2026 in Chicago: neither is chosen
    expect(instantAt({ year: 2026, month: 11, day: 1 }, 90, CHICAGO)).toBeNull();
  });

  test('UTC has no change; a minute outside the day is no instant', () => {
    expect(iso(instantAt({ year: 2027, month: 3, day: 14 }, 150, 'UTC'))).toBe(
      '2027-03-14T02:30:00.000Z',
    );
    expect(instantAt({ year: 2027, month: 3, day: 14 }, 1440, 'UTC')).toBeNull();
    expect(instantAt({ year: 2027, month: 3, day: 14 }, -1, 'UTC')).toBeNull();
  });
});

describe('blockFactsOf: the policy context of a window', () => {
  test('a morning block in standard time and the afternoon block across the March change', () => {
    expect(
      blockFactsOf(
        { startsAt: at('2026-11-24T14:00:00Z'), endsAt: at('2026-11-24T18:00:00Z') },
        CHICAGO,
      ),
    ).toEqual({ weekday: 'TUE', startMinute: 480, endMinute: 720, wallClockExact: true });
    expect(
      blockFactsOf(
        { startsAt: at('2027-03-15T17:00:00Z'), endsAt: at('2027-03-15T22:00:00Z') },
        CHICAGO,
      ),
    ).toEqual({ weekday: 'MON', startMinute: 720, endMinute: 1020, wallClockExact: true });
  });

  test('the same instants read one hour apart on either side of the November change', () => {
    // 13:00Z is 8 am on Saturday 31 October (CDT) but 7 am on Monday 2 November (CST)
    expect(
      blockFactsOf(
        { startsAt: at('2026-10-31T13:00:00Z'), endsAt: at('2026-10-31T17:00:00Z') },
        CHICAGO,
      ).startMinute,
    ).toBe(480);
    expect(
      blockFactsOf(
        { startsAt: at('2026-11-02T13:00:00Z'), endsAt: at('2026-11-02T17:00:00Z') },
        CHICAGO,
      ).startMinute,
    ).toBe(420);
  });

  test('a next-day end counts from the start date; an inexact or repeated instant is not exact', () => {
    expect(
      blockFactsOf(
        { startsAt: at('2026-11-24T22:00:00Z'), endsAt: at('2026-11-25T08:00:00Z') },
        CHICAGO,
      ).endMinute,
    ).toBe(1440 + 120);
    expect(
      blockFactsOf(
        { startsAt: at('2026-11-24T14:00:30Z'), endsAt: at('2026-11-24T18:00:00Z') },
        CHICAGO,
      ).wallClockExact,
    ).toBe(false);
    expect(
      blockFactsOf(
        { startsAt: at('2026-11-24T14:00:00.500Z'), endsAt: at('2026-11-24T18:00:00Z') },
        CHICAGO,
      ).wallClockExact,
    ).toBe(false);
    // 1:00 am CDT on 1 November 2026 (06:00Z) is a repeated wall time
    expect(
      blockFactsOf(
        { startsAt: at('2026-11-01T06:00:00Z'), endsAt: at('2026-11-01T10:00:00Z') },
        CHICAGO,
      ).wallClockExact,
    ).toBe(false);
  });

  test('blockContextOf lists every window in order', () => {
    const context = blockContextOf(
      [
        { startsAt: at('2026-11-24T14:00:00Z'), endsAt: at('2026-11-24T18:00:00Z') },
        { startsAt: at('2026-11-25T18:00:00Z'), endsAt: at('2026-11-25T23:00:00Z') },
      ],
      CHICAGO,
    );
    expect(context.windows.map((w) => [w.weekday, w.startMinute, w.endMinute])).toEqual([
      ['TUE', 480, 720],
      ['WED', 720, 1020],
    ]);
  });
});

describe('blockWindows: the candidate blocks of the dates in range', () => {
  test('every date from the first to the last, both blocks, offered weekdays only', () => {
    const blocks = blockWindows({
      from: at('2026-11-24T16:00:00Z'),
      through: at('2026-11-30T16:00:00Z'),
      zone: CHICAGO,
      values: { ...VALUES, offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] },
    });
    // Tuesday 24 to Monday 30 November, Sunday 29 left out: 6 dates x 2
    expect(blocks).toHaveLength(12);
    expect(blocks.map((b) => localDateOf(b.startsAt, CHICAGO).day)).not.toContain(29);
    expect([iso(blocks[0]?.startsAt ?? null), blocks[0]?.part]).toEqual([
      '2026-11-24T14:00:00.000Z',
      'MORNING',
    ]);
    expect([iso(blocks[1]?.endsAt ?? null), blocks[1]?.part]).toEqual([
      '2026-11-24T23:00:00.000Z',
      'AFTERNOON',
    ]);
  });

  test('across the March and November changes the blocks keep their wall-clock hours', () => {
    const spring = blockWindows({
      from: at('2027-03-13T06:00:00Z'),
      through: at('2027-03-15T06:00:00Z'),
      zone: CHICAGO,
      values: VALUES,
    });
    expect(spring.filter((b) => b.part === 'MORNING').map((b) => iso(b.startsAt))).toEqual([
      '2027-03-13T14:00:00.000Z',
      '2027-03-14T13:00:00.000Z',
      '2027-03-15T13:00:00.000Z',
    ]);
    const autumn = blockWindows({
      from: at('2026-10-31T06:00:00Z'),
      through: at('2026-11-02T07:00:00Z'),
      zone: CHICAGO,
      values: VALUES,
    });
    expect(autumn.filter((b) => b.part === 'AFTERNOON').map((b) => iso(b.endsAt))).toEqual([
      '2026-10-31T22:00:00.000Z',
      '2026-11-01T23:00:00.000Z',
      '2026-11-02T23:00:00.000Z',
    ]);
    // every generated block reads back as the block it was made from
    for (const block of [...spring, ...autumn]) {
      const facts = blockFactsOf(block, CHICAGO);
      expect(facts.wallClockExact).toBe(true);
      expect([facts.startMinute, facts.endMinute]).toEqual(
        block.part === 'MORNING' ? [480, 720] : [720, 1020],
      );
    }
  });

  test('a block whose boundary is in a skipped or repeated hour is not generated', () => {
    const blocks = blockWindows({
      from: at('2027-03-14T06:00:00Z'),
      through: at('2027-03-14T06:00:00Z'),
      zone: CHICAGO,
      values: { ...VALUES, morningStartMinute: 150, morningEndMinute: 480 },
    });
    expect(blocks.map((b) => b.part)).toEqual(['AFTERNOON']);
  });
});

test('zones: an IANA zone is known; anything else is no zone', () => {
  expect(isTimeZone(CHICAGO)).toBe(true);
  expect(isTimeZone('UTC')).toBe(true);
  expect(isTimeZone('Mars/Olympus')).toBe(false);
  expect(isTimeZone('')).toBe(false);
  expect(isTimeZone(null)).toBe(false);
  expect(weekdayOf({ year: 2026, month: 11, day: 24 })).toBe('TUE');
});
