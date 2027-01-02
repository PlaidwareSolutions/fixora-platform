import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/services' }));

import { countOf, mayChangeCount, openCount } from '../../lib/services/open-count';
import type { RequestRow, ServicesView } from '../../lib/services/load';
import { render, testServices } from '../../lib/test-services';
import { ServicesLinkView } from './services-link';
import { ServicesList } from './services-page';

const HOME = { propertyId: 'p', address: '1 A St', zone: 'America/Chicago' };
const ROW: RequestRow = {
  kind: 'request',
  key: 'r',
  home: HOME,
  caseId: 'c',
  at: '2026-01-05T18:00:00Z',
  requestId: 'r',
  tradeCode: 'HVAC',
  outcome: 'scheduled',
  standing: 'open',
  visit: 'scheduled',
  work: undefined,
  window: { startsAt: '2026-01-08T15:00:00Z', endsAt: '2026-01-08T17:00:00Z' },
  windowZone: 'America/Chicago',
};
beforeEach(() => {
  // before the visit of `ROW`
  vi.useFakeTimers({ now: new Date('2026-01-05T12:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});
const show = (view: Partial<ServicesView>, showHome = false): string =>
  render(
    testServices().services,
    <ServicesList
      view={{ open: [], ended: [], mayHaveOlder: false, notRead: false, ...view }}
      showHome={showHome}
      parts={[]}
    />,
  );

describe('the Services page', () => {
  it('a scheduled visit shows its window in the zone the server names, and the home only among several', () => {
    const html = show({ open: [ROW] });
    expect(html).toContain('AC &amp; heat');
    expect(html).toContain('Visit scheduled');
    expect(html).toMatch(/Thursday, January 8.*9:00.*CST/);
    expect(html).not.toContain('1 A St');
    expect(show({ open: [ROW] }, true)).toContain('1 A St');
  });

  it('a cancelled visit never shows the time it had', () => {
    const html = show({ ended: [{ ...ROW, visit: 'cancelled', standing: 'ended' }] });
    expect(html).toContain('Appointment cancelled');
    expect(html).not.toContain('Thursday');
    expect(html).toContain('No open services.');
  });

  it('says when older cases may be missing, and only then', () => {
    expect(show({ open: [ROW], mayHaveOlder: true })).toContain('services-older');
    expect(show({ open: [ROW] })).not.toContain('services-older');
  });
});

describe('a part the server refused', () => {
  it('is said on the page, which then never claims that nothing is open', () => {
    const html = show({ notRead: true });
    expect(html).toContain('data-testid="services-not-read"');
    expect(html).not.toContain('No open services');
    expect(show({ open: [ROW], notRead: true })).toContain('services-not-read');
    expect(show({ open: [ROW] })).not.toContain('services-not-read');
  });
});

describe('the number beside Services', () => {
  const link = (count: number | undefined): string =>
    render(testServices().services, <ServicesLinkView count={count} here={false} />);

  it('is shown only while known and above zero, with a spoken name', () => {
    expect(link(undefined)).not.toContain('badge');
    expect(link(0)).not.toContain('badge');
    expect(link(3)).toContain('3<span class="unseen"> open</span>');
    expect(link(120)).toContain('99+');
  });

  it('is not known while the server may hold older cases, or refused a part', () => {
    const whole = { open: [ROW], mayHaveOlder: false, notRead: false };
    expect(countOf(whole)).toBe(1);
    expect(countOf({ ...whole, mayHaveOlder: true })).toBeUndefined();
    expect(countOf({ ...whole, notRead: true })).toBeUndefined();
  });

  it('tells its readers of a change once, and is dropped where a request can change', () => {
    let told = 0;
    const stop = openCount.subscribe(() => {
      told += 1;
    });
    openCount.set(2);
    openCount.set(2);
    stop();
    openCount.set(undefined);
    expect([told, openCount.get()]).toEqual([1, undefined]);
    expect(
      ['/diagnose/request', '/service/x/complete', '/home', '/services'].map(mayChangeCount),
    ).toEqual([true, true, false, false]);
  });
});

describe('a problem with no request yet', () => {
  const row = (status: string) => ({
    kind: 'case' as const,
    key: 'c',
    home: HOME,
    caseId: 'c',
    at: ROW.at,
    status,
  });

  it('says that one the person never sent waits for them, and calls any other one reported', () => {
    const draft = show({ open: [row('DRAFT')] });
    expect(draft).toContain('Problem not sent yet');
    expect(draft).toContain('Open it to finish');
    const sent = show({ open: [row('SUBMITTED'), row('NEW_STATE')] });
    expect(sent).toContain('Problem reported');
    expect(sent).not.toContain('Open it to finish');
    // a state this app has no words for is left to the progress page, never shown raw
    expect(sent).not.toContain('NEW_STATE');
    expect(sent).toContain('See progress');
  });

  it('says that the result is ready once the server has published it, and not before', () => {
    expect(show({ open: [row('CUSTOMER_DECISION')] })).toContain('Result ready');
    expect(show({ open: [row('PRELIMINARY_RESULT_READY')] })).not.toContain('Result ready');
  });
});
