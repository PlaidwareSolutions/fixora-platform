import {
  type ApiClient,
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { MULTI_FACTOR_CODE, RECENT_SIGN_IN_CODE, SESSION_TOO_OLD_CODE } from './access';
import { isExpiredAnswer } from './load-access';
import type { NoticeStore } from '@fixora/staff-shell';

/**
 * The recent sign-in a power action needs (FIX-MGMT-001 D10; ADR-0014 decision 2; the homeowner
 * precedent `apps/homeowner/src/lib/account/passkeys.ts`). A later Management screen asks this
 * before it opens the confirmation of a power action; the server still enforces the window on the
 * command itself, so this is the server's verdict shown early, never the client's rule.
 *
 * `recent`: go on. `step_up`: the server refused the sign-in as too old (or the session ended); the
 * notice is raised and the session marked expired, so the gate shows the sign-in form in place,
 * what was typed is kept above the gate (A-43) and the screen asks again once the person is back.
 * `failed`: any other answer (including the two staff-rule refusals), as its client state with the
 * support reference.
 */
export type RecentSignIn =
  | { readonly kind: 'recent' }
  | { readonly kind: 'step_up' }
  | { readonly kind: 'failed'; readonly state: ClientState; readonly reference?: string };

export interface RecentSignInDeps {
  readonly api: Pick<ApiClient, 'call'>;
  readonly session: Pick<SessionController, 'withRenewal' | 'markExpired'>;
  readonly notices: Pick<NoticeStore, 'raise'>;
}

/** Renewing the same session does not make a sign-in recent: the refusal is not an expired credential. */
const isExpired = (answer: ApiResult<unknown>): boolean =>
  !(!answer.ok && answer.failure.kind === 'api' && answer.failure.code === RECENT_SIGN_IN_CODE) &&
  isExpiredAnswer(answer);

export async function confirmRecentSignIn(deps: RecentSignInDeps): Promise<RecentSignIn> {
  const answer = await deps.session.withRenewal(
    () =>
      deps.api.call('confirmRecentSignIn', { correlationId: createCorrelation().correlationId }),
    isExpired,
  );
  if (answer.ok) return { kind: 'recent' };
  const { failure } = answer;
  const state = classifyFailure(failure);
  const code = failure.kind === 'api' ? failure.code : undefined;
  // a missing second factor or a session past its 8 hours is not cured by signing in again over it:
  // those stay failures (the session-limit guard signs out for the second; the gate's own read
  // opens the second-factor screen for the first)
  const staffRule = code === MULTI_FACTOR_CODE || code === SESSION_TOO_OLD_CODE;
  if (code === RECENT_SIGN_IN_CODE || (state === 'session_expired' && !staffRule)) {
    deps.notices.raise('recent_sign_in_required');
    // a refused credential is an ended session: only the other answer keeps the person signed in
    deps.session.markExpired(code === RECENT_SIGN_IN_CODE ? 'recent_sign_in' : undefined);
    return { kind: 'step_up' };
  }
  return { kind: 'failed', state, reference: failure.correlationId };
}
