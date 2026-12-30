'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import {
  ACTION_WORDS,
  type ActionResult,
  PROBLEM_WORDS,
  SIGNOFF_INTERIM_LABEL,
  SIGNOFF_WORDS,
  STATEMENT_MAX,
  type StatementProblem,
  statementLength,
} from '../../lib/service-work/completion-actions';
import { ROUTES } from '../../lib/routes';
import { type ReadSince, useReadSince, withNewest } from '../../lib/property-dashboard/read-since';
import { Placeholder } from '../placeholder';

/**
 * The completion page's two controls (FIX-HO-014 H-6, H-8). Each is offered only when the server's
 * outcome read says so (`can_sign_off`, `can_report_problem`); the sign-off also only where the
 * interim statement may be shown (OD-W7-13: test environments only). Each opens an in-place confirm
 * state and nothing is sent before Confirm; Go back sends nothing. Ids carry focus (Client Experience
 * Standard section 22): the confirm heading when it opens, the opener after Go back, the error
 * summary after a refused Review, the notice after an answer.
 */

export const IDS = Object.freeze({
  signoffOpener: 'completion-signoff-open',
  signoffConfirm: 'completion-signoff-confirm-heading',
  problemOpener: 'completion-problem-open',
  problemField: 'completion-problem-text',
  problemSummary: 'completion-problem-summary',
  problemReview: 'completion-problem-review',
  problemConfirm: 'completion-problem-confirm-heading',
  signoffSend: 'completion-signoff-send',
  problemSend: 'completion-problem-send',
  notice: 'completion-action-notice',
});

/** Always beside words, so it flows with them (FIX-HO-020). */
function Support() {
  return (
    <Link className="in-text" href={ROUTES.support} data-testid="completion-support">
      {SIGNOFF_WORDS.support}
    </Link>
  );
}

export interface SignoffSectionProps {
  /** The server's `can_sign_off` and the OD-W7-13 environment gate, both true. */
  readonly offered: boolean;
  /** Fixora holds this person's sign-off. */
  readonly signed: boolean;
  readonly confirming: boolean;
  /** What the last attempt answered, beside the button that sent it: the page's top is out of sight. */
  readonly answer?: ReactNode;
  readonly busy: boolean;
  readonly onChoose: () => void;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}

export function SignoffSection({
  offered,
  signed,
  confirming,
  answer,
  busy,
  onChoose,
  onConfirm,
  onBack,
}: SignoffSectionProps) {
  if (!offered && signed) {
    return (
      <section data-testid="completion-signoff" aria-labelledby="completion-signoff-heading">
        <h2 id="completion-signoff-heading">{SIGNOFF_WORDS.heading}</h2>
        <p data-testid="completion-signoff-signed">{SIGNOFF_WORDS.signed}</p>
      </section>
    );
  }
  if (!offered) {
    return (
      <section data-testid="completion-signoff" aria-labelledby="completion-signoff-heading">
        <h2 id="completion-signoff-heading">{SIGNOFF_WORDS.heading}</h2>
        <p data-testid="completion-signoff-not-offered">
          {SIGNOFF_WORDS.notOffered} <Support />
        </p>
      </section>
    );
  }
  return (
    <section
      data-testid="completion-signoff"
      data-offered="true"
      aria-labelledby={confirming ? IDS.signoffConfirm : 'completion-signoff-heading'}
    >
      {confirming ? (
        <h2 id={IDS.signoffConfirm} tabIndex={-1}>
          {SIGNOFF_WORDS.confirmHeading}
        </h2>
      ) : (
        <h2 id="completion-signoff-heading">{SIGNOFF_WORDS.heading}</h2>
      )}
      <p role="note" data-status="not-for-release" data-testid="completion-signoff-interim">
        {SIGNOFF_INTERIM_LABEL}
      </p>
      <blockquote data-testid="completion-signoff-statement">
        <p>{SIGNOFF_WORDS.statement}</p>
      </blockquote>
      {confirming ? (
        <div data-testid="completion-signoff-confirm">
          <p>{SIGNOFF_WORDS.confirmText}</p>
          {answer}
          <p className="actions">
            <button
              type="button"
              id={IDS.signoffSend}
              data-testid="completion-signoff-send"
              disabled={busy}
              onClick={onConfirm}
            >
              {busy ? ACTION_WORDS.sending : SIGNOFF_WORDS.confirm}
            </button>{' '}
            <button
              className="secondary"
              type="button"
              data-testid="completion-signoff-back"
              disabled={busy}
              onClick={onBack}
            >
              {ACTION_WORDS.back}
            </button>
          </p>
        </div>
      ) : (
        <>
          <p>{SIGNOFF_WORDS.explain}</p>
          <p>
            <button
              type="button"
              id={IDS.signoffOpener}
              data-testid="completion-signoff-choose"
              disabled={busy}
              onClick={onChoose}
            >
              {SIGNOFF_WORDS.choose}
            </button>
          </p>
        </>
      )}
    </section>
  );
}

