'use client';

import Link from 'next/link';
import { useState } from 'react';

import type { QueueRefusal } from '../../lib/queues/refusals';
import { NOTHING_HEARD, URGENT_ANSWER, answersWaitingText, hearNew } from '../../lib/queues/urgent';
import type { ReviewOverview } from '../../lib/queues/use-queue-data';
import type { Loaded } from '../../lib/use-read';
import { whenText } from '../../lib/words';
import { When } from '../blocks';

/**
 * The top of the Operations home while a household answered yes to a safety question and no reviewer
 * has taken its case (G-HO-004-1), by the rules of the incident notice (G-OPS-004-10): the server's
 * latest count, said once to a screen reader, kept with its age after a failed read, and never "there
 * is none" when that is not known.
 */
export function SafetyAnswerNotice({
  state,
  readAt,
}: {
  readonly state: Loaded<ReviewOverview, QueueRefusal>;
  readonly readAt?: string | undefined;
}) {
  const [heard, setHeard] = useState(NOTHING_HEARD);
  const answers = state.phase === 'ready' ? state.data.answers : undefined;
  const count = answers?.waiting_count ?? 0;
  const notReady = answers?.not_ready_count ?? 0;
  const newest = answers?.newest_submitted_at ?? null;
  // an answer that does not count says nothing, so it neither speaks nor clears what was said
  const next =
    answers === undefined
      ? heard
      : hearNew(
          heard,
          count,
          newest,
          (n, at) =>
            `${URGENT_ANSWER}. ${answersWaitingText(n, notReady)} The newest was sent ${at}.`,
        );
  if (next !== heard) setHeard(next);
  const stale = state.phase === 'ready' && state.stale !== undefined;
  // a failed re-read with none known: one may have come since. A known one shows its age instead
  const unchecked =
    state.phase === 'failed' ||
    (state.phase === 'ready' && answers === undefined) ||
    (stale && count === 0);
  return (
    <>
      <p className="heard-only" role="alert" data-testid="safety-answer-spoken">
        {next.spoken}
      </p>
      {count === 0 ? null : (
        <section
          className="card urgent"
          aria-labelledby="safety-answer-title"
          data-section="safety-answer-notice"
        >
          <span className="icon-chip" data-icon="siren" aria-hidden="true" />
          <div>
            <h2 id="safety-answer-title">{URGENT_ANSWER}</h2>
            <p data-testid="safety-answers-waiting">
              {answersWaitingText(count, notReady)}
              {newest === null ? null : (
                <>
                  {' '}
                  The newest was sent <When iso={newest} />.
                </>
              )}
            </p>
            {stale && readAt !== undefined ? (
              <p data-testid="safety-answers-age">
                This was read {whenText(readAt, true)}. It could not be read again since.
              </p>
            ) : null}
          </div>
          <Link className="button" href="/ops/ai-review">
            Open the AI review queue
          </Link>
        </section>
      )}
      {unchecked ? (
        <p className="notice" data-testid="safety-answers-unchecked">
          Fixora could not check for safety questions answered yes. There may be a case that is not
          shown here. <Link href="/ops/ai-review">Look in the AI review queue</Link>
        </p>
      ) : null}
    </>
  );
}
