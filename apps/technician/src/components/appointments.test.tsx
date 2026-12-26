import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { AppointmentView } from '../lib/appointments';
import { AppointmentCard, WindowText } from './appointments';

const row = (over: Partial<AppointmentView> = {}): AppointmentView => ({
  id: 'a1',
  state: 'SCHEDULED',
  startsAt: '2030-01-05T15:00:00Z',
  endsAt: '2030-01-05T17:00:00Z',
  version: 1,
  requestId: 'REQUEST-ID-NEVER-SHOWN',
  allowed: [],
  disclosure: { address: '12 Elm St', contactName: 'Pat', contactPhone: '555-0100' },
  timeZone: null,
  ...over,
});

describe('the schedule row (FIX-TECH-004)', () => {
  it('shows the server window in UTC, the state in words and a link; never the address, contact or request id', () => {
    const html = renderToStaticMarkup(<AppointmentCard appointment={row()} />);
    expect(html.replace(/<[^>]+>/g, '')).toContain('Sat, Jan 5, 3:00 PM to 5:00 PM UTC');
    expect(html).toContain('dateTime="2030-01-05T15:00:00Z"');
    expect(html.replace(/<[^>]+>/g, '')).toContain('Scheduled.');
    expect(html).toContain('href="/schedule/a1"');
    expect(html).not.toMatch(/Elm St|Pat|555-0100|REQUEST-ID|<button/);
  });
  it('a hostile id is encoded into one path segment of the link', () => {
    const html = renderToStaticMarkup(
      <AppointmentCard appointment={row({ id: '../x?y=1#z"><b>' })} />,
    );
    expect(html).toContain('href="/schedule/..%2Fx%3Fy%3D1%23z%22%3E%3Cb%3E"');
    expect(html).not.toContain('<b>');
  });
  it('an unknown or hostile state reads the fallback, never the word', () => {
    const html = renderToStaticMarkup(
      <AppointmentCard appointment={row({ state: '__proto__' })} />,
    );
    expect(html).toContain('this app does not recognise');
    expect(html).not.toContain('__proto__');
  });
  it('a missing window is said plainly', () => {
    const html = renderToStaticMarkup(
      <WindowText appointment={row({ startsAt: null, endsAt: null })} />,
    );
    expect(html).toContain('No arrival window yet');
  });
});
