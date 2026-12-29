import type { ApiClient, ApiResult, CommandOutcome, Intent } from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import { INTERIM_LABEL } from '../records/words';
import type { ClientSettings } from '../settings';
import { codePoints } from '../text-bound';

/**
 * The completion page's two commands (FIX-HO-014 hand-offs H-6 and H-8): the one module that calls
 * `recordCustomerSignoffAsHomeowner` and `recordCustomerConcern`. It sends what the person confirmed,
 * with the work order's version the outcome read stated (`expected_version`), and turns the server's
 * answer into what the page says. It decides nothing: whether either control is offered is the
 * server's statement (`can_sign_off`, `can_report_problem`), and every refusal is the server's.
 * Nothing is sent without a connection (Homeowner App Specification section 11: final sign-off is
 * never treated as committed offline), nothing is stored on the device, and no text of the
 * statement reaches a log, a report or an analytics event (no reporter is called here).
 */

/** The server's bound of a statement of a problem (plan P3-6): 1 to 4000 code points. */
export const STATEMENT_MAX = 4000;

/** Control characters the server refuses in a statement (all but tab, line feed, carriage return). */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export type StatementProblem = 'empty' | 'too_long' | 'control';

/**
 * The format check of a statement before anything is sent (Client Experience Standard section 21:
 * the client checks format and completeness, the server the rules). The same bound the server's
 * `isText` holds: something other than white space, no control character but tab, line feed and
 * carriage return, at most 4000 code points. Undefined when the text may be sent.
 */
export function statementProblem(text: string): StatementProblem | undefined {
  if (!/\S/u.test(text)) return 'empty';
  if (FORBIDDEN_CONTROL.test(text)) return 'control';
  if (codePoints(text) > STATEMENT_MAX) return 'too_long';
  return undefined;
}

/** The count the counter shows, as the server counts it (code points). */
export const statementLength = (text: string): number => codePoints(text);

/**
 * OD-W7-13 option A (founder round 16): the sign-off statement is interim wording, shown in test
 * environments only and labelled; a production build shows none of it, whatever a read says (the
 * client form of the server's `interimSignoffStatementVersion`, null in production). Counsel's
 * wording lifts this gate in the same change that replaces `SIGNOFF_WORDS.statement`.
 */
export function signoffWordingShown(appEnv: ClientSettings['appEnv']): boolean {
  return appEnv === 'development' || appEnv === 'staging';
}

export type CompletionAction =
  | { readonly kind: 'signoff'; readonly version: number }
  | { readonly kind: 'concern'; readonly version: number; readonly statement: string };

/**
 * One intent per action and work order (the step) and per version and text confirmed (the payload):
 * a retry of the same confirmed action reuses its `Idempotency-Key`; a changed text or a new
 * version is a new attempt with a new key (FIX-HO-002 D6, D12).
 */
export const actionStep = (workOrderId: string, action: CompletionAction): string =>
  `${action.kind}:${workOrderId}`;
export const actionPayload = (action: CompletionAction): string =>
  action.kind === 'signoff'
    ? String(action.version)
    : `${String(action.version)}:${action.statement}`;

/** The one send of a confirmed action, with the intent's key (the server replays the same key). */
export function sendAction(
  api: Pick<ApiClient, 'call'>,
  workOrderId: string,
  action: CompletionAction,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  const ids = { idempotencyKey: intent.idempotencyKey, correlationId: intent.correlationId };
  const params = { workOrderId };
  return action.kind === 'signoff'
    ? api.call('recordCustomerSignoffAsHomeowner', {
        params,
        body: { expected_version: action.version },
        ...ids,
      })
    : api.call('recordCustomerConcern', {
        params,
        body: { expected_version: action.version, statement: action.statement },
        ...ids,
      });
}

export type ActionResult =
  /**
   * The server's 200: this action was recorded. FIX-HO-020: with the correlation id of the command
   * the server answered (the `service_signed_off` event carries it; never the statement).
   */
  | {
      readonly kind: 'recorded';
      readonly action: CompletionAction['kind'];
      readonly correlationId?: string;
    }
  /** A 409 (a stale version, or the work order moved): nothing was recorded; the page re-reads. */
  | { readonly kind: 'conflict' }
  /** ADR-0014 decision 2: a recent sign-in is needed (or the session ended); sign in, then confirm again. */
  | { readonly kind: 'step_up' }
  /** 422 `SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED` (OD-W7-13): this composition serves no statement. */
  | { readonly kind: 'not_approved' }
  /** 403: refused, with no reason (the server states none). */
  | { readonly kind: 'refused' }
  /** 400: the server did not accept the body (a statement outside its bound). */
  | { readonly kind: 'invalid' }
  /** No connection: either nothing was sent, or the answer was lost; never shown as committed. */
  | { readonly kind: 'offline' }
  | { readonly kind: 'failed'; readonly state: ViewState; readonly reference?: string };

