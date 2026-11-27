import type { ApiClient, ApiResult, CommandOutcome, Intent } from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import type { PendingChangeView } from './read';

/**
 * The homeowner's answer to a scope change (FIX-HO-012 D-4, D-5, D-8): the one module that calls
 * `ApproveScopeChange` and `RejectScopeChange`. It sends exactly the change the page rendered (its
 * version and proposed version, invariant 4) and turns the server's answer into what the page says.
 * It decides nothing: whether an answer is offered is the server's statement (`can_*`), and every
 * refusal is the server's.
 */
export type Answer = 'approve' | 'reject';

/** One intent per change (the step) and per answer, version and proposal (the payload), D-8. */
export const decisionStep = (change: PendingChangeView): string => `scope-change:${change.id}`;
export const decisionPayload = (answer: Answer, change: PendingChangeView): string =>
  `${answer}:${String(change.version)}:${change.proposedId}`;

/** The body of `ScopeDecisionRequest`: what the person saw, nothing else. */
export function decisionBody(change: PendingChangeView): {
  readonly expected_version: number;
  readonly proposed_scope_version_id: string;
} {
  return Object.freeze({
    expected_version: change.version,
    proposed_scope_version_id: change.proposedId,
  });
}

/** The one send of an answer, with the intent's key (the server replays the same key). */
export function sendDecision(
  api: Pick<ApiClient, 'call'>,
  workOrderId: string,
  change: PendingChangeView,
  answer: Answer,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  const input = {
    params: { workOrderId, scopeChangeId: change.id },
    body: decisionBody(change),
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  return answer === 'approve'
    ? api.call('approveScopeChange', input)
    : api.call('rejectScopeChange', input);
}

export type DecisionResult =
  /** The server recorded this answer (its 200). */
  | { readonly kind: 'recorded'; readonly answer: Answer }
  /** A 409: the change was answered or changed meanwhile, or is stale; nothing was recorded. */
  | { readonly kind: 'conflict' }
  /** A stale sign-in (ADR-0014 decision 2) or an ended session: sign in again, then answer again. */
  | { readonly kind: 'step_up' }
  | { readonly kind: 'failed'; readonly state: ViewState; readonly reference?: string };

export function settleDecision(outcome: CommandOutcome<unknown>, answer: Answer): DecisionResult {
  if (outcome.ok) return { kind: 'recorded', answer };
  if (outcome.state === 'conflict') return { kind: 'conflict' };
  if (outcome.state === 'session_expired') return { kind: 'step_up' };
  return { kind: 'failed', state: outcome.state, reference: outcome.failure.correlationId };
}

/** The words of each result (presentation; the approval wording is marked not for release). */
export const DECISION_COPY = Object.freeze({
  recorded: Object.freeze({
    approve: 'Fixora recorded your approval of the change.',
    reject: 'Fixora recorded that you declined the change.',
  }),
  conflict:
    'This change was answered or changed before your answer reached Fixora. Nothing was recorded from your answer. This page now shows what Fixora holds.',
  stepUpHeading: 'Sign in again to continue',
  stepUp:
    'For your security, answering a change to the scope of work needs a sign-in from the last 15 minutes. Sign in again, then choose your answer once more.',
});
