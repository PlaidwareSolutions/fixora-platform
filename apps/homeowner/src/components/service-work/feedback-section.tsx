'use client';

import { useEffect, useId, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import {
  FEEDBACK_QUESTIONS,
  FEEDBACK_WORDS,
  type FeedbackChoices,
  type FeedbackQuestionKey,
  type FeedbackRead,
  type FeedbackResult,
  clearChoice,
  feedbackAnswers,
  keepsFeedback,
  loadFeedback,
  sendFeedback,
} from '../../lib/service-work/feedback';
import { useServiceFunnel } from '../../lib/telemetry/service-funnel';
import { StateView } from '../state-view';
import { type ReadSince, useReadSince, withNewest } from '../../lib/property-dashboard/read-since';
import { Placeholder } from '../placeholder';

/**
 * The private feedback section of the completion page (FIX-HO-014 Part 4, plan P4-9). It reads the
 * person's own request beside the page's reads, and again after each page re-read; with no request
 * (none made, or not theirs) or a read that fails it shows nothing. A request waiting for answers
 * shows the founder's five questions as radio groups, none preselected, every one optional, and one
 * Send button: the answers are on screen when sent and affect nobody, so there is no confirm step.
 * The outcome is shown from the server's answer only; nothing is sent offline; nothing is stored.
 */

export const FEEDBACK_IDS = Object.freeze({
  heading: 'completion-feedback-heading',
  send: 'completion-feedback-send',
  notice: 'completion-feedback-notice',
});

export function feedbackNotice(
  result: FeedbackResult | undefined,
  since: ReadSince = 'landed',
): string | undefined {
  switch (result?.kind) {
    case undefined:
    case 'failed':
      return undefined;
    case 'sent':
      return FEEDBACK_WORDS.sent;
    case 'conflict':
      return withNewest(FEEDBACK_WORDS.conflict, since, FEEDBACK_WORDS.conflictNext);
    case 'refused':
      return FEEDBACK_WORDS.refused;
    case 'invalid':
      return FEEDBACK_WORDS.invalid;
    case 'empty':
      return FEEDBACK_WORDS.empty;
    case 'offline':
      return FEEDBACK_WORDS.offline;
    case 'step_up':
      return FEEDBACK_WORDS.stepUp;
  }
}

export interface FeedbackViewProps {
  readonly read: FeedbackRead;
  readonly choices: FeedbackChoices;
  readonly busy: boolean;
  readonly result: FeedbackResult | undefined;
  /** Refused as out of date: the request is being read again, so nothing can be sent yet. */
  readonly rereading?: boolean;
  /** The read that followed `result`. */
  readonly since?: ReadSince;
  /** Reads the request again, where the read that followed `result` failed. */
  readonly onReadAgain: () => void;
  readonly onChoose: (key: FeedbackQuestionKey, code: string) => void;
  readonly onSend: () => void;
  /** Takes back the answer to one question (it is then not answered). */
  readonly onClear: (key: FeedbackQuestionKey) => void;
}

/** The section as the read and the person's choices make it (no state of its own). */
export function FeedbackView({
  read,
  choices,
  busy,
  result,
  rereading = false,
  since = 'landed',
  onReadAgain,
  onChoose,
  onSend,
  onClear,
}: FeedbackViewProps) {
  const base = useId();
  if (read.kind === 'none') return null;
  const words = feedbackNotice(result, since);
  return (
    <section data-testid="completion-feedback" aria-labelledby={FEEDBACK_IDS.heading}>
      <h2 id={FEEDBACK_IDS.heading}>{FEEDBACK_WORDS.heading}</h2>
      <div aria-live="polite" data-testid="completion-feedback-region">
        {rereading ? <p className="notice">{FEEDBACK_WORDS.reading}</p> : null}
        {words === undefined ? null : (
          <p
            id={FEEDBACK_IDS.notice}
            tabIndex={-1}
            data-testid="completion-feedback-notice"
            data-kind={result?.kind}
          >
            {words}
          </p>
        )}
      </div>
      {result?.kind === 'conflict' && since === 'failed' ? (
        <p>
          <button
            className="secondary"
            type="button"
            onClick={onReadAgain}
            data-testid="completion-feedback-read-again"
            aria-describedby={FEEDBACK_IDS.notice}
          >
            {FEEDBACK_WORDS.readAgain}
          </button>
        </p>
      ) : null}
      {read.kind === 'sent' ? (
        result?.kind === 'sent' ? null : (
          <p data-testid="completion-feedback-sent">{FEEDBACK_WORDS.sent}</p>
        )
      ) : (
        <form
          data-testid="completion-feedback-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) onSend();
          }}
        >
          <p>
            {FEEDBACK_WORDS.explain}{' '}
            <Placeholder status="not-for-release" testId="completion-feedback-placeholder" />
          </p>
          {FEEDBACK_QUESTIONS.map((q) => (
            <fieldset key={q.key} data-testid={`completion-feedback-${q.key}`}>
              <legend>{q.question}</legend>
              {q.answers.map(([code, label]) => (
                <p key={code}>
                  <label>
                    <input
                      type="radio"
                      name={`${base}-${q.key}`}
                      value={code}
                      checked={choices[q.key] === code}
                      disabled={busy}
                      onChange={() => {
                        onChoose(q.key, code);
                      }}
                      data-testid={`completion-feedback-${q.key}-${code}`}
                    />{' '}
                    {label}
                  </label>
                </p>
              ))}
              {choices[q.key] === undefined ? null : (
                <p>
                  <button
                    className="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      onClear(q.key);
                    }}
                    data-testid={`completion-feedback-${q.key}-clear`}
                  >
                    {FEEDBACK_WORDS.clear}
                  </button>
                </p>
              )}
            </fieldset>
          ))}
          <p>
            <button
              type="submit"
              id={FEEDBACK_IDS.send}
              data-testid="completion-feedback-send"
              disabled={busy}
            >
              {busy ? FEEDBACK_WORDS.sending : FEEDBACK_WORDS.send}
            </button>
          </p>
        </form>
      )}
    </section>
  );
}

