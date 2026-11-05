import type { SessionState } from '@fixora/auth-client';

import type { AccessState, DenialState } from './access';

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
  | { readonly kind: 'shell'; readonly permissions: readonly string[] }
  | {
      readonly kind: 'screen';
      readonly state: ScreenState;
      /** Show the sign-in form on this screen. */
      readonly signIn: boolean;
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
}): GateOutcome {
  if (!input.configured) return { kind: 'screen', state: 'not_available', signIn: false };
  switch (input.session.status) {
    case 'restoring':
    case 'signing_in':
    case 'signing_out':
      return { kind: 'screen', state: 'loading', signIn: false };
    case 'unavailable':
      return { kind: 'screen', state: 'provider_unavailable', signIn: false, retry: 'restore' };
    case 'signed_out':
      return {
        kind: 'screen',
        state: input.session.signedOutByUser === true ? 'signed_out' : 'sign_in_required',
        signIn: true,
      };
    case 'session_expired':
      return { kind: 'screen', state: 'session_expired', signIn: true };
    case 'signed_in':
      break;
  }
  const { access } = input;
  if (access.phase === 'checking') return { kind: 'screen', state: 'loading', signIn: false };
  if (access.phase === 'granted') return { kind: 'shell', permissions: access.permissions };
  return {
    kind: 'screen',
    state: access.state,
    signIn: access.state === 'session_expired',
    ...(RETRY_ACCESS.has(access.state) ? { retry: 'access' as const } : {}),
    ...(access.reference === undefined ? {} : { reference: access.reference }),
  };
}
