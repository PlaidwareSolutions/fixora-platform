import {
  type ApiResult,
  type ClaimDetailResponse,
  type ClaimEvidenceRequest,
  type ClaimListResponse,
  type ClaimResponse,
  type DecideClaimRequest,
  type ClaimStepRequest,
  type Intent,
  type OpenClaimRequest,
  type RecordedClaimEvidenceResponse,
  createCorrelation,
  createIntent,
  runCommand,
} from '@fixora/api-client';

import { RECENT_SIGN_IN_CODE } from '../access';
import { isExpiredAnswer } from '../load-access';
import type { ReviewDeps } from '../review/review-api';
import type { ActionResult } from '../review/use-action';
import { type ClaimRefusal, claimRefusalOf } from './refusals';

/**
 * Every call the claim screens make (FIX-OPSW-009 D-2), with the mechanics of the credential review
 * screens (`credential-api.ts`): the generated client only, the credential renewed once through the
 * session controller, one `Idempotency-Key` per submission held in the in-memory draft store (a retry
 * of the same body reuses it, an edited body gets a new one), and no retry after a person change or a
 * sign-out (G-CMD-RETRY-PERSON-1). No server prose reaches a screen.
 */

export type ClaimDeps = ReviewDeps;
export type ClaimResult<T> = ActionResult<T, ClaimRefusal>;

/** The claim states, in the chain's one order (FIX-RISK-009 section 5). */
export type ClaimStatus = ClaimResponse['status'];
export const CLAIM_STATUSES: readonly ClaimStatus[] = Object.freeze([
  'OPEN',
  'EVIDENCE_GATHERING',
  'REVIEW',
  'DECISION',
  'REMEDIATION',
  'CLOSED',
]);
export const isClaimStatus = (value: unknown): value is ClaimStatus =>
  typeof value === 'string' && (CLAIM_STATUSES as readonly string[]).includes(value);

export type EvidenceKind = ClaimEvidenceRequest['kind'];
export const EVIDENCE_KINDS: readonly EvidenceKind[] = Object.freeze(['WORK_ORDER', 'INCIDENT']);

/** The pattern of an outcome code (`DecideClaimRequest`): an upper-case token. */
export const OUTCOME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** A uuid as the contract's `format: uuid` reads it. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (text: string): boolean => UUID.test(text);

/** One read of a Trust & Risk staff route (claims, complaints, incidents: FIX-OPSW-009). */
export function readWith<T>(
  deps: ClaimDeps,
  send: (correlationId: string) => Promise<ApiResult<T>>,
): Promise<ClaimResult<T>> {
  const { correlationId } = createCorrelation();
  return deps.session
    .withRenewal(() => send(correlationId), isExpiredAnswer)
    .then((answer): ClaimResult<T> =>
      answer.ok
        ? { ok: true, data: answer.data, replayed: false }
        : { ok: false, refusal: claimRefusalOf(answer.failure) },
    );
}

/** The claims in one state, oldest opened first, at most 50 (`truncated` says more exist). */
export const readClaims = (
  deps: ClaimDeps,
  status: ClaimStatus,
): Promise<ClaimResult<ClaimListResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('listClaims', { query: { status }, correlationId }),
  );

/** One claim with its evidence references and steps; the server audits the read. */
export const readClaim = (
  deps: ClaimDeps,
  claimId: string,
): Promise<ClaimResult<ClaimDetailResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getClaim', { params: { claimId }, correlationId }),
  );

/**
 * Renewing the same session does not make a sign-in recent (FIX-MGMT-001 D10): the power action's
 * refusal is answered by the step-up (D-9), not by a renewal and a resend.
 */
const isExpiredForCommand = (answer: ApiResult<unknown>): boolean =>
  !(!answer.ok && answer.failure.kind === 'api' && answer.failure.code === RECENT_SIGN_IN_CODE) &&
  isExpiredAnswer(answer);

/** One confirmed Trust & Risk command (claims, complaints, incidents: FIX-OPSW-009). */
export async function submit<T>(
  deps: ClaimDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<ClaimResult<T>> {
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () => createIntent());
  const bound = deps.session.bind();
  const outcome = await runCommand(
    (attempt) => bound.withRenewal(() => send(attempt), isExpiredForCommand),
    {
      intent,
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      stillCurrent: bound.current,
    },
  );
  if (outcome.ok) {
    deps.drafts.forgetIntent(scope);
    return { ok: true, data: outcome.data, replayed: outcome.replayed };
  }
  if (outcome.state === 'aborted') deps.drafts.forgetIntent(scope);
  return { ok: false, refusal: claimRefusalOf(outcome.failure) };
}