export interface FeedbackSectionProps {
  readonly workOrderId: string;
  /** The page's successful loads: each new one re-reads the request. */
  readonly pageRevision: number;
  /** The server holds a feedback request for this person: their sign-off is recorded. */
  readonly onAsked: (workOrderId: string) => void;
}

export function FeedbackSection({ workOrderId, pageRevision, onAsked }: FeedbackSectionProps) {
  const { api } = useServices();
  const { state, retry, reread, reading } = useRevalidatingLoad(
    (correlationId, signal) => loadFeedback(api, workOrderId, correlationId, signal),
    `feedback:${workOrderId}`,
  );
  const commands = useCommandBook(reread);
  const funnel = useServiceFunnel();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<FeedbackChoices>({});
  const [result, setResult] = useState<FeedbackResult | undefined>(undefined);
  const since = useReadSince(result, {
    failed: state.phase === 'success' && state.stale,
    running: reading,
  });
  const [focus, setFocus] = useState<{ readonly id: string; readonly n: number } | undefined>(
    undefined,
  );
  useEffect(() => {
    if (focus !== undefined) document.getElementById(focus.id)?.focus();
  }, [focus]);
  // a page re-read re-reads the request too (not on the first render: the load runs on its own)
  const seen = useRef(pageRevision);
  useEffect(() => {
    if (seen.current === pageRevision) return;
    seen.current = pageRevision;
    retry();
  }, [pageRevision, retry]);

  const asked = state.phase === 'success' && state.data.kind !== 'none';
  useEffect(() => {
    if (asked) onAsked(workOrderId);
  }, [asked, onAsked, workOrderId]);

  if (state.phase !== 'success') {
    // loading, pending or a failed read: no section (feedback is optional and never blocks the page)
    return null;
  }
  const read = state.data;

  async function send(): Promise<void> {
    // a second tap in the same tick, or while a send is in flight, sends nothing
    if (sending.current || read.kind !== 'requested') return;
    // every question is optional, but a send without one answer would tell Fixora nothing
    if (Object.keys(feedbackAnswers(choices)).length === 0) {
      setResult({ kind: 'empty' });
      setFocus((last) => ({ id: FEEDBACK_IDS.notice, n: (last?.n ?? 0) + 1 }));
      return;
    }
    sending.current = true;
    setBusy(true);
    setResult(undefined);
    const answer = await sendFeedback(
      { api, online: () => navigator.onLine, run: commands.run },
      { reviewId: read.reviewId, version: read.version },
      choices,
    );
    sending.current = false;
    setBusy(false);
    // FIX-HO-020: `review_submitted` only after the server recorded it; no answer is reported
    if (answer.kind === 'sent') funnel('review_submitted', answer.correlationId);
    setResult(answer);
    if (!keepsFeedback(answer)) {
      // the command book already re-read on a conflict; every other answer re-reads here
      if (answer.kind !== 'conflict') retry();
    }
    setFocus((last) => ({
      id:
        keepsFeedback(answer) && answer.kind === 'failed' ? FEEDBACK_IDS.send : FEEDBACK_IDS.notice,
      n: (last?.n ?? 0) + 1,
    }));
  }

  return (
    <>
      <FeedbackView
        read={read}
        choices={choices}
        busy={busy || commands.pending !== undefined}
        result={result}
        rereading={commands.rereading !== undefined}
        since={since}
        onReadAgain={() => {
          // the button goes once the read answers; the notice stays
          setFocus((last) => ({ id: FEEDBACK_IDS.notice, n: (last?.n ?? 0) + 1 }));
          retry();
        }}
        onChoose={(key, code) => {
          setResult(undefined);
          setChoices((last) => ({ ...last, [key]: code }));
        }}
        onSend={() => {
          void send();
        }}
        onClear={(key) => {
          setResult(undefined);
          setChoices((last) => clearChoice(last, key));
        }}
      />
      {result?.kind === 'failed' ? (
        <StateView
          state={result.state}
          change
          {...(result.reference === undefined ? {} : { reference: result.reference })}
        />
      ) : null}
    </>
  );
}
