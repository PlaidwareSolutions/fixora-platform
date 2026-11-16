import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Settled } from '../lib/appointment-actions';
import type { AppointmentView } from '../lib/appointments';
import { type Detail, DetailBody, announcementOf, takesFocus } from './appointment-detail';

const appt = (over: Partial<AppointmentView> = {}): AppointmentView => ({
  id: 'a1',
  state: 'SCHEDULED',
  startsAt: '2030-01-05T15:00:00Z',
  endsAt: '2030-01-05T17:00:00Z',
  version: 1,
  requestId: '99999999-9999-4999-8999-999999999999',
  allowed: [],
  disclosure: null,
  ...over,
});
const handlers = {
  openForm: () => undefined,
  closeForm: () => undefined,
  submitReschedule: () => undefined,
  submitCancel: () => undefined,
  check: () => undefined,
  reload: () => undefined,
};
const html = (detail: Detail, area: string | null | undefined = '77406') =>
  renderToStaticMarkup(<DetailBody detail={detail} area={area} handlers={handlers} />);
const ready = (a = appt()): Detail => ({ phase: 'ready', appointment: a, form: 'none' });

describe('the appointment detail (FIX-TECH-004)', () => {
  it('shows window, state and area; with no server section there is no address, contact or action', () => {
    const out = html(ready());
    expect(out).toContain('Arrival window (UTC)');
    expect(out).toContain('Sat, Jan 5, 3:00 PM UTC');
    expect(out).toContain('Scheduled.');
    expect(out).toContain('77406');
    expect(out).toContain('No address or contact is shown here.');
    expect(out).not.toMatch(/has not sent/);
    expect(out).not.toMatch(/data-testid="appointment-(address|contact)/);
    expect(out).toContain('data-testid="no-actions"');
    // the request id is in the brief link's path and nowhere on the screen (FIX-TECH-006)
    expect(out).toContain('href="/jobs/99999999-9999-4999-8999-999999999999/brief"');
    expect(out.replace(/href="[^"]*"/g, '')).not.toMatch(/<button|99999999/);
  });
  it('draws no brief link, and does not crash, when the request id is not a UUID', () => {
    for (const requestId of ['a\uD800', '..', '', 'REQUEST-ID']) {
      const out = html({ phase: 'ready', appointment: appt({ requestId }), form: 'none' });
      expect(out).not.toContain('open-brief');
      expect(out).not.toContain('/jobs/');
    }
  });
  it('an unstated area is stated as unstated; a pending area reads loading', () => {
    expect(html(ready(), null)).toContain('Area not stated');
    expect(
      renderToStaticMarkup(<DetailBody detail={ready()} area={undefined} handlers={handlers} />),
    ).toContain('Loading');
  });
  it('address and contact appear exactly when the view carries them, as text', () => {
    const out = html(
      ready(
        appt({
          disclosure: {
            address: '12 <b>Elm</b> St',
            contactName: undefined,
            contactPhone: '555-0100',
          },
        }),
      ),
    );
    expect(out).toContain('data-testid="appointment-address"');
    expect(out).toContain('12 &lt;b&gt;Elm&lt;/b&gt; St');
    expect(out).toContain('555-0100');
    expect(out).not.toContain('appointment-contact-name');
    expect(out).not.toContain('No address or contact is shown here.');
  });
  it('actions render only for what the server response allows', () => {
    expect(html(ready(appt({ allowed: ['CANCEL'] })))).toMatch(/data-testid="cancel"/);
    expect(html(ready(appt({ allowed: ['CANCEL'] })))).not.toMatch(/data-testid="reschedule"/);
    const both = html(ready(appt({ allowed: ['RESCHEDULE', 'CANCEL'] })));
    expect(both).toMatch(/data-testid="reschedule"/);
    expect(both).toMatch(/data-testid="cancel"/);
    for (const state of ['SCHEDULED', 'CONFIRMED', 'UNSCHEDULED']) {
      expect(html(ready(appt({ state }))), state).not.toMatch(/data-testid="(reschedule|cancel)"/);
    }
  });
  it('the reschedule form labels its inputs UTC and sends nothing by itself', () => {
    const out = html({
      phase: 'ready',
      appointment: appt({ allowed: ['RESCHEDULE'] }),
      form: 'reschedule',
    });
    expect(out).toContain('New start (UTC)');
    expect(out).toContain('type="datetime-local"');
    expect(out).toContain('nothing changes until it confirms');
  });
  it('the cancel form offers only the listed reasons and no free text', () => {
    const out = html({
      phase: 'ready',
      appointment: appt({ allowed: ['CANCEL'] }),
      form: 'cancel',
    });
    expect(out).toContain('I have a scheduling conflict');
    expect(out).toContain('Another reason');
    expect(out).not.toMatch(/<textarea|type="text"/);
  });
  it('sending and unconfirmed are not final', () => {
    const sending = html({ phase: 'sending', appointment: appt(), action: 'cancel' });
    expect(sending).toContain('It is not confirmed yet');
    expect(sending).not.toContain('Fixora confirmed it');
    const lost = html({ phase: 'unconfirmed', appointment: appt(), action: 'reschedule' });
    expect(lost).toContain('It is not final');
    expect(lost).toContain('Check with Fixora');
  });
  it('each settled state reads in its own words, claiming no reason the code does not prove', () => {
    const settled = (s: Settled) => html({ phase: 'settled', appointment: appt(), settled: s });
    expect(settled({ kind: 'limit' })).toContain('allowance is used up');
    expect(settled({ kind: 'overlap' })).toContain('overlaps another appointment');
    const invalid = settled({ kind: 'window_invalid' });
    expect(invalid).toContain('did not accept that window');
    expect(invalid).not.toMatch(/too soon|too far|short|lead/i);
    const changed = settled({ kind: 'changed', appointment: appt({ state: 'CANCELLED' }) });
    expect(changed).toContain('Fixora did not accept that request');
    expect(changed).not.toContain('This appointment changed');
    expect(changed).toContain('Cancelled.');
    expect(changed).not.toMatch(/because (you|the homeowner)|homeowner cancelled/i);
    const done = settled({ kind: 'cancelled', appointment: appt({ state: 'CANCELLED' }) });
    expect(done).toContain('Cancelled. Fixora confirmed it.');
    expect(done).toContain('Cancelled.');
  });
  it('announces states through a mounted live region and moves focus when controls are replaced', () => {
    expect(html({ phase: 'loading' })).toContain('data-testid="live-region"');
    expect(announcementOf({ phase: 'sending', appointment: appt(), action: 'cancel' })).toContain(
      'not confirmed',
    );
    expect(announcementOf(ready())).toBe('');
    expect(takesFocus(ready())).toBe(false);
    expect(takesFocus({ phase: 'sending', appointment: appt(), action: 'cancel' })).toBe(true);
    // in-session unconfirmed takes focus; the same state shown from a stored intent on first load does not
    expect(takesFocus({ phase: 'unconfirmed', appointment: appt(), action: 'cancel' })).toBe(true);
    expect(
      takesFocus({ phase: 'unconfirmed', appointment: appt(), action: 'cancel', initial: true }),
    ).toBe(false);
    expect(
      announcementOf({
        phase: 'settled',
        appointment: undefined,
        settled: { kind: 'reread' },
      }),
    ).toBe('Fixora did not accept that request');
    expect(takesFocus({ phase: 'ready', appointment: appt(), form: 'cancel' })).toBe(true);
    expect(
      announcementOf({
        phase: 'settled',
        appointment: undefined,
        settled: { kind: '__proto__' } as never,
      }),
    ).toBe('');
  });
});
