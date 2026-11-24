import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { AppointmentView } from '../lib/appointments';
import type { JobView } from '../lib/jobs';
import type { ScheduleSettled } from '../lib/visit-time';
import { type Visit, VisitBody, announcementOf, takesFocus } from './visit-time';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const APPT = '77777777-7777-4777-8777-777777777777';
const job = (over: Partial<JobView> = {}): JobView => ({
  assignmentId: 'a1',
  requestId: REQUEST,
  tradeCode: 'PLUMBING',
  postalCode: '77406',
  windows: [{ startsAt: '2030-01-05T14:00:00Z', endsAt: '2030-01-05T18:00:00Z' }],
  appointmentId: null,
  canSchedule: true,
  ...over,
});
const appointment: AppointmentView = {
  id: APPT,
  state: 'CONFIRMED',
  startsAt: '2030-01-05T15:00:00Z',
  endsAt: '2030-01-05T17:00:00Z',
  version: 2,
  requestId: REQUEST,
  allowed: [],
  disclosure: null,
};
const handlers = { submit: () => undefined, check: () => undefined, reload: () => undefined };
const html = (visit: Visit) =>
  renderToStaticMarkup(<VisitBody visit={visit} handlers={handlers} />);
const settled = (s: ScheduleSettled, extra: Partial<Extract<Visit, { phase: 'settled' }>> = {}) =>
  html({ phase: 'settled', job: job(), settled: s, ...extra });
const range = { startsAt: '2030-01-05T16:00:00.000Z', endsAt: '2030-01-05T18:00:00.000Z' };

