import {
  type ApiClient,
  type ApiFailure,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import type { RegisterPasskeyOutcome, SessionController } from '@fixora/auth-client';

import type { ViewState } from '../../components/state-view';
import { isExpiredAnswer } from '../commands';
import { stateOfSignInFailure } from '../sign-in-reasons';

/**
 * Changing a passkey (FIX-HO-021 AC-06, D7): the server's recent sign-in check comes first
 * (`confirmRecentSignIn`, ADR-0014 decision 2, 15 minutes); only a "recent" answer lets the provider
 * call run. A refusal for a stale sign-in is a `step_up`: the person signs in again (the in-place
 * panel of the protected screen) and asks again. The client never decides recency itself. The server
 * cannot see the provider call itself, so this is a check, not an enforcement point (plan M3).
 */
export type PasskeyChange =
  | { readonly kind: 'done' }
  | { readonly kind: 'step_up' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly state: ViewState; readonly reference?: string };

export interface PasskeyChangeDeps {
  readonly api: Pick<ApiClient, 'call'>;
  readonly session: Pick<SessionController, 'withRenewal'>;
  /** The provider call, run only after the server confirmed a recent sign-in. */
  readonly change: () => Promise<RegisterPasskeyOutcome>;
}

const isStepUp = (failure: ApiFailure): boolean =>
  failure.kind === 'api' && failure.code === 'AUTH_RECENT_SIGN_IN_REQUIRED';

export async function changePasskey(deps: PasskeyChangeDeps): Promise<PasskeyChange> {
  const { correlationId } = createCorrelation();
  const gate = await deps.session.withRenewal(
    () => deps.api.call('confirmRecentSignIn', { correlationId }),
    isExpiredAnswer,
  );
  if (!gate.ok) {
    const state = classifyFailure(gate.failure);
    // a stale sign-in, or a session that ended meanwhile: either way the person signs in again
    if (isStepUp(gate.failure) || state === 'session_expired') return { kind: 'step_up' };
    return { kind: 'failed', state, reference: gate.failure.correlationId };
  }
  const outcome = await deps.change();
  if (outcome.kind === 'registered') return { kind: 'done' };
  if (outcome.reason === 'cancelled') return { kind: 'cancelled' };
  return { kind: 'failed', state: stateOfSignInFailure(outcome.reason) };
}

/** Whether the browser can do passkeys at all; false on the server and in browsers without WebAuthn. */
export function passkeysSupported(scope: { PublicKeyCredential?: unknown } | undefined): boolean {
  return scope !== undefined && typeof scope.PublicKeyCredential === 'function';
}
