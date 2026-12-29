import {
  type ApiClient,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  classifyFailure,
} from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';

/**
 * The private feedback of the person asked (FIX-HO-014 Part 4, plan P4-9; founder round 34 item 5,
 * OD-ENG-001-01): the one module that calls `getWorkOrderReview` and `submitReview`. The five
 * questions and their answers are the founder's, word for word; every answer is optional, none is
 * preselected, there is no score and no text field. It decides nothing: whether a request exists and
 * whether it was sent are the server's answer. Nothing is sent without a connection, nothing is
 * stored on the device, and no answer reaches a log, a report or an analytics event.
 */

/** The founder's five questions (round 34 item 5), in the founder's order, with their answers. */
export const FEEDBACK_QUESTIONS = Object.freeze([
  {
    key: 'arrived_in_window',
    question: 'Did the technician arrive in the scheduled window?',
    answers: [
      ['YES', 'Yes'],
      ['NO', 'No'],
    ],
  },
  {
    key: 'work_explained',
    question: 'Was the work explained clearly before it started?',
    answers: [
      ['YES', 'Yes'],
      ['PARTLY', 'Partly'],
      ['NO', 'No'],
    ],
  },
  {
    key: 'problem_fixed',
    question: 'Is the problem fixed?',
    answers: [
      ['YES', 'Yes'],
      ['PARTLY', 'Partly'],
      ['NO', 'No'],
      ['TOO_EARLY_TO_TELL', 'Too early to tell'],
    ],
  },
  {
    key: 'area_left_clean',
    question: 'Was the work area left clean?',
    answers: [
      ['YES', 'Yes'],
      ['NO', 'No'],
    ],
  },
  {
    key: 'would_book_again',
    question: 'Would you book us again?',
    answers: [
      ['YES', 'Yes'],
      ['MAYBE', 'Maybe'],
      ['NO', 'No'],
    ],
  },
] as const);

export type FeedbackQuestionKey = (typeof FEEDBACK_QUESTIONS)[number]['key'];

/** The person's choices so far: a question not chosen is not answered. */
export type FeedbackChoices = Readonly<Partial<Record<FeedbackQuestionKey, string>>>;

export type FeedbackRead =
  /** No request for this person (none made, or not theirs): the page shows no feedback section. */
  | { readonly kind: 'none' }
  /** The request, waiting for the person's answers, at the version the server stated. */
  | { readonly kind: 'requested'; readonly reviewId: string; readonly version: number }
  /** The person already sent it; nothing more can be sent. */
  | { readonly kind: 'sent' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The allowlist reader of the review read: an answer it cannot read shows no section. */
export function readFeedback(raw: unknown): FeedbackRead {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'none' };
  const record = raw as Record<string, unknown>;
  const id = Object.hasOwn(record, 'id') ? record.id : undefined;
  const state = Object.hasOwn(record, 'state') ? record.state : undefined;
  const version = Object.hasOwn(record, 'version') ? record.version : undefined;
  if (typeof id !== 'string' || !UUID.test(id)) return { kind: 'none' };
  if (state === 'SUBMITTED') return { kind: 'sent' };
  if (state !== 'REQUESTED') return { kind: 'none' };
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return { kind: 'none' };
  }
  return { kind: 'requested', reviewId: id, version };
}

type Caller = Pick<ApiClient, 'call'>;

/** The page's one feedback read: a refusal (no request, or another person's) is no section. */
export async function loadFeedback(
  api: Caller,
  workOrderId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<FeedbackRead>> {
  const answer = await api.call('getWorkOrderReview', {
    params: { workOrderId },
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  });
  if (answer.ok) return { ok: true, data: readFeedback(answer.data) };
  const state = classifyFailure(answer.failure);
  if (state === 'forbidden' || state === 'not_found') return { ok: true, data: { kind: 'none' } };
  return answer;
}

/** The choices with one question's answer taken back (that question is then not answered). */
export const clearChoice = (choices: FeedbackChoices, key: FeedbackQuestionKey): FeedbackChoices =>
  Object.fromEntries(Object.entries(choices).filter(([question]) => question !== key));

/** The body's answers: only the questions chosen, each with a code the question offers. */
export function feedbackAnswers(choices: FeedbackChoices): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const q of FEEDBACK_QUESTIONS) {
    const chosen = choices[q.key];
    if (chosen !== undefined && q.answers.some(([code]) => code === chosen))
      answers[q.key] = chosen;
  }
  return answers;
}

