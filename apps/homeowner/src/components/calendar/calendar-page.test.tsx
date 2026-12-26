import { describe, expect, it } from 'vitest';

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

describe('the calendar page', () => {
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

  it('a day without a visit says so; nothing scheduled at all says that; Next visit only when one follows', () => {
    const after = show(VISITS, '2026-02-01');
    expect(after).toContain('No visit on this day.');
    expect(after).not.toContain('Next visit');
    expect(show([], '2026-02-01')).toContain('No visit is scheduled yet.');
  });

  it('a home that was not read is named', () => {
    expect(show([], '2026-02-01', true)).toContain('data-testid="services-not-read"');
  });
});
