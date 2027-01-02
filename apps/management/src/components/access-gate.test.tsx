import { describe, expect, it, vi } from 'vitest';

import { MANAGEMENT_ENTRY_PERMISSION, accessFromResult } from '../lib/access';
import { type GateOutcome, type ScreenState, gate } from '@fixora/staff-shell';
import { CONFIGURED, render, scriptedProvider, testServices } from '../lib/test-services';
import { GateView } from '@fixora/staff-shell';

const SECRET = 'SECRET-SHELL-CONTENT';
const noop = (): void => undefined;

function view(outcome: GateOutcome, provider = scriptedProvider()): string {
  const { services } = testServices(provider);
  return render(
    services,
    <GateView outcome={outcome} onRetry={noop}>
      {SECRET}
    </GateView>,
  );
}

const screen = (
  state: ScreenState,
  extra: Partial<Extract<GateOutcome, { kind: 'screen' }>> = {},
) => ({ kind: 'screen', state, signIn: false, ...extra }) as GateOutcome;

describe('GateView: the shell is shown for the shell outcome only', () => {
  it('shows the frame, the navigation from the permission list, and sign-out (AC-07, AC-13)', () => {
    const markup = view({ kind: 'shell', permissions: [MANAGEMENT_ENTRY_PERMISSION] });
    expect(markup).toContain(SECRET);
    expect(markup).toContain('href="#main"');
    expect(markup).toContain('<main id="main">');
    expect(markup).toContain('aria-label="Main"');
    expect(markup).toContain('Management home');
    expect(markup).toContain('Sign out');
  });

  it('shows no navigation entry for a permission the list does not hold', () => {
    const markup = view({ kind: 'shell', permissions: ['account.read'] });
    expect(markup).not.toContain('Management home');
  });

  const STATES: readonly ScreenState[] = [
    'loading',
    'not_available',
    'sign_in_required',
    'signed_out',
    'provider_unavailable',
    'forbidden',
    'not_registered',
    'account_restricted',
    'second_factor_required',
    'session_expired',
    'unavailable',
    'offline',
    'timeout',
    'rate_limited',
    'unexpected',
  ];

  it.each(STATES)('the %s screen shows none of the shell and has its own state marker', (state) => {
    const markup = view(screen(state));
    expect(markup).not.toContain(SECRET);
    expect(markup).not.toContain('aria-label="Main"');
    // a screen without a session offers no sign-out (the gate sets `signOut` only when signed in)
    expect(markup).not.toContain('Sign out');
    expect(markup).toContain(`data-state="${state}"`);
  });

  it.each([
    'forbidden',
    'not_registered',
    'account_restricted',
    'second_factor_required',
    'unexpected',
  ] as const)(
    'the %s screen, reached while signed in, offers sign-out and none of the shell (M1)',
    (state) => {
      const markup = view(screen(state, { signOut: true }));
      expect(markup).toContain('Sign out');
      expect(markup).not.toContain(SECRET);
      expect(markup).not.toContain('aria-label="Main"');
    },
  );

  it('every screen is announced: alert for a denial, status while loading (AC-13)', () => {
    expect(view(screen('loading'))).toContain('role="status"');
    for (const state of STATES.filter((s) => s !== 'loading')) {
      expect(view(screen(state))).toContain('role="alert"');
    }
  });
});

describe('GateView: signed out and session ended (AC-01, AC-04)', () => {
  it('offers the email form with a labelled field, and nothing of the shell', () => {
    const markup = view(screen('sign_in_required', { signIn: true }));
    expect(markup).toContain('Sign in to continue');
    expect(markup).toContain('<label for="mgmt-email">Work email</label>');
    expect(markup).toContain('Email me a code');
    expect(markup).not.toContain('password');
  });

  it('an ended session says so and offers the form, not the shell', () => {
    const markup = view(screen('session_expired', { signIn: true }));
    expect(markup).toContain('Your session has ended');
    expect(markup).toContain('Email me a code');
    expect(markup).not.toContain(SECRET);
  });

  it('a change that needs a recent sign-in does not say that the session has ended, until it has', async () => {
    const { services } = testServices(scriptedProvider());
    const { session, notices } = services;
    await session.restore();
    const shown = () =>
      view(gate({ configured: true, session: session.getState(), access: { phase: 'checking' } }));
    notices.raise('recent_sign_in_required');
    session.markExpired('recent_sign_in');
    expect(shown()).toContain('<h1>Confirm it is you</h1>');
    expect(shown()).toContain('You are still signed in.');
    expect(shown()).not.toContain('Your session has ended');
    expect(shown()).not.toContain(SECRET);
    // the person signed out in another tab meanwhile: the notice is still raised
    session.endedElsewhere();
    expect(shown()).toContain('<h1>Your session has ended</h1>');
    expect(shown()).not.toContain('still signed in');
  });

  it('after the person signs out it says so', () => {
    expect(view(screen('signed_out', { signIn: true }))).toContain('You are signed out');
  });
});