/** Where the problem control is: closed, the form being typed, or the confirm state for the text. */
export type ProblemStage = 'closed' | 'form' | 'confirm';

export interface ProblemSectionProps {
  /** The server's `can_report_problem`. */
  readonly offered: boolean;
  readonly stage: ProblemStage;
  readonly draft: string;
  /** The format problem found at the last Review, shown until the text changes. */
  readonly problem: StatementProblem | undefined;
  /** What the last attempt answered, beside the button that sent it: the page's top is out of sight. */
  readonly answer?: ReactNode;
  readonly busy: boolean;
  readonly onOpen: () => void;
  readonly onChange: (text: string) => void;
  readonly onReview: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}

function ProblemForm({
  draft,
  problem,
  busy,
  onChange,
  onReview,
  onCancel,
}: Pick<ProblemSectionProps, 'draft' | 'problem' | 'busy' | 'onChange' | 'onReview' | 'onCancel'>) {
  const count = statementLength(draft);
  const errorId = `${IDS.problemField}-error`;
  const describedBy = [`${IDS.problemField}-hint`, `${IDS.problemField}-count`]
    .concat(problem === undefined ? [] : [errorId])
    .join(' ');
  return (
    <form
      data-testid="completion-problem-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onReview();
      }}
    >
      {problem === undefined ? null : (
        <div
          id={IDS.problemSummary}
          data-testid="completion-problem-summary"
          role="alert"
          tabIndex={-1}
          aria-labelledby={`${IDS.problemSummary}-heading`}
        >
          <h3 id={`${IDS.problemSummary}-heading`}>{PROBLEM_WORDS.summaryHeading}</h3>
          <ul className="entries">
            <li>
              <a href={`#${IDS.problemField}`}>{PROBLEM_WORDS.errors[problem]}</a>
            </li>
          </ul>
        </div>
      )}
      <p>
        <label htmlFor={IDS.problemField}>{PROBLEM_WORDS.label}</label>
      </p>
      <p id={`${IDS.problemField}-hint`}>{PROBLEM_WORDS.hint}</p>
      {problem === undefined ? null : (
        <p id={errorId} data-testid="completion-problem-error">
          {PROBLEM_WORDS.errors[problem]}
        </p>
      )}
      <textarea
        id={IDS.problemField}
        data-testid="completion-problem-input"
        rows={5}
        value={draft}
        disabled={busy}
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <p
        id={`${IDS.problemField}-count`}
        data-testid="completion-problem-count"
        data-over={count > STATEMENT_MAX ? 'true' : 'false'}
      >
        {PROBLEM_WORDS.counter(count)}
      </p>
      <p className="actions">
        <button
          type="submit"
          id={IDS.problemReview}
          data-testid="completion-problem-review"
          disabled={busy}
        >
          {PROBLEM_WORDS.review}
        </button>{' '}
        <button
          className="secondary"
          type="button"
          data-testid="completion-problem-cancel"
          disabled={busy}
          onClick={onCancel}
        >
          {PROBLEM_WORDS.cancel}
        </button>
      </p>
    </form>
  );
}

