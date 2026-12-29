'use client';

import type { HumanReviewQueueEntry, SafetyAnswersResponse } from '@fixora/api-client';
import { useEffect, useState } from 'react';

import type { Refusal } from '../../lib/review/refusals';
import { type ReviewDeps, readSafetyAnswers } from '../../lib/review/review-api';
import { Loading, When } from '../blocks';
import { useServices } from '../../lib/app-context';
import { safetyAnswerLabel } from './labels';
import { ReviewNotice } from './review-notice';

/**
 * What the household answered to the safety questions (G-HO-004-1): the first thing on the page of a
 * review. The line above the list comes with the review itself, so a yes is said also while the
 * answers cannot be read. The server states which answers need a person; nothing here judges one.
 */

type Entry = Pick<HumanReviewQueueEntry, 'diagnostic_case_id' | 'safety_answer_attention'>;
type Answer = SafetyAnswersResponse['answers'][number];

/** The mark of a case in a list. In words; the tint only helps. */
export function SafetyAnswerMark({
  item,
}: {
  readonly item: Pick<Entry, 'safety_answer_attention'>;
}) {
  const label = safetyAnswerLabel(item);
  return label === undefined ? null : (
    <span
      className="chip"
      data-tone={item.safety_answer_attention === 'YES' ? 'stop' : 'wait'}
      data-testid="safety-answer-mark"
    >
      {item.safety_answer_attention === 'YES' ? 'Safety: yes' : 'Safety: unclear'}
    </span>
  );
}

const ANSWER_TEXT: Readonly<Record<Answer['answer'], string>> = {
  yes: 'Yes',
  no: 'No',
  unanswered: 'No answer',
  unreadable: 'An answer that is not yes or no',
};

export function SafetyAnswerList({ read }: { readonly read: SafetyAnswersResponse }) {
  return (
    <ul className="answer-list" data-testid="safety-answers">
      {read.answers.map((item) => (
        <li
          key={item.question_key}
          data-question={item.question_key}
          data-attention={item.attention ?? undefined}
        >
          <p>{item.prompt ?? `A question that is no longer asked (${item.question_key})`}</p>
          <p>
            <strong>{ANSWER_TEXT[item.answer]}</strong>
            {item.attention === null ? null : (
              <>
                {' '}
                <span className="chip" data-tone={item.attention === 'YES' ? 'stop' : 'wait'}>
                  Needs a person
                </span>
              </>
            )}
          </p>
          {item.earlier_answers.length === 0 ? null : (
            <p data-testid="changed-answer">
              Changed after the case was first sent. Before:{' '}
              <strong>{item.earlier_answers.map((was) => ANSWER_TEXT[was]).join(', ')}</strong>.
              {item.attention === null ? null : ' The change takes nothing back.'}
            </p>
          )}
          <p className="row-note">
            {item.kind === 'statement' ? 'Something to read and confirm, not a danger. ' : null}
            {item.answered_at === null ? null : (
              <>
                Answered <When iso={item.answered_at} />,{' '}
                {item.answered_under === null
                  ? 'question set not recorded'
                  : `question set ${item.answered_under.question_set_id}, version ${String(item.answered_under.question_set_version)}`}
                .
                {item.prompt !== null &&
                (item.answered_under?.question_set_id !== read.question_set_id ||
                  item.answered_under.question_set_version !== read.question_set_version)
                  ? ' The words shown are the ones asked today and may differ.'
                  : null}
              </>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

type State =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly read: SafetyAnswersResponse }
  | { readonly phase: 'refused'; readonly refusal: Refusal };

export function SafetyAnswersPanel({
  entry,
  deps,
  onBlock,
}: {
  readonly entry: Entry;
  readonly deps: ReviewDeps;
  readonly onBlock: (refusal: Refusal) => void;
}) {
  const { reporter } = useServices();
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const caseId = entry.diagnostic_case_id;

  // once when the page opens, and when the reviewer asks again: the answers of a submitted case do
  // not change, and every read is audited
  useEffect(() => {
    let current = true;
    void readSafetyAnswers(deps, caseId).then((result) => {
      if (!current) return;
      if (result.ok) {
        setState({ phase: 'ready', read: result.data });
        return;
      }
      reporter.report({
        kind: 'error',
        name: 'review_load_failed',
        route: '/ops/ai-review',
        state: result.refusal.id,
        correlationId: result.refusal.reference,
      });
      // the page says it once for all its parts
      if (result.refusal.id === 'not_under_review') {
        onBlock(result.refusal);
        return;
      }
      if (result.refusal.effect === 'second_factor') onBlock(result.refusal);
      setState({ phase: 'refused', refusal: result.refusal });
    });
    return () => {
      current = false;
    };
  }, [deps, caseId, attempt, onBlock, reporter]);

  const label = safetyAnswerLabel(entry);
  return (
    <section
      className={entry.safety_answer_attention === 'YES' ? 'card answers-urgent' : 'card'}
      aria-labelledby="safety-answers-title"
      data-section="safety-answers"
    >
      <h2 id="safety-answers-title">Safety questions</h2>
      {label === undefined ? null : (
        <p data-testid="safety-answers-line">
          <strong>{label}.</strong> Read the answers before anything else on this page.
        </p>
      )}
      {state.phase === 'loading' ? <Loading>Reading the answers.</Loading> : null}
      {state.phase === 'refused' ? (
        <>
          <ReviewNotice refusal={state.refusal} reads="unsaid" />
          <p>
            The answers to the safety questions are not shown. Do not take that as a sign that all
            is well.
          </p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setState({ phase: 'loading' });
              setAttempt((value) => value + 1);
            }}
          >
            Read the answers again
          </button>
        </>
      ) : null}
      {state.phase === 'ready' ? <SafetyAnswerList read={state.read} /> : null}
    </section>
  );
}
