import { OPERATIONS, type OperationId } from '@fixora/api-client';
import type { ForwardedOperation } from '@fixora/platform-auth/staff-session';

/**
 * The operations this application calls, and so the only ones its backend-for-frontend forwards to
 * the API (FIX-SEC-005 D8). The source scan (`source-scan.test.ts`) holds this list equal to the
 * operations the code calls, so a new call is added here in the same change or the suite fails.
 */
export const FORWARDED_OPERATION_IDS = Object.freeze([
  'getCurrentUserContext',
  'listHumanReviewQueue',
  'listHeldCases',
  'routeHeldCaseToReview',
  'startHumanReview',
  'getDiagnosticEvidence',
  'completeHumanReview',
  'closeWithSafetyGuidance',
  'concludeHeldCaseWithResult',
] as const satisfies readonly OperationId[]);

/** Method and contract path of each forwarded operation, from the generated operation table. */
export const FORWARDED_OPERATIONS: readonly ForwardedOperation[] = Object.freeze(
  FORWARDED_OPERATION_IDS.map((id) =>
    Object.freeze({ method: OPERATIONS[id].method, path: OPERATIONS[id].path }),
  ),
);
