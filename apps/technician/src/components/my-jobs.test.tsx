import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { JobView } from '../lib/jobs';
import { JobCard, JobsBody } from './my-jobs';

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
  arrivalMinutes: 120,
  timeZone: null,
  ...over,
});
const card = (j: JobView, onVisitPage = false) =>
  renderToStaticMarkup(<JobCard job={j} onVisitPage={onVisitPage} />);

describe('a job (FIX-TECH-020 D-4)', () => {
  it('shows trade, area and the homeowner windows in the zone of the device when the server states none; the request id only inside links', () => {
    const out = card(job());
    expect(out).toContain('PLUMBING');
    expect(out).toContain('77406');
    expect(out).toContain('data-testid="job-zone">Central Time (America/Indiana/Knox)</span>');
    expect(out).toContain('Sat, Jan 5, 8:00 AM</time> to ');
    expect(out).toContain('12:00 PM CST</time>');
    expect(out).toContain('dateTime="2030-01-05T14:00:00Z"');
    expect(out.replace(/href="[^"]*"/g, '')).not.toContain('99999999');
  });

  it('a job the server says may be scheduled links to the visit-time form, and to the brief', () => {
    const out = card(job());
    expect(out).toContain(`href="/jobs/${REQUEST}/visit-time"`);
    expect(out).toContain('Not set yet.');
    expect(out).toContain(`href="/jobs/${REQUEST}/brief"`);
    expect(out).not.toContain('job-appointment');
  });

  it('FIX-TECH-007 D-1: every job links to its findings (the findings screen says what may be done)', () => {
    for (const j of [
      job(),
      job({ appointmentId: APPT, canSchedule: false }),
      job({ canSchedule: false }),
    ]) {
      expect(card(j)).toContain(`href="/jobs/${REQUEST}/findings"`);
    }
  });

  it('a job with an appointment links to the appointment page, never to the form', () => {
    const out = card(job({ appointmentId: APPT, canSchedule: false }));
    expect(out).toContain(`href="/schedule/${APPT}"`);
    expect(out).not.toContain('visit-time');
    // the server's appointment wins even if it also said a visit time may be set
    expect(card(job({ appointmentId: APPT, canSchedule: true }))).not.toContain('visit-time');
  });

  it('a job with neither says so plainly and offers no form', () => {
    const out = card(job({ canSchedule: false }));
    expect(out).toContain('No visit time can be set from here right now.');
    expect(out).not.toMatch(/visit-time|job-appointment/);
  });

  it('an unstated area, no windows and a non-UUID request id are handled without a link or a crash', () => {
    const out = card(job({ postalCode: null, windows: [], requestId: '../x' }));
    expect(out).toContain('an area not stated');
    expect(out).toContain('No windows stated');
    expect(out).not.toContain('/jobs/');
  });

  it('FIX-TECH-020: with a zone stated, the windows are in that zone and the zone is named', () => {
    const out = card(job({ timeZone: 'America/Chicago' }));
    expect(out).toContain('Central Time (America/Chicago)');
    expect(out).toContain('Sat, Jan 5, 8:00 AM</time> to ');
    expect(out).toContain('12:00 PM CST</time>');
    expect(out).not.toContain('2:00 PM UTC');
  });

  it('on the visit-time page the card does not link to itself', () => {
    expect(card(job(), true)).not.toContain('visit-time');
  });

  it('an appointment id is encoded into one path segment', () => {
    const out = card(job({ appointmentId: '../x?y"><b>' }));
    expect(out).toContain('href="/schedule/..%2Fx%3Fy%22%3E%3Cb%3E"');
    expect(out).not.toContain('<b>');
  });
});

describe('the list (D-2, D-12)', () => {
  const body = (answer: Parameters<typeof JobsBody>[0]['answer']) =>
    renderToStaticMarkup(<JobsBody answer={answer} refreshButton={null} freshness={null} />);

  it('lists the jobs, says whose zone the times are in, and reuses no app-wide state selector', () => {
    const out = body({ kind: 'jobs', jobs: [job(), job({ assignmentId: 'a2' })], more: false });
    expect(out).toContain('Your jobs (2)');
    expect(out).toContain('data-testid="my-jobs-list"');
    expect(out).toContain('time zone of its area');
    expect(out).not.toMatch(/role="status"|data-state="(empty|loading|forbidden)"/);
    expect(out).not.toContain('jobs-more');
  });

  it('empty, refused and more-than-shown are each said', () => {
    expect(body({ kind: 'jobs', jobs: [], more: false })).toContain('data-state="jobs_empty"');
    expect(body({ kind: 'refused' })).toContain('data-state="jobs_blocked"');
    expect(body({ kind: 'jobs', jobs: [job()], more: true })).toContain('data-testid="jobs-more"');
  });
});
