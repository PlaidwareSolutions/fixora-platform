import type { ApiFailure, OpsCaseCommandResponse } from '@fixora/api-client';
import { refusedWith, repeatable } from '@fixora/staff-shell';

import { UUID } from './bodies';
import { type DispatchDeps, type DispatchResult, keyed, submitCommand } from './dispatch-api';
import { type DispatchRefusal, dispatchRefusalOf } from './refusals';

/**
 * The link between a dispatch exception and its Operations case (FIX-OPSW-006 Part 2, P2-1 to
 * P2-5; primary flow step 5). One command, `CreateOpsCase`, with the kind `DISPATCH` about the
 * service request by reference: the server keeps one working case per subject and kind (OD-W8-14
 * A), so its duplicate refusal names the case that already exists and that case is the link. No
 * read finds a case by its subject, so nothing is looked up before the person asks (G-OPSW-006-4).
 * The case's own work, a manual action with its second person included, is done in the case
 * workspace (FIX-OPSW-010, FIX-OPSW-011); nothing here changes the request.
 */

/** The server's key of `createOpsCase` (migration 0100; held to the seed by a contract test). */
export const OPS_CASE_CREATE_PERMISSION = 'ops-case.create';

/** What the workbench sends: the dispatch kind about this service request, nothing else. */
export const DISPATCH_CASE_KIND = 'DISPATCH';
export const DISPATCH_CASE_SUBJECT = 'SERVICE_REQUEST';

export const dispatchCaseBody = (requestId: string) =>
  ({
    case_kind: DISPATCH_CASE_KIND,
    subject_type: DISPATCH_CASE_SUBJECT,
    subject_id: requestId,
  }) as const;

/**
 * The case the request is linked to: one this command opened (`earlier`: a try of the same press had
 * opened it; what holds of it now is in the case), or the working one the server named.
 */
export interface DispatchCaseLink {
  readonly how: 'opened' | 'earlier' | 'existing';
  readonly caseId: string;
}

export const DUPLICATE = 'OPERATIONS_CASE_DUPLICATE';

/** The working case a duplicate refusal names, when it is an identifier; else nothing. */
export function existingCaseOf(failure: ApiFailure): string | undefined {
  if (failure.kind !== 'api' || failure.code !== DUPLICATE) return undefined;
  const id = failure.details.case_id;
  return typeof id === 'string' && UUID.test(id) ? id : undefined;
}

/**
 * Open the dispatch case of a request, or learn the working one. The duplicate refusal is an
 * answer, not an error: nothing was written and the case it names is shown as the link. A
 * duplicate that names no usable case stays a refusal.
 */
export async function openDispatchCase(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
): Promise<DispatchResult<DispatchCaseLink>> {
  const body = dispatchCaseBody(requestId);
  const key = `${scope}:open-case`;
  let existing: string | undefined;
  let reference = '';
  const answer = await repeatable<OpsCaseCommandResponse, DispatchResult<OpsCaseCommandResponse>>(
    deps.drafts,
    { scope: key, about: body, settled: refusedWith(DUPLICATE) },
    (intent) => {
      reference = intent.correlationId;
      return deps.api.call('createOpsCase', { body, ...keyed(intent) });
    },
    (send) =>
      submitCommand<OpsCaseCommandResponse, DispatchRefusal>(deps, key, body, send, (failure) => {
        existing = existingCaseOf(failure);
        return dispatchRefusalOf(failure);
      }),
  );
  if (answer.ok) {
    // the client does not check a success body: a case that is not an identifier is no link
    const opened = (answer.data as { case?: { id?: unknown } } | null | undefined)?.case?.id;
    if (typeof opened !== 'string' || !UUID.test(opened)) {
      return { ok: false, refusal: { id: 'case_not_opened', effect: 'keep', reference } };
    }
    return {
      ok: true,
      data: { how: answer.replayed ? 'earlier' : 'opened', caseId: opened },
      replayed: answer.replayed,
    };
  }
  if (existing !== undefined) {
    // an answer, so this submission is over: the next click is a new one with its own key
    deps.drafts.forgetIntent(key);
    return { ok: true, data: { how: 'existing', caseId: existing }, replayed: false };
  }
  return answer.refusal.earlierUnknown === undefined
    ? answer
    : { ok: false, refusal: { ...answer.refusal, earlierUnknown: 'case' } };
}