export const keyed = (intent: Intent) => ({
  idempotencyKey: intent.idempotencyKey,
  correlationId: intent.correlationId,
});

/** The draft scope of one claim's workbench: every key and field of it starts with this. */
export const claimScope = (claimId: string): string => `claims-${claimId}`;
/** The draft scope of the open form on the list. */
export const OPEN_SCOPE = 'claims-open';

export const openBody = (workOrderId: string, incidentId: string): OpenClaimRequest => ({
  work_order_id: workOrderId,
  incident_id: incidentId === '' ? null : incidentId,
});

export const evidenceBody = (kind: EvidenceKind, referenceId: string): ClaimEvidenceRequest => ({
  kind,
  reference_id: referenceId,
});

export const stepBody = (expectedVersion: number): ClaimStepRequest => ({
  expected_version: expectedVersion,
});

export const decideBody = (expectedVersion: number, outcomeCode: string): DecideClaimRequest => ({
  expected_version: expectedVersion,
  outcome_code: outcomeCode,
});

/**
 * What an open command answers. The server refuses no second record on a work order, so the key is
 * kept after a lost answer and a repeat is a replay of the first one; the record may be closed since,
 * so its state is read: `now` is `new` when this press opened it, else the state read (`unread` when
 * it could not be).
 */
export interface Opened<T extends { readonly status: string }> {
  readonly record: T;
  readonly now: 'new' | 'unread' | T['status'];
}

export async function withStateNow<T extends { readonly status: string }>(
  answer: ClaimResult<T>,
  read: (opened: T) => Promise<ClaimResult<T>>,
): Promise<ClaimResult<Opened<T>>> {
  if (!answer.ok) return answer;
  if (!answer.replayed) return { ...answer, data: { record: answer.data, now: 'new' } };
  const current = await read(answer.data);
  return {
    ...answer,
    data: current.ok
      ? { record: current.data, now: current.data.status }
      : { record: answer.data, now: 'unread' },
  };
}

export async function openClaim(
  deps: ClaimDeps,
  workOrderId: string,
  incidentId: string,
): Promise<ClaimResult<Opened<ClaimResponse>>> {
  const body = openBody(workOrderId, incidentId);
  const answer = await submit(deps, `${OPEN_SCOPE}:open`, body, (intent) =>
    deps.api.call('openClaim', { body, ...keyed(intent) }),
  );
  return withStateNow(answer, async (opened) => {
    const now = await readClaim(deps, opened.claim_id);
    return now.ok ? { ...now, data: now.data.claim } : now;
  });
}

export function recordEvidence(
  deps: ClaimDeps,
  scope: string,
  claimId: string,
  kind: EvidenceKind,
  referenceId: string,
): Promise<ClaimResult<RecordedClaimEvidenceResponse>> {
  const body = evidenceBody(kind, referenceId);
  return submit(deps, `${scope}:evidence`, body, (intent) =>
    deps.api.call('recordClaimEvidence', { params: { claimId }, body, ...keyed(intent) }),
  );
}

/** The four claim steps that carry only the version read. */
export type ClaimStep = 'review' | 'remediation' | 'close' | 'withdraw';

export function claimStep(
  deps: ClaimDeps,
  scope: string,
  claimId: string,
  step: ClaimStep,
  expectedVersion: number,
): Promise<ClaimResult<ClaimResponse>> {
  const body = stepBody(expectedVersion);
  const params = { claimId };
  // one literal call per step, so the source scan sees every operation the app calls
  return submit(deps, `${scope}:${step}`, body, (intent) => {
    switch (step) {
      case 'review':
        return deps.api.call('submitClaimForReview', { params, body, ...keyed(intent) });
      case 'remediation':
        return deps.api.call('startClaimRemediation', { params, body, ...keyed(intent) });
      case 'close':
        return deps.api.call('closeClaim', { params, body, ...keyed(intent) });
      case 'withdraw':
        return deps.api.call('withdrawClaim', { params, body, ...keyed(intent) });
    }
  });
}

/** A power action (OD-RISK-009-03 placeholder): the server asks for a sign-in within 15 minutes. */
export function decideClaim(
  deps: ClaimDeps,
  scope: string,
  claimId: string,
  expectedVersion: number,
  outcomeCode: string,
): Promise<ClaimResult<ClaimResponse>> {
  const body = decideBody(expectedVersion, outcomeCode);
  return submit(deps, `${scope}:decide`, body, (intent) =>
    deps.api.call('decideClaim', { params: { claimId }, body, ...keyed(intent) }),
  );
}
