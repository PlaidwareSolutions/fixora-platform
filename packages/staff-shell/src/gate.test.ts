import type { SessionState, SessionStatus } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import type { AccessState } from './access.js';
import { gate } from './gate.js';

const GRANTED: AccessState = { phase: 'granted', permissions: ['diagnostic.review.read'] };
const CHECKING: AccessState = { phase: 'checking' };
const STATUSES: readonly SessionStatus[] = [
  'restoring',
  'signed_out',
  'signing_in',
  'signed_in',
  'session_expired',
  'signing_out',
  'unavailable',
];

const run = (status: SessionStatus, access: AccessState, extra: Partial<SessionState> = {}) =>
  gate({ configured: true, session: { status, ...extra }, access });

describe('gate (AC-01 to AC-06, AC-09)', () => {
  it('returns the shell for exactly one combination: signed in and granted', () => {
    for (const status of STATUSES) {
      for (const access of [GRANTED, CHECKING]) {
        const shell = run(status, access).kind === 'shell';
        expect(shell).toBe(status === 'signed_in' && access.phase === 'granted');
      }
    }
  });

  it('never returns the shell when sign-in is not configured, whatever the rest says', () => {
    for (const status of STATUSES) {
      const outcome = gate({ configured: false, session: { status }, access: GRANTED });
      expect(outcome).toEqual({ kind: 'screen', state: 'not_available', signIn: false });
    }
  });

  it('signed out shows sign-in required with the form, whatever the access state holds', () => {
    expect(run('signed_out', GRANTED)).toEqual({
      kind: 'screen',
      state: 'sign_in_required',
      signIn: true,
    });
    expect(run('signed_out', GRANTED, { signedOutByUser: true })).toEqual({
      kind: 'screen',
      state: 'signed_out',
      signIn: true,
    });
  });

  it('an ended session removes the shell and offers the form, even with a granted answer held', () => {
    expect(run('session_expired', GRANTED)).toEqual({
      kind: 'screen',
      state: 'session_expired',
      signIn: true,
      signOut: true,
    });
  });

  it('shows loading while restoring, signing out or waiting for the server', () => {
    for (const status of ['restoring', 'signing_out'] as const) {
      expect(run(status, GRANTED)).toMatchObject({ state: 'loading' });
    }
    expect(run('signed_in', CHECKING)).toMatchObject({ state: 'loading', signIn: false });
  });

  it('keeps the sign-in form on screen while the provider answers, so the code step and a failure survive (B1)', () => {
    for (const access of [GRANTED, CHECKING]) {
      expect(run('signing_in', access)).toEqual({
        kind: 'screen',
        state: 'sign_in_required',
        signIn: true,
      });
    }
  });

  it('offers sign-out on every screen reached while signed in, and on none reached while signed out (M1)', () => {
    const denials = [
      'forbidden',
      'not_registered',
      'account_restricted',
      'second_factor_required',
      'unavailable',
      'offline',
      'timeout',
      'rate_limited',
      'unexpected',
      'session_expired',
    ] as const;
    for (const state of denials) {
      expect(run('signed_in', { phase: 'denied', state })).toMatchObject({ signOut: true });
    }
    expect(run('signed_in', CHECKING)).toMatchObject({ signOut: true });
    for (const status of ['restoring', 'signed_out', 'signing_in'] as const) {
      expect('signOut' in run(status, GRANTED)).toBe(false);
    }
    // an ended session and a provider outage hold local state the person may want gone
    for (const status of ['session_expired', 'unavailable'] as const) {
      expect(run(status, GRANTED)).toMatchObject({ signOut: true });
    }
  });

  it('a provider outage is its own screen with a restore retry', () => {
    expect(run('unavailable', GRANTED)).toEqual({
      kind: 'screen',
      state: 'provider_unavailable',
      signIn: false,
      signOut: true,
      retry: 'restore',
    });
  });

  it.each([
    ['forbidden', false, false],
    ['not_registered', false, false],
    ['account_restricted', false, false],
    ['second_factor_required', false, false],
    ['session_expired', true, false],
    ['unavailable', false, true],
    ['offline', false, true],
    ['timeout', false, true],
    ['rate_limited', false, true],
    ['unexpected', false, true],
  ] as const)(
    'a %s denial is a screen (form %s, retry %s) and never the shell',
    (state, form, retry) => {
      const outcome = run('signed_in', { phase: 'denied', state, reference: 'ref-1' });
      expect(outcome).toMatchObject({ kind: 'screen', state, signIn: form, reference: 'ref-1' });
      expect('retry' in outcome).toBe(retry);
    },
  );
});

describe('gate keeps the shell for a degraded grant (FIX-OPSW-005 AC-12, D8)', () => {
  it('returns the shell, with the user id and the degraded mark, for a signed-in degraded grant', () => {
    const access: AccessState = {
      phase: 'granted',
      permissions: ['diagnostic.review.read'],
      userId: 'u-1',
      degraded: 'unavailable',
    };
    expect(run('signed_in', access)).toEqual({
      kind: 'shell',
      permissions: ['diagnostic.review.read'],
      userId: 'u-1',
      degraded: 'unavailable',
    });
  });

  it('an ended session still removes the shell, degraded or not', () => {
    const access: AccessState = {
      phase: 'granted',
      permissions: ['diagnostic.review.read'],
      degraded: 'offline',
    };
    expect(run('session_expired', access)).toMatchObject({
      kind: 'screen',
      state: 'session_expired',
    });
  });
});
