'use client';

import Link from 'next/link';

import { ageOf, queueLabel } from '../../lib/queues/filters';
import type { QueueRefusal } from '../../lib/queues/refusals';
import { type OpsQueue, useQueues, useReviewCount } from '../../lib/queues/use-queue-data';
import type { Loaded } from '../../lib/use-read';
import { Empty, Loading, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { QueueNotice } from './queue-notice';

/**
 * The Operations home's queue sections (FIX-OPSW-002 D-2, D-3): the queue table and "My cases", each
 * exactly as the server's latest answer states it, and the AI review tile with the count the review
 * read returned. Nothing is summed, cached or coloured; the age is shown in whole hours or days with
 * no band or target (OD-W8-05 stays open). Each section reads only when the person's list holds its
 * key (presentation only, ADR-0012 R19; each route authorises its own call).
 */

/**
 * The review read lists at most 100 reviews per status (FIX-DIAG-002), so a count at or above this
 * may be short: the tile then says so rather than show a number the server did not state.
 */
export const REVIEW_COUNT_BOUND = 100;

export const queueHref = (id: string, mine = false): string =>
  `/ops/queues/${id}${mine ? '?assignee=me' : ''}`;

export function QueueTable({
  queues,
  now,
}: {
  readonly queues: readonly OpsQueue[];
  readonly now: Date;
}) {
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label="Queues">
      <table data-testid="queue-table">
        <caption>Cases that are not closed, per queue, as the server counted them</caption>
        <thead>
          <tr>
            <th scope="col">Queue</th>
            <th scope="col">Open cases</th>
            <th scope="col">Oldest opened</th>
            <th scope="col">Age of the oldest</th>
          </tr>
        </thead>
        <tbody>
          {queues.map((queue) => (
            <tr key={queue.id} data-queue={queue.queue_key}>
              <th scope="row">
                <Link href={queueHref(queue.id)}>{queueLabel(queue.queue_key)}</Link>
              </th>
              <td data-testid="open-count">{queue.open_case_count}</td>
              <td>
                {queue.oldest_opened_at === null ? 'None' : <When iso={queue.oldest_opened_at} />}
              </td>
              <td>
                {queue.oldest_opened_at === null ? 'None' : ageOf(queue.oldest_opened_at, now)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MyCases({ queues }: { readonly queues: readonly OpsQueue[] }) {
  const mine = queues.filter((queue) => queue.my_case_count > 0);
  if (mine.length === 0) {
    return (
      <Empty icon="inbox" testId="my-cases-empty">
        No open case is assigned to you.
      </Empty>
    );
  }
  return (
    <ul data-testid="my-cases">
      {mine.map((queue) => (
        <li key={queue.id} data-queue={queue.queue_key}>
          <Link href={queueHref(queue.id, true)}>
            {queueLabel(queue.queue_key)}: {queue.my_case_count}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function QueueSections({
  state,
  now,
}: {
  readonly state: Loaded<readonly OpsQueue[], QueueRefusal>;
  readonly now: Date;
}) {
  if (state.phase === 'loading') return <Loading>Reading the queues.</Loading>;
  if (state.phase === 'failed') return <QueueNotice refusal={state.refusal} />;
  return (
    <>
      {state.stale === undefined ? null : <QueueNotice refusal={state.stale} />}
      <section aria-labelledby="my-cases-title" data-section="my-cases">
        <h2 id="my-cases-title">My cases</h2>
        <MyCases queues={state.data} />
      </section>
      <section aria-labelledby="queues-title" data-section="queues">
        <h2 id="queues-title">Queues</h2>
        <QueueTable queues={state.data} now={now} />
      </section>
    </>
  );
}

/** The AI review link with the count the server returned (D-3). */
export function ReviewTile({ state }: { readonly state: Loaded<number, QueueRefusal> }) {
  const count =
    state.phase !== 'ready'
      ? undefined
      : state.data >= REVIEW_COUNT_BOUND
        ? `${String(REVIEW_COUNT_BOUND)} or more open`
        : `${String(state.data)} open`;
  return (
    <p className="review-tile" data-testid="review-tile">
      <span className="icon-chip" data-icon="spark" aria-hidden="true" />
      <Link href="/ops/ai-review">AI review queue</Link>
      {count === undefined ? null : (
        <span className="chip" data-testid="review-count">
          {count}
        </span>
      )}
    </p>
  );
}

/** The live sections: each read runs only for a holder of its key. */
export function QueueOverview({
  queues: showQueues,
  reviews: showReviews,
}: {
  readonly queues: boolean;
  readonly reviews: boolean;
}) {
  const queues = useQueues(showQueues);
  const reviews = useReviewCount(showReviews);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Operations</h1>
          <p className="lead">What is waiting for a person, as the server counts it now.</p>
        </div>
        {showQueues || showReviews ? (
          <button
            className="secondary"
            type="button"
            disabled={(showQueues && queues.busy) || (showReviews && reviews.busy)}
            onClick={() => {
              if (showQueues) queues.refresh();
              if (showReviews) reviews.refresh();
            }}
          >
            Refresh
          </button>
        ) : null}
      </div>
      {queues.offline ? (
        <OfflineNotice>The counts are read again when you are back online.</OfflineNotice>
      ) : null}
      {showReviews ? <ReviewTile state={reviews.state} /> : null}
      {showQueues ? <QueueSections state={queues.state} now={new Date()} /> : null}
    </>
  );
}
