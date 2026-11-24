import type { TechnicianResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AppContext } from '../lib/app-context';
import type { TechnicianContext } from '../lib/context';
import { type Flow, FlowBody, SUBMITTED_TEXT, announcementOf } from './profile-onboarding';
import { ContextView, REFUSED_TEXT } from './technician-context';

const technician = (status: TechnicianResponse['status'], version = 2): TechnicianResponse => ({
  id: 'tech-0001-aaaa',
  contractor_id: 'c1',
  status,
  status_changed_at: '2026-11-23T00:00:00Z',
  version,
  service_profile_approved: false,
});
const handlers = { start: () => undefined, submit: () => undefined, again: () => undefined };
const card = (t: TechnicianResponse) => <p data-testid="card">{t.status}</p>;
/** `null` renders without a company name (the name read failed). */
const body = (flow: Flow, name: string | null = 'Acme Heating LLC') =>
  renderToStaticMarkup(
    <FlowBody flow={flow} contractorName={name ?? undefined} handlers={handlers} cardFor={card} />,
  );
const slot = { id: 'slot-1', version: 1 };

/** The services the flow reads; the static render never calls them. */
const services = { api: {}, session: {}, reporter: { report: () => undefined } };
const inApp = (node: ReactNode) =>
  renderToStaticMarkup(<AppContext.Provider value={services as never}>{node}</AppContext.Provider>);

describe('the start and submit states (FIX-VS-003 section 7.5)', () => {
  it('an open slot offers one button to start, with the company name', () => {
    const out = body({ base: { kind: 'start', slot }, sending: false });
    expect(out).toContain('Start your technician profile');
    expect(out).toContain('Acme Heating LLC has a technician profile ready for you to start.');
    expect(out.match(/<button/g)).toHaveLength(1);
    expect(out).toContain('data-testid="profile-start"');
    expect(out).not.toContain('Submit profile for review');
  });

  it('without the company name it says so and still offers the start', () => {
    const out = body({ base: { kind: 'start', slot }, sending: false }, null);
    expect(out).toContain('The company name is not available right now.');
    expect(out).toContain('data-testid="profile-start"');
  });

  it('sending disables the button and announces that it is not confirmed', () => {
    const flow: Flow = { base: { kind: 'start', slot }, sending: true };
    const out = body(flow);
    expect(out).toMatch(/disabled=""[^>]*data-testid="profile-start"/);
    expect(out).toContain('Starting...');
    expect(announcementOf(flow)).toBe('Starting your profile. It is not confirmed yet.');
  });

  it('a started record shows its card and one button to submit', () => {
    const out = body({
      base: { kind: 'started', technician: technician('PROFILE_STARTED') },
      sending: false,
    });
    expect(out).toContain('data-testid="card"');
    expect(out).toContain('Submit profile for review');
    expect(out.match(/<button/g)).toHaveLength(1);
  });

  it('after the submit only the plain statement is shown: no timing, no outcome, no button', () => {
    const out = body({ base: { kind: 'submitted' }, sending: false });
    expect(out).toContain(SUBMITTED_TEXT);
    expect(SUBMITTED_TEXT).toBe(
      'Your profile is submitted. Fixora staff review it; nothing more is needed from you right now.',
    );
    expect(out).not.toMatch(/<button|days|hours|approved|within/i);
  });

  it('no answer is "not final" with a retry of the same intent; offline names offline', () => {
    const unconfirmed = body({
      base: { kind: 'started', technician: technician('PROFILE_STARTED') },
      sending: false,
      notice: { kind: 'unconfirmed' },
    });
    expect(unconfirmed).toContain('It is not final');
    expect(unconfirmed).toContain('data-testid="profile-again"');
    const offline = body({
      base: { kind: 'start', slot },
      sending: false,
      notice: { kind: 'offline' },
    });
    expect(offline).toContain('You are offline');
    expect(offline).toContain('Try again');
  });

  it('a refusal and a failure claim no reason; the failure shows the support reference', () => {
    const forbidden = body({
      base: { kind: 'start', slot },
      sending: false,
      notice: { kind: 'forbidden' },
    });
    expect(forbidden).toContain('The server did not allow this. Nothing was changed.');
    expect(forbidden).not.toMatch(/because|suspended|eligible/i);
    const failed = body({
      base: { kind: 'start', slot },
      sending: false,
      notice: { kind: 'failed', state: 'unexpected', reference: 'ref-9' },
    });
    expect(failed).toContain('ref-9');
  });
});

describe('where the home screen shows it', () => {
  const view = (context: TechnicianContext) => inApp(<ContextView context={context} />);

  it('nothing to claim keeps the "no technician profile" state', () => {
    expect(view({ kind: 'none' })).toContain('No technician profile');
    expect(view({ kind: 'none', claimable: [] })).toContain('No technician profile');
  });

  it('a claimable slot replaces the "no technician profile" state with the start', () => {
    const out = view({
      kind: 'none',
      claimable: [{ contractorId: 'c1', contractorName: 'Acme Heating LLC', slot }],
    });
    expect(out).toContain('Start your technician profile');
    expect(out).not.toContain('No technician profile');
  });

  it('a started record on a later visit shows its card and the submit', () => {
    const out = view({
      kind: 'profiles',
      profiles: [{ technician: technician('PROFILE_STARTED'), contractorName: 'Acme Heating LLC' }],
    });
    expect(out).toContain('data-testid="technician-status-code">PROFILE_STARTED');
    expect(out).toContain('Submit profile for review');
  });

  it('every status after the submit shows the existing card unchanged, with no button', () => {
    for (const status of ['IDENTITY_PENDING', 'REVIEW', 'ACTIVE', 'SUSPENDED'] as const) {
      const out = view({
        kind: 'profiles',
        profiles: [{ technician: technician(status), contractorName: 'Acme Heating LLC' }],
      });
      expect(out, status).toContain(`data-testid="technician-status-code">${status}`);
      expect(out, status).not.toMatch(/<button/);
    }
  });

  it('the refusal notice says plainly that the step could not be done and to try again', () => {
    expect(REFUSED_TEXT.profile_start).toMatch(
      /^Your profile could not be started\b.*Try again\.$/,
    );
    expect(REFUSED_TEXT.profile_submit).toMatch(
      /^Your profile could not be submitted\b.*Try again\.$/,
    );
  });
});
