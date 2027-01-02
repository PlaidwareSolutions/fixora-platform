import type { SessionState } from '@fixora/auth-client';

import type { AccessState, DenialState, KeptDenial } from './access.js';

/**
 * The one decision of what a page shows (FIX-OPSW-001 D6): a pure function of whether sign-in is
 * configured, the session state and the server's access answer. The shell is returned only for a
 * signed-in session with a granted answer; every other combination is a screen. Pure so that each
 * state is tested without a DOM.
 */

export type ScreenState =
  | 'loading'
  | 'not_available'
  | 'sign_in_required'
  | 'signed_out'
  | 'provider_unavailable'
  | DenialState;

export type RetryKind = 'restore' | 'access';

export type GateOutcome =
  | {
      readonly kind: 'shell';
      readonly permissions: readonly string[];
      readonly userId?: string;
      /** The last re-ask could not be answered; the shell stays and actions are disabled. */
      readonly degraded?: KeptDenial;
    }
  | {
      readonly kind: 'screen';
      readonly state: ScreenState;
      /** Show the sign-in form on this screen. */
      readonly signIn: boolean;
      /** Show a sign-out button: the person holds a session, so they must be able to end it. */
      readonly signOut?: boolean;
      /** The person is still signed in: only a change asked for a newer sign-in. */
      readonly confirmOnly?: true;
      readonly retry?: RetryKind;
      readonly reference?: string;
    };

const RETRY_ACCESS: ReadonlySet<DenialState> = new Set([
  'unavailable',
  'offline',
  'timeout',
  'rate_limited',
  'unexpected',
]);

export function gate(input: {
  readonly configured: boolean;
  readonly session: SessionState;
  readonly access: AccessState;
  /** The server asked for a recent sign-in for a change (`recent_sign_in_required`). */
  readonly confirmOnly?: boolean;
}): GateOutcome {
  if (!input.configured) return { kind: 'screen', state: 'not_available', signIn: false };
  switch (input.session.status) {
    case 'restoring':
    case 'signing_out':
      return { kind: 'screen', state: 'loading', signIn: false };
    case 'signing_in':
      // the form stays mounted while the provider answers, so what was typed, the code step and a
      // failure are not lost (review B1)
      return { kind: 'screen', state: 'sign_in_required', signIn: true };
    case 'unavailable':
      // sign-out is offered: it always ends signed out here, whatever the provider answers
      return {
        kind: 'screen',
        state: 'provider_unavailable',
        signIn: false,
        signOut: true,
        retry: 'restore',
      };
    case 'signed_out':
      return {
        kind: 'screen',
        state: input.session.signedOutByUser === true ? 'signed_out' : 'sign_in_required',
        signIn: true,
      };
    case 'session_expired':
      return {
        kind: 'screen',
        state: 'session_expired',
        signIn: true,
        signOut: true,
        ...(input.confirmOnly === true ? { confirmOnly: true as const } : {}),
      };
    case 'signed_in':
      break;
  }
  const { access } = input;
  if (access.phase === 'checking') {
    return { kind: 'screen', state: 'loading', signIn: false, signOut: true };
  }
  if (access.phase === 'granted') {
    return {
      kind: 'shell',
      permissions: access.permissions,
      ...(access.userId === undefined ? {} : { userId: access.userId }),
      ...(access.degraded === undefined ? {} : { degraded: access.degraded }),
    };
  }
  return {
    kind: 'screen',
    state: access.state,
    signIn: access.state === 'session_expired',
    signOut: true,
    ...(RETRY_ACCESS.has(access.state) ? { retry: 'access' as const } : {}),
    ...(access.reference === undefined ? {} : { reference: access.reference }),
  };
}
