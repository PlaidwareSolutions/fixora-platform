import type {
  IntakeQuestionSetResponse,
  SubmittedDiagnosticCaseResponse,
} from '@fixora/api-client';

/**
 * What the screen shows after a submit (FIX-HO-004 D4, AC-04). The client decides **nothing** about
 * danger: the only input is the outcome the server's safety check returned and the wording the
 * server stated for that outcome. No answer value is read here, and no wording is written here: the
 * text shown is the server's `outcome_notices` entry for the outcome, verbatim. A "stop" exists only
 * for the server's `deny`. An outcome this client does not know (a newer server) is neutral: sent,
 * with no safety claim and no way forward.
 */
export type OutcomeView =
  | { readonly kind: 'proceed'; readonly outcome: 'allow'; readonly notice: string }
  | { readonly kind: 'held'; readonly outcome: 'review'; readonly notice: string }
  | { readonly kind: 'stop'; readonly outcome: 'deny'; readonly notice: string }
  | { readonly kind: 'unknown' };

type Notices = IntakeQuestionSetResponse['outcome_notices'];

function noticeFor(notices: Notices, outcome: string): string | undefined {
  return notices.find((notice) => notice.outcome === outcome)?.text;
}

export function outcomeView(
  submitted: Pick<SubmittedDiagnosticCaseResponse, 'safety_check'>,
  notices: Notices,
): OutcomeView {
  const outcome: string = submitted.safety_check.outcome;
  const notice = noticeFor(notices, outcome);
  // a known outcome with no server wording is not made up: it falls to the neutral view
  if (notice === undefined) return { kind: 'unknown' };
  if (outcome === 'allow') return { kind: 'proceed', outcome, notice };
  if (outcome === 'review') return { kind: 'held', outcome, notice };
  if (outcome === 'deny') return { kind: 'stop', outcome, notice };
  return { kind: 'unknown' };
}

/** The value reported with the safety-shown event: only the three closed outcomes, else nothing. */
export function reportableOutcome(view: OutcomeView): string | undefined {
  return view.kind === 'unknown' ? undefined : view.outcome;
}

const STATUS_LABEL: Readonly<Record<string, string>> = Object.freeze({
  DRAFT: 'In progress',
  SUBMITTED: 'Sent',
});

/** Server states `DRAFT` and `SUBMITTED` as "in progress" and "sent"; the client holds none (State Transitions). */
export function caseStatusLabel(status: string): string {
  return Object.prototype.hasOwnProperty.call(STATUS_LABEL, status)
    ? (STATUS_LABEL[status] ?? 'Other status')
    : 'Other status';
}
