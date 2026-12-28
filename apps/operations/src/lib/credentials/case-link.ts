import type { OpsCaseCommandResponse } from '@fixora/api-client';
import { refusedWith, repeatable } from '@fixora/staff-shell';

import { DUPLICATE, existingCaseOf } from '../dispatch/case-link';
import { UUID } from './bodies';
import { type CredentialDeps, type CredentialResult, keyed, submit } from './credential-api';

/**
 * The link between a credential review and its Operations case (FIX-OPSW-007 Part 2, P2-7, D-12), as
 * the dispatch case link (FIX-OPSW-006 Part 2). One command, `CreateOpsCase`, with the kind
 * `CREDENTIAL` about the technician or the company by reference. The server keeps one working case per
 * subject and kind (OD-W8-14 A), so its duplicate refusal names the case that exists and that case is
 * the link. Nothing here changes the technician or the company.
 */
export const CREDENTIAL_CASE_KIND = 'CREDENTIAL';
export type CaseSubject = 'TECHNICIAN' | 'CONTRACTOR';

export const reviewCaseBody = (subject: CaseSubject, subjectId: string) =>
  ({ case_kind: CREDENTIAL_CASE_KIND, subject_type: subject, subject_id: subjectId }) as const;

export interface ReviewCaseLink {
  /** `earlier`: a try of the same press had opened it; what holds of it now is in the case. */
  readonly how: 'opened' | 'earlier' | 'existing';
  readonly caseId: string;
}

export async function openReviewCase(
  deps: CredentialDeps,
  scope: string,
  subject: CaseSubject,
  subjectId: string,
): Promise<CredentialResult<ReviewCaseLink>> {
  const body = reviewCaseBody(subject, subjectId);
  const key = `${scope}:open-case`;
  let existing: string | undefined;
  let reference = '';
  const answer = await repeatable<OpsCaseCommandResponse, CredentialResult<OpsCaseCommandResponse>>(
    deps.drafts,
    { scope: key, about: body, settled: refusedWith(DUPLICATE) },
    (intent) => {
      reference = intent.correlationId;
      return deps.api.call('createOpsCase', { body, ...keyed(intent) });
    },
    (send) =>
      submit(deps, key, body, send, (failure) => {
        existing = existingCaseOf(failure);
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
    // an answer, so this submission is over: the next one has its own key
    deps.drafts.forgetIntent(key);
    return { ok: true, data: { how: 'existing', caseId: existing }, replayed: false };
  }
  return answer.refusal.earlierUnknown === undefined
    ? answer
    : { ok: false, refusal: { ...answer.refusal, earlierUnknown: 'case' } };
}
