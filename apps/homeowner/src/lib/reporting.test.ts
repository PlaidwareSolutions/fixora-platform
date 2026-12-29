import { describe, expect, it } from 'vitest';

import { type ClientReport, appStamp, createReporter } from './reporting';

const UUID = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';

function capture(stamp?: Parameters<typeof createReporter>[1]) {
  const seen: ClientReport[] = [];
  return { seen, reporter: createReporter((report) => seen.push(report), stamp) };
}

describe('the client reporter (AC-16; FIX-HO-020 D-3 to D-6)', () => {
  it('passes a report of the allowed fields', () => {
    const { seen, reporter } = capture();
    reporter.report({
      kind: 'error',
      name: 'load_failed',
      route: '/home',
      state: 'unexpected',
      correlationId: UUID,
    });
    expect(seen).toEqual([
      {
        kind: 'error',
        name: 'load_failed',
        route: '/home',
        state: 'unexpected',
        correlationId: UUID,
      },
    ]);
  });

  it.each([
    { token: 'x' },
    { authorization: 'Bearer x' },
    { email: 'person@example.test' },
    { subject: 'provider-subject' },
    { sessionId: SESSION },
    { app: 'homeowner' },
    { version: 'e2e' },
    { idempotencyKey: 'x' },
    { password: 'x' },
    { marketId: 'acd061c7-60c3-4619-b6e2-c138cbb34abe' },
    { route: 'person@example.test' },
    { name: 'a b c' },
  ])('drops a report carrying %j', (extra) => {
    const { seen, reporter } = capture();
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/sign-in', ...extra });
    expect(seen).toEqual([]);
  });

  it('D-3: drops a name outside the catalog, a name of the other kind, and an optional field outside its row', () => {
    const { seen, reporter } = capture();
    // FIX-HO-013: a payment outcome is never an event
    reporter.report({ kind: 'funnel', name: 'payment_authorized', route: '/home' });
    reporter.report({ kind: 'error', name: 'payment_ui_opened', route: '/home' });
    reporter.report({
      kind: 'funnel',
      name: 'payment_ui_opened',
      route: '/home',
      state: 'authorized',
    });
    reporter.report({ kind: 'error', name: 'sign_in_started', route: '/home' });
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/home', state: 'offline' });
    reporter.report({ kind: 'funnel', name: 'review_submitted', route: '/home', state: 'empty' });
    reporter.report({ kind: 'funnel', name: 'toString', route: '/home' });
    expect(seen).toEqual([]);
  });

  it('D-4: the route is always the page template, never the address bar', () => {
    const { seen, reporter } = capture();
    reporter.report({
      kind: 'funnel',
      name: 'scope_change_viewed',
      route: `/service/${UUID}/scope-change`,
    });
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/no/such/page' });
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: 'unmatched' });
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/home?property=x' });
    expect(seen.map((r) => r.route)).toEqual([
      '/service/[requestId]/scope-change',
      'unmatched',
      'unmatched',
    ]);
  });

  it('D-5: state and code are closed vocabularies, correlationId a UUID, operation a contract id', () => {
    const { seen, reporter } = capture();
    const base = { kind: 'error', name: 'api_failed', route: '/home' } as const;
    reporter.report({ ...base, state: 'leaking under the sink' });
    reporter.report({ ...base, code: 'ZIP_77406' });
    reporter.report({ ...base, code: 'VERSION_CONFLICT' });
    reporter.report({ ...base, correlationId: 'client' });
    reporter.report({ ...base, operation: 'notAnOperation' });
    expect(seen).toEqual([]);
    reporter.report({
      ...base,
      operation: 'submitReview',
      code: 'api',
      state: 'conflict',
      correlationId: UUID,
    });
    expect(seen).toHaveLength(1);
  });

  it('D-6: the app stamps app, version and one page-load session id; a caller cannot', () => {
    const { seen, reporter } = capture(appStamp('1.2.3', () => SESSION));
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/sign-in' });
    reporter.report({ kind: 'funnel', name: 'sign_in_completed', route: '/sign-in' });
    expect(seen).toEqual([
      {
        kind: 'funnel',
        name: 'sign_in_started',
        route: '/sign-in',
        app: 'homeowner',
        version: '1.2.3',
        sessionId: SESSION,
      },
      {
        kind: 'funnel',
        name: 'sign_in_completed',
        route: '/sign-in',
        app: 'homeowner',
        version: '1.2.3',
        sessionId: SESSION,
      },
    ]);
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/sign-in', app: 'x' });
    expect(seen).toHaveLength(2);
  });

  it('D-6: a version outside its grammar is stamped as unknown; a stamp that is not a UUID drops the report', () => {
    const { seen, reporter } = capture(appStamp('1.2.3 Maria Alvarez'));
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/sign-in' });
    expect(seen[0]?.version).toBe('unknown');
    const bad = capture(appStamp('1', () => 'not-a-uuid'));
    bad.reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/sign-in' });
    expect(bad.seen).toEqual([]);
  });

  it('a sink that throws never breaks the screen', () => {
    const reporter = createReporter(() => {
      throw new Error('sink down');
    });
    expect(() => {
      reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/sign-in' });
    }).not.toThrow();
  });
});

describe('the property funnel (K1; FIX-HO-020: no market id)', () => {
  it('has no field for an address, a ZIP, a market, a consent text or an identifier', () => {
    const { seen, reporter } = capture();
    const base = { kind: 'funnel', name: 'property_created_viewed', route: '/property/onboard' };
    for (const field of ['address', 'postalCode', 'marketId', 'consentText', 'model', 'serial']) {
      reporter.report({ ...base, [field]: 'x' });
    }
    expect(seen).toEqual([]);
  });

  it('lists the funnel events once each', async () => {
    const { FUNNEL_EVENTS } = await import('./reporting');
    expect(new Set(FUNNEL_EVENTS).size).toBe(FUNNEL_EVENTS.length);
    // 48 until FIX-HO-020, which adds the five service events (scope change viewed, approved,
    // rejected; signed off; review submitted) and `feature_flag_exposed`, and catalogues FIX-HO-010's
    // `appointment_rescheduled` and `appointment_cancelled` (review M1); FIX-HO-013 adds
    // `payment_ui_opened`; G-FUL-002-1 step 1b adds `request_cancelled`
    expect(FUNNEL_EVENTS).toHaveLength(58);
  });

  it('pins the three first-task events of the install offer to the event list (FIX-HO-018, review m8)', async () => {
    const { FIRST_TASK_EVENTS, FUNNEL_EVENTS } = await import('./reporting');
    expect(Object.values(FIRST_TASK_EVENTS).sort()).toEqual([
      'booking_request_sent',
      'capture_submitted',
      'property_created_viewed',
    ]);
    for (const name of Object.values(FIRST_TASK_EVENTS)) {
      expect(FUNNEL_EVENTS).toContain(name);
    }
  });
});
