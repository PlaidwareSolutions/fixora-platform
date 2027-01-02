import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { AppointmentView } from '../lib/appointments';
import type { JobView } from '../lib/jobs';
import type { Offer, ScheduleSettled } from '../lib/visit-time';
import { deviceZone, zoneOf } from '../lib/zoned-time';
import { type Visit, VisitBody, announcementOf, takesFocus } from './visit-time';

/** The key of the unresolved send a screen shows. */
const SHOWN_KEY = 'aaaaaaaa-0000-4000-8000-00000000000a';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const APPT = '77777777-7777-4777-8777-777777777777';
const CHICAGO = zoneOf('America/Chicago');
const job = (over: Partial<JobView> = {}): JobView => ({
  assignmentId: 'a1',
  requestId: REQUEST,
  tradeCode: 'PLUMBING',
  postalCode: '77406',
  windows: [{ startsAt: '2030-01-05T14:00:00Z', endsAt: '2030-01-05T18:00:00Z' }],
  appointmentId: null,
  canSchedule: true,
  arrivalMinutes: 120,
  timeZone: 'America/Chicago',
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
  timeZone: null,
};
const handlers = {
  submit: () => undefined,
  check: () => undefined,
  forget: () => undefined,
  reload: () => undefined,
};
const html = (visit: Visit) =>
  renderToStaticMarkup(<VisitBody visit={visit} handlers={handlers} />);
const starts: Offer = {
  kind: 'starts',
  starts: [Date.parse('2030-01-05T15:00:00Z'), Date.parse('2030-01-05T15:30:00Z')],
};
const form = (over: Partial<Extract<Visit, { phase: 'form' }>> = {}): Visit => ({
  phase: 'form',
  job: job(),
  zone: CHICAGO,
  arrival: 120,
  offer: starts,
  records: 1,
  skipped: 0,
  ...over,
});
const settled = (s: ScheduleSettled, extra: Partial<Extract<Visit, { phase: 'settled' }>> = {}) =>
  html({ phase: 'settled', zone: CHICAGO, settled: s, ...extra });

describe('the visit-time form (lead ruling items 1 to 3)', () => {
  it('a day choice and a start choice from the offered instants, in the named zone; no typed time, no native date-time control', () => {
    const out = html(form());
    expect(out).toContain('<label for="visit-date">Day</label>');
    expect(out).toContain('<label for="visit-start">Start of the arrival window</label>');
    expect(out).toContain('Central Time (America/Chicago)');
    expect(out).toContain('Sat, Jan 5');
    expect(out).not.toMatch(/datetime-local|type="date"|type="time"/);
    expect(out).toContain('Choose a day and a time to see the arrival window.');
    // the job card on its own page does not link to itself; the request id appears only in hrefs
    expect(out).not.toContain('/visit-time"');
    expect(out.replace(/href="[^"]*"/g, '')).not.toContain('99999999');
  });

  it('starts that pass while the page is open are not offered; when all have, it says so and reads again', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime('2030-01-05T15:00:00Z');
      const later = html(form());
      expect(later).toContain('data-testid="visit-form"');
      vi.setSystemTime('2030-01-05T15:30:00Z');
      const none = html(form());
      expect(none).toContain('data-state="starts_passed"');
      expect(none).toContain('Read the times again');
      expect(none).not.toContain('data-testid="visit-form"');
    } finally {
      vi.useRealTimers();
    }
  });

  it('without a stated zone the times are in the zone of the device and say so', () => {
    expect(html(form({ zone: deviceZone() }))).toContain(
      'Fixora did not state this area&#x27;s time zone. Times are in Central Time (America/Indiana/Knox), the time zone of this device.',
    );
  });

  it('two companies, a refused record and a blocked send are each said', () => {
    const out = html(form({ records: 2, skipped: 1, blocked: true }));
    expect(out).toContain('data-testid="visit-records-note"');
    expect(out).toContain('data-testid="visit-skipped-note"');
    expect(out).toContain('data-testid="visit-blocked"');
  });

  it.each([
    ['no_homeowner_time', 'still ahead', false],
    ['no_overlap', 'does not overlap', true],
    ['no_fit', 'not for long enough', true],
  ] as const)(
    'nothing to offer (%s): the empty side in neutral words, no form',
    (kind, text, link) => {
      const out = html(form({ offer: { kind } }));
      expect(out).toContain(text);
      expect(out).not.toMatch(/visit-start|send-visit-time|\b120\b|minutes/);
      expect(out.includes('href="/availability"')).toBe(link);
    },
  );

  it('a window refusal returns to the choice with the reason said; outside availability links to it, or with two companies repeats the note instead', () => {
    const one = html(form({ notice: { kind: 'window_outside_availability' } }));
    expect(one).toContain('data-notice="window_outside_availability"');
    expect(one).toContain('href="/availability"');
    expect(one).toContain('data-testid="visit-form"');
    const two = html(form({ records: 2, notice: { kind: 'window_outside_availability' } }));
    expect(two).toContain('data-testid="visit-notice-companies"');
    expect(two).not.toContain('visit-to-availability');
    expect(html(form({ notice: { kind: 'window_rules_sooner' } }))).toContain(
      'sooner than Fixora now allows for booking this visit',
    );
    expect(html(form({ notice: { kind: 'window_rules_later' } }))).toContain(
      'later than Fixora now allows for booking this visit',
    );
  });

  it('the live region is mounted from the start, polite, with no role (no app-wide selector)', () => {
    const out = html({ phase: 'loading' });
    expect(out).toMatch(/<div aria-live="polite" aria-atomic="true" data-testid="visit-live"/);
    expect(out).not.toMatch(/data-testid="visit-live"[^>]*role=/);
  });

  it('absent, not reached, not schedulable, no arrival length and no profile are different states', () => {
    expect(html({ phase: 'absent' })).toContain('This job is not in your jobs');
    expect(html({ phase: 'not_reached' })).toContain('not found among the jobs read');
    const not = html({
      phase: 'not_schedulable',
      job: job({ canSchedule: false, appointmentId: APPT }),
    });
    expect(not).toContain('No visit time can be set here right now');
    expect(not).toContain(`href="/schedule/${APPT}"`);
    const none = html({ phase: 'no_arrival', job: job({ arrivalMinutes: null }) });
    expect(none).toContain('This app cannot offer times for this job right now');
    expect(none).not.toMatch(/staff|will|soon/i);
    expect(html({ phase: 'no_profile', job: job() })).toContain('data-state="visit_no_profile"');
  });

  it('sending, not confirmed and not taken show the window sent, in the zone; an orphaned send can be forgotten', () => {
    const sent = { startsAt: '2030-01-05T15:00:00.000Z', endsAt: '2030-01-05T17:00:00.000Z' };
    expect(html({ phase: 'sending', zone: CHICAGO, sent })).toContain('It is not confirmed yet');
    const unknown = html({
      phase: 'unconfirmed',
      sendKey: SHOWN_KEY,
      job: job(),
      zone: CHICAGO,
      sent,
    });
    expect(unknown.replace(/<[^>]+>/g, '')).toContain('Sat, Jan 5, 9:00 AM to 11:00 AM CST');
    expect(unknown).toContain('may or may not have received it');
    expect(unknown).not.toContain('visit-forget');
    const notTaken = html({
      phase: 'unconfirmed',
      sendKey: SHOWN_KEY,
      job: job(),
      zone: CHICAGO,
      sent,
      notTaken: true,
    });
    expect(notTaken).toContain('so it was not set');
    expect(notTaken).not.toContain('may or may not');
    const orphan = html({
      phase: 'unconfirmed',
      sendKey: SHOWN_KEY,
      job: undefined,
      zone: deviceZone(),
      sent,
    });
    expect(orphan).toContain('data-testid="visit-forget"');
    expect(orphan).toContain('does not undo anything');
  });
});

