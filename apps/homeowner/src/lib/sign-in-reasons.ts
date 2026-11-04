import type { SignInFailureReason } from '@fixora/auth-client';

import type { ViewState } from '../components/state-view';

/**
 * How a sign-in failure reads to the person. `expired` is a code or link that ran out (or was
 * lost with a reload), which is sign-in copy, never "your session has ended" (review 17).
 */
const STATE_OF_REASON: Readonly<Record<SignInFailureReason, ViewState>> = {
  invalid: 'validation',
  expired: 'code_expired',
  rate_limited: 'rate_limited',
  unavailable: 'provider_unavailable',
  cancelled: 'aborted',
  not_supported: 'sign_in_unavailable',
  weak_password: 'validation',
};

export function stateOfSignInFailure(reason: SignInFailureReason): ViewState {
  return STATE_OF_REASON[reason];
}