describe('GateView: denials (AC-02, AC-03, AC-05, AC-06)', () => {
  it('forbidden offers no retry and no form and no data about the account', () => {
    const markup = view(screen('forbidden'));
    expect(markup).toContain('You do not have access');
    expect(markup).not.toContain('Try again');
    expect(markup).not.toContain('Email me a code');
    expect(markup).not.toContain(MANAGEMENT_ENTRY_PERMISSION);
  });

  it('not registered and restricted each have their own words', () => {
    expect(view(screen('not_registered'))).toContain('not set up for management');
    expect(view(screen('account_restricted'))).toContain('Your account is restricted');
  });

  it('a missing second factor is not told to sign in again', () => {
    const markup = view(screen('second_factor_required'));
    expect(markup).toContain('A second sign-in step is required');
    expect(markup).not.toContain('Email me a code');
    expect(markup).not.toContain('Try again');
  });

  it('FIX-SEC-004: a provider without a second factor says it cannot be set up here, and shows no case', () => {
    // the scripted provider has no second factor (as the development fixture): the empty state
    const markup = view(screen('second_factor_required'));
    expect(markup).toContain('data-step="not_available"');
    expect(markup).toContain('Setting up a second factor is not available here');
    expect(markup).toContain('Lost your authenticator app?');
    expect(markup).not.toContain(SECRET);
  });

  it('FIX-SEC-004: a provider with a second factor starts by checking it (loading state)', () => {
    const provider = {
      ...scriptedProvider(),
      secondFactor: {
        status: () => new Promise<never>(() => undefined),
        startEnrolment: () => new Promise<never>(() => undefined),
        confirmEnrolment: () => new Promise<never>(() => undefined),
        challenge: () => new Promise<never>(() => undefined),
      },
    };
    const markup = view(screen('second_factor_required'), provider);
    expect(markup).toContain('data-step="checking"');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain(SECRET);
  });

  it.each(['unavailable', 'offline', 'timeout', 'rate_limited', 'unexpected'] as const)(
    '%s offers a retry',
    (state) => {
      expect(view(screen(state, { retry: 'access' }))).toContain('Try again');
    },
  );

  it('an unexpected failure carries its correlation id as the support reference; a refusal carries none', () => {
    // the reference comes through the real chain: a failed API answer, its correlation id, the gate
    const reference = '33333333-3333-4333-8333-333333333333';
    const access = accessFromResult({
      ok: false,
      failure: {
        kind: 'api',
        status: 500,
        code: 'INTERNAL_UNEXPECTED',
        message: '',
        retryable: false,
        details: {},
        correlationId: reference,
      },
    });
    const outcome = gate({ configured: true, session: { status: 'signed_in' }, access });
    const markup = view(outcome);
    expect(markup).toContain(`data-testid="support-reference">${reference}<`);
    expect(view(screen('forbidden'))).not.toContain('support-reference');
  });

  it('a provider outage is neither signed in nor out and offers a retry', () => {
    const markup = view(screen('provider_unavailable', { retry: 'restore' }));
    expect(markup).toContain('Sign-in is temporarily unavailable');
    expect(markup).toContain('Try again');
  });
});

describe('GateView: not configured (AC-09)', () => {
  it('says sign-in is not available and offers no form', () => {
    const outcome = gate({
      configured: false,
      session: { status: 'signed_out' },
      access: { phase: 'checking' },
    });
    const markup = view(outcome);
    expect(markup).toContain('Sign-in is not available yet');
    expect(markup).not.toContain('<form');
    expect(CONFIGURED.configured).toBe(true);
  });

  it('a provider with no methods renders no form even on the sign-in screen', () => {
    const markup = view(
      screen('sign_in_required', { signIn: true }),
      scriptedProvider({ methods: [] }),
    );
    expect(markup).not.toContain('<form');
  });
});

vi.mock('next/navigation', () => ({
  usePathname: () => '/manage',
  useRouter: () => ({ replace: noop, push: noop }),
}));