describe('the settled states: truthful copy and a way forward', () => {
  it('confirmed: the window in the zone and a link to the appointment page', () => {
    const out = settled({ kind: 'scheduled', appointment });
    expect(out).toContain('Visit time set. Fixora confirmed it.');
    expect(out.replace(/<[^>]+>/g, '')).toContain('Sat, Jan 5, 9:00 AM to 11:00 AM CST');
    expect(out).toContain(`href="/schedule/${APPT}"`);
    expect(out).toContain('href="/jobs"');
  });

  it.each([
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

  it('review M1: a refusal no other start can cure says so and does not send the person back to choose', () => {
    const rules = settled({ kind: 'window_length' }, { forJob: true });
    expect(rules).toContain('data-state="visit_job_not_bookable"');
    expect(rules).toContain('Choosing another time would not change this');
    expect(rules).toContain('Contact Fixora');
    expect(rules).not.toContain('visit-choose-again');
    expect(rules).not.toContain('exactly the length');
    const sooner = settled({ kind: 'window_rules_sooner' }, { forJob: true });
    expect(sooner).toContain('homeowner&#x27;s times are sooner');
    expect(sooner).not.toContain('visit-choose-again');
    // a length refusal of a window that was NOT the stated length still offers the choice again
    expect(settled({ kind: 'window_length' })).toContain('visit-choose-again');
  });

  it('review m5: every fitting time clashes with another appointment: said, with a link to the schedule', () => {
    const out = html(form({ offer: { kind: 'all_busy' } }));
    expect(out).toContain('overlaps another appointment of yours');
    expect(out).toContain('href="/schedule"');
  });

  it('review 5g: changed shows the job as listed now and offers to choose again', () => {
    const now = settled(
      { kind: 'changed' },
      { reread: job({ canSchedule: false, appointmentId: APPT }) },
    );
    expect(now).toContain('This is the job as Fixora lists it now.');
    expect(now).toContain(`href="/schedule/${APPT}"`);
    expect(now).toContain('visit-choose-again');
    expect(settled({ kind: 'changed' }, { reread: null })).toContain('no longer in your jobs');
  });

  it('a failure is the shared view with its support reference', () => {
    expect(settled({ kind: 'failed', state: 'key_reused', reference: 'ref-9' })).toContain('ref-9');
  });
});

describe('announcements and focus', () => {
  it('announce sending, not confirmed, not taken, a returned refusal; a first-load intent takes no focus', () => {
    const sent = { startsAt: 'a', endsAt: 'b' };
    expect(announcementOf({ phase: 'sending', zone: deviceZone(), sent })).toContain(
      'not confirmed yet',
    );
    expect(
      announcementOf({
        phase: 'unconfirmed',
        sendKey: SHOWN_KEY,
        job: job(),
        zone: deviceZone(),
        sent,
        notTaken: true,
      }),
    ).toContain('It was not set');
    expect(announcementOf(form({ notice: { kind: 'overlap' } }))).toBe(
      'That window overlaps another appointment',
    );
    expect(
      takesFocus({
        phase: 'unconfirmed',
        sendKey: SHOWN_KEY,
        job: job(),
        zone: deviceZone(),
        sent,
        initial: true,
      }),
    ).toBe(false);
    expect(
      takesFocus({
        phase: 'unconfirmed',
        sendKey: SHOWN_KEY,
        job: job(),
        zone: deviceZone(),
        sent,
      }),
    ).toBe(true);
    expect(takesFocus(form())).toBe(false);
    expect(takesFocus(form({ notice: { kind: 'window_past' } }))).toBe(true);
  });
});
