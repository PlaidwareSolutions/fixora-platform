import type { OpsCaseSlaStatusResponse } from '@fixora/api-client';

import { readCall } from '../dispatch/dispatch-api';
import type { CaseDeps, CaseResult } from './case-api';
import { caseRefusalOf } from './refusals';

/**
 * A case's age as the server measured it (FIX-OPSW-013 D-1, D-2; OD-W8-05 B: age only). The answer
 * of `GetSLAStatus` holds `opened_at`, the server's `measured_at` and `age_seconds`; it holds no
 * target and no status of a target, so this screen shows no mark of either and derives none
 * (Constitution section 13 rule 6). When the owner names targets, the server's answer carries the
 * status and the screen shows what it says.
 */

export type CaseAge = OpsCaseSlaStatusResponse;

/** GetSLAStatus for one case. The read writes no audit row. */
export const readCaseAge = (deps: CaseDeps, caseId: string): Promise<CaseResult<CaseAge>> =>
  readCall(
    deps,
    (correlationId) => deps.api.call('getOpsCaseSlaStatus', { params: { caseId }, correlationId }),
    caseRefusalOf,
  );

/**
 * The server's whole seconds as words: "Under a minute", then whole minutes under an hour, whole
 * hours under two days, whole days after (hours and days as on the queue screens, FIX-OPSW-002
 * D-3; minutes are this screen's own). A count that is not a whole number of seconds from zero up
 * is not shown as an age.
 */
export function ageText(seconds: number): string {
  if (!Number.isSafeInteger(seconds) || seconds < 0) return 'Unknown';
  if (seconds < 60) return 'Under a minute';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes === 1 ? '1 minute' : `${String(minutes)} minutes`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours === 1 ? '1 hour' : `${String(hours)} hours`;
  return `${String(Math.floor(hours / 24))} days`;
}
