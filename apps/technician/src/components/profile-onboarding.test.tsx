import type { TechnicianResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AppContext, type AppServices } from '../lib/app-context';
import type { TechnicianContext } from '../lib/context';
import {
  type Flow,
  FlowBody,
  SUBMITTED_HEADING,
  SUBMITTED_TEXT,
  announcementOf,
} from './profile-onboarding';
import { ContextView, refusalNotice } from './technician-context';

const technician = (status: TechnicianResponse['status'], version = 2): TechnicianResponse => ({
  id: 'tech-0001-aaaa',
  contractor_id: 'c1',
  status,
  created_at: '2026-11-20T00:00:00Z',
  profile_started_at: '2026-11-22T00:00:00Z',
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

/** FIX-TECH-016: the offline queue and replayer, inert. */
const offline = {
  queue: {
    list: () => [],
    get: () => undefined,
    enqueue: () => ({ kind: 'refused' }),
    remove: () => undefined,
    forget: () => true,
    confirm: () => undefined,
    takeBack: () => undefined,
    hasAny: () => false,
    hasReadable: () => false,
    readsNow: () => true,
    unaccounted: () => [],
    toldMissing: () => undefined,
    leaveBehind: () => undefined,
    held: () => ({ kind: 'none' as const }),
    standing: () => 'gone' as const,
    canRead: () => true,
    subscribe: () => () => undefined,
  },
  replayer: {
    replay: () => Promise.resolve([]),
    onResult: () => () => undefined,
    onAccountRefused: () => () => undefined,
    take: () => undefined,
    clear: () => undefined,
    holdsWords: () => false,
    // FIX-TECH-017: the Sync Center's log, inert
    answers: () => [],
    wentOut: () => false,
    lastTry: () => undefined,
    dismiss: () => undefined,
    restore: () => false,
    knownOwner: () => undefined,
    rememberOwner: () => undefined,
    onChange: () => () => undefined,
  },
} satisfies AppServices['offline'];
/** The services the flow reads; the static render never calls them. */
const services = {
  api: {},
  session: {
    bind: () => ({ withRenewal: <T,>(call: () => Promise<T>) => call(), current: () => true }),
  },
  reporter: { report: () => undefined },
  offline,
};
const inApp = (node: ReactNode) =>
  renderToStaticMarkup(<AppContext.Provider value={services as never}>{node}</AppContext.Provider>);

describe('the start and submit states (FIX-VS-003 section 7.5)', () => {
  it('an open slot offers one button to start, with the company name', () => {
    const out = body({ base: { kind: 'start', slot }, sending: false });
    expect(out).toContain('Start your technician profile');
    expect(out).toContain('Acme Heating LLC has an open technician profile you can start.');
    expect(out).not.toMatch(/ready for you|your invitation/i);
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

  it('after the submit: the plain statement and the existing card of the returned status; no timing, no outcome, no button', () => {
    const out = body({
      base: { kind: 'submitted', technician: technician('IDENTITY_PENDING', 3) },
      sending: false,
    });
    expect(out).toContain(SUBMITTED_TEXT);
    expect(SUBMITTED_TEXT).toBe(
      'You have nothing to do right now. Fixora checks it, and this page shows each step.',
    );
    expect(out).toContain(SUBMITTED_HEADING);
    expect(out).toContain('data-testid="card">IDENTITY_PENDING');
    expect(out).not.toMatch(/<button|days|hours|approved|within|nothing more/i);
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
    expect(out).toContain('data-status="PROFILE_STARTED"');
    expect(out).toContain('Submit profile for review');
  });

  it('every status after the submit shows the existing card unchanged, with no button', () => {
    for (const status of ['IDENTITY_PENDING', 'REVIEW', 'ACTIVE', 'SUSPENDED'] as const) {
      const out = view({
        kind: 'profiles',
        profiles: [{ technician: technician(status), contractorName: 'Acme Heating LLC' }],
      });
      expect(out, status).toContain(`data-status="${status}"`);
      expect(out, status).not.toContain(`>${status}<`);
      expect(out.match(/Acme Heating LLC/g), status).toHaveLength(1);
      expect(out, status).not.toMatch(/<button/);
    }
  });

  const A = 'c1';
  const startedHere = (status: TechnicianResponse['status']): TechnicianContext => ({
    kind: 'profiles',
    profiles: [{ technician: technician(status), contractorName: 'Acme Heating LLC' }],
    claimable: [],
  });

  it('a refused start says what the reloaded state shows: still open is "try again"', () => {
    const notice = refusalNotice(
      { action: 'profile_start', contractorId: A },
      { kind: 'none', claimable: [{ contractorId: A, contractorName: undefined, slot }] },
    );
    expect(notice.kind).toBe('retry');
    expect(notice.text).toMatch(/^Your profile could not be started\b.*Try again\.$/);
  });

  it('a refused start with nothing open any more names no retry and points to the administrator', () => {
    const notice = refusalNotice(
      { action: 'profile_start', contractorId: A },
      { kind: 'none', claimable: [] },
    );
    expect(notice.kind).toBe('none_open');
    expect(notice.text).toContain("Ask your company's administrator");
    expect(notice.text).not.toMatch(/try again|could not be started/i);
  });

  it('two tabs: a start refused because this person already holds a record says it is started, not "could not be started"', () => {
    const reloaded = startedHere('PROFILE_STARTED');
    const notice = refusalNotice({ action: 'profile_start', contractorId: A }, reloaded);
    expect(notice.kind).toBe('started');
    expect(notice.text).not.toMatch(/could not|try again/i);
    // and the page offers the submit of that record, the existing card above it
    const out = view(reloaded);
    expect(out).toContain('Submit profile for review');
    expect(out).not.toContain('Start your technician profile');
  });

  it('a refused submit: still started is "try again"; moved on or gone names no retry', () => {
    expect(
      refusalNotice({ action: 'profile_submit', contractorId: A }, startedHere('PROFILE_STARTED'))
        .kind,
    ).toBe('retry');
    const moved = refusalNotice(
      { action: 'profile_submit', contractorId: A },
      startedHere('IDENTITY_PENDING'),
    );
    expect(moved.kind).toBe('moved_on');
    expect(moved.text).not.toMatch(/try again/i);
    const gone = refusalNotice({ action: 'profile_submit', contractorId: A }, { kind: 'none' });
    expect(gone.kind).toBe('not_available');
    expect(gone.text).not.toMatch(/try again/i);
  });

  it("a record in another company does not count as this company's", () => {
    expect(
      refusalNotice(
        { action: 'profile_start', contractorId: 'other' },
        startedHere('PROFILE_STARTED'),
      ).kind,
    ).toBe('none_open');
  });
});