describe('the visit-time form (FIX-TECH-020 D-6, D-7, D-12)', () => {
  it('offers the ranges as labelled radios and two labelled UTC inputs; no length is stated or assumed', () => {
    const out = html({ phase: 'form', job: job(), ranges: [range], records: 1 });
    expect(out).toContain('data-testid="visit-range"');
    expect(out).toContain('Sat, Jan 5, 4:00 PM UTC');
    expect(out).toContain('<label for="visit-start">Arrival window start (UTC)</label>');
    expect(out).toContain('<label for="visit-end">Arrival window end (UTC)</label>');
    expect(out).toContain('the length Fixora sets for this job');
    expect(out).not.toMatch(/2 hours|two hours|120/);
    expect(out).not.toContain('visit-records-note');
    // the job card on its own page does not link to itself; the request id appears only in hrefs
    expect(out).not.toContain('/visit-time"');
    expect(out.replace(/href="[^"]*"/g, '')).not.toContain('99999999');
  });

  it('with more than one technician record the union is said; a blocked send is said', () => {
    const out = html({ phase: 'form', job: job(), ranges: [range], records: 2, blocked: true });
    expect(out).toContain('data-testid="visit-records-note"');
    expect(out).toContain('data-testid="visit-blocked"');
  });

  it('with no range the form is not shown and the way forward is the availability page', () => {
    const out = html({ phase: 'form', job: job(), ranges: [], records: 1 });
    expect(out).toContain('data-state="visit_no_ranges"');
    expect(out).toContain('href="/availability"');
    expect(out).not.toMatch(/visit-start|send-visit-time/);
  });

  it('the live region is mounted from the start, polite, with no role (no app-wide selector)', () => {
    const out = html({ phase: 'loading' });
    expect(out).toMatch(/<div aria-live="polite" aria-atomic="true" data-testid="visit-live"/);
    expect(out).not.toMatch(/data-testid="visit-live"[^>]*role=/);
  });

  it('absent, not schedulable and no profile are three different states', () => {
    expect(html({ phase: 'absent' })).toContain('This job is not in your jobs');
    const not = html({
      phase: 'not_schedulable',
      job: job({ canSchedule: false, appointmentId: APPT }),
    });
    expect(not).toContain('No visit time can be set here right now');
    expect(not).toContain(`href="/schedule/${APPT}"`);
    expect(html({ phase: 'no_profile', job: job() })).toContain('data-state="visit_no_profile"');
  });

  it('sending and not confirmed show the window that was sent; the check is offered', () => {
    const sent = { startsAt: '2030-01-05T16:00:00.000Z', endsAt: '2030-01-05T18:00:00.000Z' };
    expect(html({ phase: 'sending', job: job(), sent })).toContain('It is not confirmed yet');
    const out = html({ phase: 'unconfirmed', job: job(), sent });
    expect(out).toContain('Sat, Jan 5, 4:00 PM UTC');
    expect(out).toContain('data-testid="visit-check"');
    expect(out).toContain('this cannot set it twice');
  });
});

describe('the settled states (plan section 3): truthful copy and a way forward', () => {
  it('confirmed: the server window and a link to the appointment page (whose buttons are the server words)', () => {
    const out = settled({ kind: 'scheduled', appointment });
    expect(out).toContain('Visit time set. Fixora confirmed it.');
    expect(out).toContain('Sat, Jan 5, 3:00 PM UTC');
    expect(out).toContain(`href="/schedule/${APPT}"`);
    expect(out).toContain('href="/jobs"');
  });

  it.each([
    ['window_length', 'exactly the length Fixora sets', true],
    ['window_past', 'had already passed', true],
    ['window_outside_homeowner', 'inside one of the homeowner&#x27;s windows', true],
    ['window_outside_availability', 'inside your availability', true],
    ['window_invalid', 'It does not say why here', true],
    ['overlap', 'overlaps another appointment of yours', true],
    ['eligibility_unconfirmed', 'could not confirm right now', true],
    ['invalid', 'Nothing was changed', true],
    ['not_eligible', 'Contact your company or Fixora', false],
    ['policy_absent', 'no scheduling rules that apply', false],
    ['forbidden', 'did not allow this', false],
  ] as const)('%s says "%s" and that nothing changed', (kind, text, again) => {
    const out = settled({ kind });
    expect(out).toContain(text);
    expect(out).toContain('Nothing was changed');
    expect(out).toContain('href="/jobs"');
    expect(out.includes('visit-choose-again')).toBe(again);
  });

  it('no refusal names a reason the code does not prove', () => {
    for (const kind of [
      'not_eligible',
      'forbidden',
      'policy_absent',
      'eligibility_unconfirmed',
    ] as const) {
      expect(settled({ kind })).not.toMatch(
        /suspend|credential|licen|insurance|ended|removed|expired/i,
      );
    }
  });

  it('outside your availability links to the availability page; overlap links to the schedule', () => {
    expect(settled({ kind: 'window_outside_availability' })).toContain('href="/availability"');
    expect(settled({ kind: 'overlap' })).toContain('href="/schedule"');
  });

  it('changed shows the job as the server lists it now, or says it is no longer listed', () => {
    const now = settled(
      { kind: 'changed' },
      { reread: job({ canSchedule: false, appointmentId: APPT }) },
    );
    expect(now).toContain('This is the job as Fixora lists it now.');
    expect(now).toContain(`href="/schedule/${APPT}"`);
    expect(settled({ kind: 'changed' }, { reread: null })).toContain('no longer in your jobs');
  });

  it('a failure is the shared view with its support reference', () => {
    const out = settled({ kind: 'failed', state: 'key_reused', reference: 'ref-9' });
    expect(out).toContain('ref-9');
  });
});

describe('announcements and focus', () => {
  it('announce sending, not confirmed and every settled title; a first-load intent takes no focus', () => {
    const sent = { startsAt: 'a', endsAt: 'b' };
    expect(announcementOf({ phase: 'sending', job: job(), sent })).toContain('not confirmed yet');
    expect(announcementOf({ phase: 'settled', job: job(), settled: { kind: 'overlap' } })).toBe(
      'That window overlaps another appointment',
    );
    expect(takesFocus({ phase: 'unconfirmed', job: job(), sent, initial: true })).toBe(false);
    expect(takesFocus({ phase: 'unconfirmed', job: job(), sent })).toBe(true);
    expect(takesFocus({ phase: 'form', job: job(), ranges: [], records: 1 })).toBe(false);
  });
});
