import { describe, expect, it } from 'vitest';

import {
  addDays,
  addMonths,
  dayNumber,
  dayTitle,
  monthOf,
  monthTitle,
  nextDay,
  weekOf,
} from './week';

describe('calendar days', () => {
  it('a week runs Monday to Sunday, also across a year, for every day in it', () => {
    const week = ['28', '29', '30', '31'].map((d) => `2026-12-${d}`);
    const whole = [...week, '2027-01-01', '2027-01-02', '2027-01-03'];
    for (const day of whole) expect(weekOf(day)).toEqual(whole);
  });
  it('steps by days through a leap day and the clock changes of a zone', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-07', 7)).toBe('2026-03-14');
    expect(addDays('2026-11-02', -7)).toBe('2026-10-26');
  });
  it('steps by months and stays on the last day of a shorter one', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-01-15', -1)).toBe('2026-12-15');
    expect(addMonths('2026-12-31', 1)).toBe('2027-01-31');
  });
  it('a month is shown in whole weeks that hold each of its days once', () => {
    for (const key of ['2026-02-10', '2026-12-26', '2027-02-01', '2027-08-31']) {
      const days = monthOf(key);
      const month = key.slice(0, 7);
      const last = new Date(
        Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0),
      ).getUTCDate();
      expect(days.length % 7, key).toBe(0);
      expect(new Set(days).size, key).toBe(days.length);
      expect(
        days.filter((d) => d.startsWith(month)),
        key,
      ).toHaveLength(last);
      expect(weekOf(days[0] ?? '')[0], key).toBe(days[0]);
    }
  });
  it('names days and months', () => {
    expect(monthTitle('2026-12-05')).toBe('December 2026');
    expect(dayTitle('2026-12-05')).toBe('Sat, Dec 5');
    expect(dayNumber('2026-12-05')).toBe('5');
  });
  it('the next day is the soonest later one, whatever the order given', () => {
    const days = ['2027-01-04', '2026-12-26', '2026-12-29'];
    expect(nextDay(days, '2026-12-26')).toBe('2026-12-29');
    expect(nextDay(days, '2026-12-26', true)).toBe('2026-12-26');
    expect(nextDay(days, '2027-01-04')).toBeUndefined();
    expect(nextDay([], '2027-01-04', true)).toBeUndefined();
  });
});