/** One intent per review (the step) and per version and answers sent (the payload, FIX-HO-002 D6). */
export const feedbackStep = (reviewId: string): string => `feedback:${reviewId}`;
export const feedbackPayload = (version: number, choices: FeedbackChoices): string =>
  `${String(version)}:${JSON.stringify(feedbackAnswers(choices))}`;

export type FeedbackResult =
  /**
   * The server's 200: Fixora has the feedback. FIX-HO-020: with the correlation id of the command
   * the server answered (the `review_submitted` event carries it; never an answer).
   */
  | { readonly kind: 'sent'; readonly correlationId?: string }
  /** A 409 (already sent, or a stale version): nothing new was recorded; the section re-reads. */
  | { readonly kind: 'conflict' }
  /** The session ended: sign in, then send again. */
  | { readonly kind: 'step_up' }
  /** 403: refused, with no reason (the server states none). */
  | { readonly kind: 'refused' }
  /** 400: the server did not accept the answers. */
  | { readonly kind: 'invalid' }
  /** No question was answered: nothing was sent (the page's own check). */
  | { readonly kind: 'empty' }
  /** No connection: either nothing was sent, or the answer was lost; never shown as sent. */
  | { readonly kind: 'offline' }
  | { readonly kind: 'failed'; readonly state: ViewState; readonly reference?: string };

export function settleFeedback(outcome: CommandOutcome<unknown>): FeedbackResult {
  if (outcome.ok) return { kind: 'sent', correlationId: outcome.intent.correlationId };
  switch (outcome.state) {
    case 'session_expired':
      return { kind: 'step_up' };
    case 'conflict':
      return { kind: 'conflict' };
    case 'forbidden':
      return { kind: 'refused' };
    case 'validation':
      return { kind: 'invalid' };
    case 'offline':
      return { kind: 'offline' };
    default:
      return { kind: 'failed', state: outcome.state, reference: outcome.failure.correlationId };
  }
}

export interface FeedbackDeps {
  readonly api: Pick<ApiClient, 'call'>;
  /** Whether the device believes it is online (`navigator.onLine`). */
  readonly online: () => boolean;
  /** The command book's runner (one intent per step and payload, kept across failed attempts). */
  readonly run: (
    step: string,
    payload: string,
    send: (intent: Intent) => Promise<ApiResult<unknown>>,
  ) => Promise<CommandOutcome<unknown>>;
}

/**
 * One send of the chosen answers with the version the read stated: nothing is sent while the device
 * is offline; otherwise once through the command book, settled from the server's answer only.
 */
export async function sendFeedback(
  deps: FeedbackDeps,
  request: { readonly reviewId: string; readonly version: number },
  choices: FeedbackChoices,
): Promise<FeedbackResult> {
  if (!deps.online()) return { kind: 'offline' };
  const outcome = await deps.run(
    feedbackStep(request.reviewId),
    feedbackPayload(request.version, choices),
    (intent) =>
      deps.api.call('submitReview', {
        params: { reviewId: request.reviewId },
        body: { expected_version: request.version, answers: feedbackAnswers(choices) },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
  );
  return settleFeedback(outcome);
}

/** Whether the chosen answers are kept for another attempt after this result. */
export const keepsFeedback = (result: FeedbackResult): boolean =>
  result.kind === 'step_up' || result.kind === 'offline' || result.kind === 'failed';

/** Everything but the five questions and their answers: presentation, a draft. */
export const FEEDBACK_WORDS = Object.freeze({
  heading: 'Feedback to Fixora',
  explain:
    'Optional. Answer any of these questions. Only Fixora sees your answers; they are not published or shown to the technician.',
  send: 'Send feedback',
  // takes back one answer picked by mistake (the question is then not answered)
  clear: 'Clear this answer',
  sending: 'Sending',
  sent: 'Fixora has your feedback. Thank you.',
  reading: 'This changed in the meantime. Reading it again.',
  conflict:
    'Nothing new was recorded. This page now shows what Fixora has on record. Check it, then try again.',
  // the same, while the request could not be read again: the page then shows nothing newer
  conflictNotRead:
    'Nothing new was recorded, and the newest details could not be read just now. Wait a moment, then send your feedback again.',
  refused: 'You do not have access to do this. Nothing was recorded.',
  empty: 'Choose an answer to at least one question first. Nothing was sent.',
  invalid: 'Fixora did not accept these answers. Check them and try again.',
  offline:
    'This needs a connection, and Fixora has not confirmed it. Connect, then send again; it is never recorded twice.',
  stepUp: 'Sign in again, then send your feedback once more.',
});
