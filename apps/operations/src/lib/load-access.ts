import {
  type ApiClient,
  type ApiResult,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { type AccessState, MULTI_FACTOR_CODE, accessFromResult } from './access';

/**
 * The one server read of the shell (FIX-OPSW-001 D3, D6): `getCurrentUserContext` through the
 * generated client. A refused credential is renewed once where the provider allows it before the
 * session is marked expired (the controller's `withRenewal`); the answer becomes an access state.
 * Pure of React so the integration tests run the real session controller and the real client.
 */

/**
 * Whether an answer says the credential or session was refused. A missing second factor is a 401
 * too, but signing in again (or renewing) does not cure it, so it is not an expired session (D5).
 */
export function isExpiredAnswer(answer: ApiResult<unknown>): boolean {
  if (answer.ok) return false;
  if (answer.failure.kind === 'api' && answer.failure.code === MULTI_FACTOR_CODE) return false;
  return classifyFailure(answer.failure) === 'session_expired';
}

export async function loadAccess(
  api: ApiClient,
  session: Pick<SessionController, 'withRenewal'>,
): Promise<AccessState> {
  const { correlationId } = createCorrelation();
  const answer = await session.withRenewal(
    () => api.call('getCurrentUserContext', { correlationId }),
    isExpiredAnswer,
  );
  return accessFromResult(answer);
}