export function settleAction(
  outcome: CommandOutcome<unknown>,
  action: CompletionAction['kind'],
): ActionResult {
  if (outcome.ok) return { kind: 'recorded', action, correlationId: outcome.intent.correlationId };
  const code = outcome.failure.kind === 'api' ? outcome.failure.code : undefined;
  if (code === 'SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED') return { kind: 'not_approved' };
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

export interface ActionDeps {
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
 * One confirmed attempt: nothing is sent while the device is offline (the page says it needs a
 * connection); otherwise the action is sent once through the command book and settled from the
 * server's answer only.
 */
export async function attemptAction(
  deps: ActionDeps,
  workOrderId: string,
  action: CompletionAction,
): Promise<ActionResult> {
  if (!deps.online()) return { kind: 'offline' };
  const outcome = await deps.run(actionStep(workOrderId, action), actionPayload(action), (intent) =>
    sendAction(deps.api, workOrderId, action, intent),
  );
  return settleAction(outcome, action.kind);
}

/** Whether the confirmed action is kept for another attempt after this result (same key, same text). */
export const keepsAttempt = (result: ActionResult): boolean =>
  result.kind === 'step_up' || result.kind === 'offline' || result.kind === 'failed';

/** The interim label of the sign-off statement (OD-W7-13; founder round 16). */
export const SIGNOFF_INTERIM_LABEL = INTERIM_LABEL;

/**
 * The sign-off wording. The statement is OD-W7-07 option A's meaning ("the work was completed as
 * described", founder round 19) as INTERIM wording pending counsel (OD-W7-13): test environments
 * only, labelled. The rest is presentation, a draft as the statement is.
 */
export const SIGNOFF_WORDS = Object.freeze({
  heading: 'Sign-off',
  statement: 'The work was completed as described.',
  explain: 'Signing off records this statement about the completed work, and nothing else.',
  choose: 'Sign off',
  confirmHeading: 'You are about to sign off',
  confirmText:
    'Fixora records that you signed off with the statement above. This cannot be undone in this app.',
  confirm: 'Yes, sign off',
  notOffered: 'This app does not offer you a sign-off now.',
  // the server states no time of the sign-off, so none is shown
  signed: 'Your sign-off on this work is recorded.',
  support: 'Fixora support can help',
});

/** "Report a problem" (OD-W7-07 A: recorded, reaches a person). Draft wording. */
export const PROBLEM_WORDS = Object.freeze({
  heading: 'Report a problem',
  explain:
    'Tell Fixora what is wrong with the completed work. A person at Fixora reads what you send.',
  open: 'Report a problem',
  label: 'What is the problem?',
  hint: `Up to ${String(STATEMENT_MAX)} characters.`,
  counter: (count: number): string =>
    `${String(count)} of ${String(STATEMENT_MAX)} characters used`,
  review: 'Review',
  cancel: 'Cancel',
  summaryHeading: 'Check what you entered',
  errors: Object.freeze({
    empty: 'Enter what the problem is.',
    too_long: `Use ${String(STATEMENT_MAX)} characters or fewer.`,
    control: 'Remove the characters this app cannot send.',
  }),
  confirmHeading: 'You are about to send this to Fixora',
  confirmText: 'A person at Fixora reads it. It cannot be taken back in this app.',
  confirm: 'Yes, send it',
  notOffered: 'This app does not offer you a way to report a problem here now.',
  support: 'Fixora support can help',
});

/** What the page says after an answer (presentation). */
export const ACTION_WORDS = Object.freeze({
  back: 'Go back',
  sending: 'Sending',
  recorded: Object.freeze({
    signoff: 'Fixora recorded your sign-off.',
    concern: 'Fixora recorded what you sent. A person at Fixora reads it.',
  }),
  conflict:
    'Nothing was recorded. The work changed in the meantime, so this page now shows what Fixora has on record. Check it, then try again.',
  /** The same, while the work could not be read again: the page then shows nothing newer. */
  conflictNotRead:
    'Nothing was recorded. The work changed in the meantime, and the newest details could not be read just now. Wait a moment, then try again.',
  confirmClosed:
    'The work changed before you confirmed, so nothing was sent. Check the page, then try again.',
  notApproved: 'Sign-off is not available in this app yet. Nothing was recorded.',
  refused: 'You do not have access to do this. Nothing was recorded.',
  invalid: 'Fixora did not accept what you entered. Check it and try again.',
  offline:
    'This needs a connection, and Fixora has not confirmed it. Connect, then confirm again; it is never recorded twice.',
  stepUpHeading: 'Sign in again to continue',
  stepUp:
    'For your security, signing off or reporting a problem needs a sign-in from the last 15 minutes. Sign in again, then confirm once more.',
});
