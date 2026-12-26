import { describe, expect, it } from 'vitest';

import { type CalendarEntry, calendarFile } from './calendar-file';

const NOW = Date.parse('2026-12-25T10:00:00.123Z');
const entry = (over: Partial<CalendarEntry> = {}): CalendarEntry => ({
  uid: 'a1@fixora',
  sequence: 3,
  title: 'Fixora • Plumbing',
  description: 'Arrive inside this window.',
  startsAt: '2026-12-29T15:30:00.000Z',
  endsAt: '2026-12-29T11:30:00-06:00',
  ...over,
});
const unfold = (file: string): string[] => file.replace(/\r\n /g, '').split('\r\n');

describe('the calendar file', () => {
  it('is one event in UTC, ended by CRLF lines', () => {
    const file = calendarFile(entry(), NOW) ?? '';
    expect(file.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(file.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const lines = unfold(file);
    expect(lines).toContain('DTSTAMP:20261225T100000Z');
    expect(lines).toContain('DTSTART:20261229T153000Z');
    expect(lines).toContain('DTEND:20261229T173000Z');
    expect(lines).toContain('SUMMARY:Fixora • Plumbing');
    expect(lines).toContain('SEQUENCE:3');
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
  });
  it('no text can end its line and add a property', () => {
    const file =
      calendarFile(entry({ title: 'A;b,c\\d\r\nLOCATION:1 Main\u0000St\nX' }), NOW) ?? '';
    expect(unfold(file)).toContain('SUMMARY:A\\;b\\,c\\\\d\\nLOCATION:1 MainSt\\nX');
    expect(unfold(file).some((l) => l.startsWith('LOCATION'))).toBe(false);
  });
  it('folds at 75 octets and never inside a character', () => {
    const title = '•é😀'.repeat(60);
    const file = calendarFile(entry({ title }), NOW) ?? '';
    for (const line of file.split('\r\n'))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(unfold(file)).toContain(`SUMMARY:${title}`);
  });
  it('there is no file for a window that is not two instants in order', () => {
    expect(calendarFile(entry({ startsAt: 'soon' }), NOW)).toBeUndefined();
    expect(calendarFile(entry({ endsAt: '' }), NOW)).toBeUndefined();
    expect(calendarFile(entry({ endsAt: entry().startsAt }), NOW)).toBeUndefined();
  });
});
