import {
  type ApiClient,
  type ApiResult,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import {
  type AccessState,
  MULTI_FACTOR_CODE,
  SESSION_TOO_OLD_CODE,
  accessFromResult,
} from './access';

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
  // renewing the same session cures neither a missing factor nor a session past its 8 hours
  if (
    answer.failure.kind === 'api' &&
    (answer.failure.code === MULTI_FACTOR_CODE || answer.failure.code === SESSION_TOO_OLD_CODE)
  ) {
    return false;
  }
  return classifyFailure(answer.failure) === 'session_expired';
}

/**
 * FIX-SEC-004 D7 (FIX-OPSW-001 hand-off H-10): `GET /me` cannot say whether the session has a second
 * factor or is past the staff limit (it is open to every status and declares neither rule), so a
 * person the context admits is admitted only once the first staff-only read, the review queue (which
 * declares both), also passes. Its data is discarded here; the queue screen reads it again.
 */
export async function loadAccess(
  api: ApiClient,
  session: Pick<SessionController, 'withRenewal'>,
): Promise<AccessState> {
  const context = await session.withRenewal(
    () => api.call('getCurrentUserContext', { correlationId: createCorrelation().correlationId }),
    isExpiredAnswer,
  );
  const decided = accessFromResult(context);
  if (decided.phase !== 'granted') return decided;
  const staffRead = await session.withRenewal(
    () => api.call('listHumanReviewQueue', { correlationId: createCorrelation().correlationId }),
    isExpiredAnswer,
  );
  return staffRead.ok ? decided : accessFromResult(staffRead);
}
