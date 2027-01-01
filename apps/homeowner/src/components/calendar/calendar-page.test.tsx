import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CalendarVisit, calendarVisits } from '../../lib/calendar/days';
import { render, testServices } from '../../lib/test-services';
import { CalendarContent } from './calendar-page';

const VISITS = calendarVisits({
  open: [
    {
      kind: 'request',
      key: 'r',
      home: { propertyId: 'p', address: '1 A St', zone: 'America/Chicago' },
      caseId: 'c',
      at: '2026-01-05T18:00:00Z',
      requestId: 'r',
      tradeCode: 'PLUMBING',
      outcome: 'scheduled',
      standing: 'open',
      visit: 'scheduled',
      work: undefined,
      window: { startsAt: '2026-01-08T15:00:00Z', endsAt: '2026-01-08T17:00:00Z' },
      windowZone: 'America/Chicago',
    },
  ],
});
const show = (visits: readonly CalendarVisit[], today: string, notRead = false): string =>
  render(
    testServices().services,
    <CalendarContent
      visits={visits}
      today={today}
      parts={[]}
      notRead={notRead}
      mayHaveOlder={false}
    />,
  );

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-01-05T12:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the calendar page', () => {
  it('a visit whose time is over is not shown as one still to come', () => {
    expect(show(VISITS, '2026-01-08')).toMatch(/data-tone="good">Visit scheduled</);
    vi.setSystemTime(new Date('2026-01-08T18:00:00Z'));
    expect(show(VISITS, '2026-01-08')).toMatch(/class="chip">Visit time has passed</);
  });

  it('opens on the visit, with its window in the zone the server names, and says what a copy is', () => {
    const html = show(VISITS, '2026-01-05');
    expect(html).toMatch(/aria-live="polite">Thursday, January 8</);
    expect(html).toMatch(/Plumbing[\s\S]*Visit scheduled[\s\S]*9:00.*CST/);
    expect(html).toContain('href="/diagnose/request?request=r"');
    expect(html).toContain('Thursday, January 8, 1 visit');
    expect(html).toContain('A saved copy does not change by itself.');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/aria-current="date"/g)).toHaveLength(1);
  });

  it('says no more than it knows: the open visits this person booked; Next visit only when one follows', () => {
    const after = show(VISITS, '2026-02-01');
    expect(after).toContain('No open visit on this day.');
    expect(after).toContain('href="/history"');
    expect(after).not.toContain('Next visit');
    const none = show([], '2026-02-01');
    expect(none).toContain('You have not booked a visit that is still open.');
    expect(none).toContain('booked is not shown here.');
  });

  it('while something is not read, no day is said to be free', () => {
    for (const visits of [[], VISITS]) {
      const html = show(visits, '2026-02-01', true);
      expect(html).toContain('data-testid="services-not-read"');
      expect(html).toContain('a visit you booked may be missing on this day');
      expect(html).not.toMatch(/No open visit|not booked a visit/);
    }
  });
});