export function ProblemSection(props: ProblemSectionProps) {
  const { offered, stage, draft, answer, busy, onOpen, onConfirm, onBack } = props;
  if (!offered) {
    return (
      <section data-testid="completion-problem" aria-labelledby="completion-problem-heading">
        <h2 id="completion-problem-heading">{PROBLEM_WORDS.heading}</h2>
        <p data-testid="completion-problem-not-offered">
          {PROBLEM_WORDS.notOffered} <Support />
        </p>
      </section>
    );
  }
  return (
    <section
      data-testid="completion-problem"
      data-offered="true"
      aria-labelledby={stage === 'confirm' ? IDS.problemConfirm : 'completion-problem-heading'}
    >
      {stage === 'confirm' ? (
        <h2 id={IDS.problemConfirm} tabIndex={-1}>
          {PROBLEM_WORDS.confirmHeading}
        </h2>
      ) : (
        <h2 id="completion-problem-heading">{PROBLEM_WORDS.heading}</h2>
      )}
      {stage === 'closed' ? (
        <>
          <p>
            {PROBLEM_WORDS.explain}{' '}
            <Placeholder status="not-for-release" testId="completion-problem-placeholder" />
          </p>
          <p>
            <button
              type="button"
              id={IDS.problemOpener}
              data-testid="completion-problem-open"
              disabled={busy}
              onClick={onOpen}
            >
              {PROBLEM_WORDS.open}
            </button>
          </p>
        </>
      ) : null}
      {stage === 'form' ? <ProblemForm {...props} /> : null}
      {stage === 'confirm' ? (
        <div data-testid="completion-problem-confirm">
          <p>
            {PROBLEM_WORDS.confirmText}{' '}
            <Placeholder status="not-for-release" testId="completion-problem-placeholder" />
          </p>
          <blockquote data-testid="completion-problem-confirm-text">
            <p className="scope-words">{draft}</p>
          </blockquote>
          {answer}
          <p className="actions">
            <button
              type="button"
              id={IDS.problemSend}
              data-testid="completion-problem-send"
              disabled={busy}
              onClick={onConfirm}
            >
              {busy ? ACTION_WORDS.sending : PROBLEM_WORDS.confirm}
            </button>{' '}
            <button
              className="secondary"
              type="button"
              data-testid="completion-problem-back"
              disabled={busy}
              onClick={onBack}
            >
              {ACTION_WORDS.back}
            </button>
          </p>
        </div>
      ) : null}
    </section>
  );
}

/** What the page says after an answer, or when a confirm state closed by itself. */
export type ActionNotice =
  | { readonly kind: 'result'; readonly result: ActionResult }
  | { readonly kind: 'confirm_closed' }
  | undefined;

export function noticeWords(notice: ActionNotice, since: ReadSince = 'landed'): string | undefined {
  if (notice === undefined) return undefined;
  if (notice.kind === 'confirm_closed') return ACTION_WORDS.confirmClosed;
  const { result } = notice;
  switch (result.kind) {
    case 'recorded':
      return ACTION_WORDS.recorded[result.action];
    case 'conflict':
      return withNewest(ACTION_WORDS.conflict, since, ACTION_WORDS.conflictNext);
    case 'not_approved':
      return ACTION_WORDS.notApproved;
    case 'refused':
      return ACTION_WORDS.refused;
    case 'invalid':
      return ACTION_WORDS.invalid;
    case 'offline':
      return ACTION_WORDS.offline;
    case 'step_up':
    case 'failed':
      return undefined;
  }
}

/** The polite region of the controls' answers; focusable so focus can move to it after an answer. */
export function ActionNoticeView({
  notice,
  reads = { failed: false, running: false },
}: {
  readonly notice: ActionNotice;
  readonly reads?: { readonly failed: boolean; readonly running: boolean };
}) {
  const since = useReadSince(notice, reads);
  const words = noticeWords(notice, since);
  const kind =
    notice === undefined ? undefined : notice.kind === 'result' ? notice.result.kind : notice.kind;
  return (
    <div aria-live="polite" data-testid="completion-action-region">
      {words === undefined ? null : (
        <p id={IDS.notice} tabIndex={-1} data-testid="completion-action-notice" data-kind={kind}>
          {words}
        </p>
      )}
    </div>
  );
}

/** ADR-0014 decision 2: the sign-in is too old for either action (the FIX-HO-012 precedent). */
export function ActionStepUp() {
  return (
    <section
      data-testid="completion-step-up"
      role="alert"
      aria-labelledby="completion-step-up-heading"
    >
      <h2 id="completion-step-up-heading">{ACTION_WORDS.stepUpHeading}</h2>
      <p>{ACTION_WORDS.stepUp}</p>
    </section>
  );
}
