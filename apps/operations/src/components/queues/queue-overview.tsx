'use client';

import type { StatusStreamEvent, StreamingApiClient } from '@fixora/api-client';
import Link from 'next/link';
import { useCallback } from 'react';

import { ageOf, queueLabel } from '../../lib/queues/filters';
import type { QueueRefusal } from '../../lib/queues/refusals';
import { INCIDENT_QUEUE_KEY } from '../../lib/queues/urgent';
import { useHomeQueues } from '../../lib/queues/use-home-queues';
import { type OpsQueue, useQueueDeps, useReviewCount } from '../../lib/queues/use-queue-data';
import { useLiveRefresh, useStreamOpener } from '../../lib/use-live-refresh';
import type { Loaded } from '../../lib/use-read';
import { Cell, Empty, Loading, Records, RowHead, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { IncidentNotice, LastRead } from './incident-notice';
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

/** The queues with an open case before the empty ones; otherwise the server's own order, not a rank. */
export const waitingFirst = (queues: readonly OpsQueue[]): readonly OpsQueue[] => [
  ...queues.filter((queue) => queue.open_case_count > 0),
  ...queues.filter((queue) => queue.open_case_count === 0),
];

export function QueueTable({
  queues,
  now,
}: {
  readonly queues: readonly OpsQueue[];
  readonly now: Date;
}) {
  return (
    <Records
      label="Queues"
      caption="Cases that are not closed, in each queue"
      columns={['Queue', 'Open cases', 'Oldest opened', 'Age of the oldest']}
      testId="queue-table"
    >
      {waitingFirst(queues).map((queue) => (
        <tr role="row" key={queue.id} data-queue={queue.queue_key}>
          <RowHead>
            <Link href={queueHref(queue.id)}>{queueLabel(queue.queue_key)}</Link>
          </RowHead>
          <Cell label="Open cases">
            <span data-testid="open-count">{queue.open_case_count}</span>
          </Cell>
          <Cell label="Oldest opened">
            {queue.oldest_opened_at === null ? 'None' : <When iso={queue.oldest_opened_at} />}
          </Cell>
          <Cell label="Age of the oldest">
            {queue.oldest_opened_at === null ? 'None' : ageOf(queue.oldest_opened_at, now)}
          </Cell>
        </tr>
      ))}
    </Records>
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

/**
 * The live sections: each read runs only for a holder of its key. The home reads its queues again
 * by itself (G-OPS-004-10 D-7). The stream of the queue incidents open in only makes that sooner where
 * it exists, so a lost stream is not announced: the page still reads, and says when it last did.
 */
export function QueueOverview({
  queues: showQueues,
  reviews: showReviews,
}: {
  readonly queues: boolean;
  readonly reviews: boolean;
}) {
  const queues = useHomeQueues(showQueues);
  const reviews = useReviewCount(showReviews);
  const reading = (showQueues && queues.busy) || (showReviews && reviews.busy);
  const deps = useQueueDeps();
  const listened =
    queues.state.phase === 'ready'
      ? queues.state.data.find((queue) => queue.queue_key === INCIDENT_QUEUE_KEY)?.id
      : undefined;
  const openStream = useCallback(
    (api: StreamingApiClient, onEvent: (event: StatusStreamEvent) => void) =>
      api.openStatusStream('streamOpsQueueEvents', {
        params: { queueId: listened ?? '' },
        onEvent,
      }),
    [listened],
  );
  const live = useLiveRefresh({
    open: useStreamOpener(deps?.api, openStream, listened !== undefined),
    refresh: queues.refresh,
    busy: queues.busy,
    route: '/ops',
  });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Operations</h1>
          <p className="lead">What is waiting for a person now.</p>
        </div>
        {showQueues || showReviews ? (
          <button
            className="secondary"
            type="button"
            // never `disabled`: the home reads by itself, and that would drop the focus (G-OPS-004-10 D-7)
            aria-disabled={reading}
            onClick={() => {
              if (reading) return;
              if (showQueues) {
                queues.refresh();
                live.reconnect();
              }
              if (showReviews) reviews.refresh();
            }}
          >
            Refresh
          </button>
        ) : null}
      </div>
      {showQueues ? (
        <>
          <IncidentNotice state={queues.state} readAt={queues.readAt} />
          <LastRead state={queues.state} readAt={queues.readAt} offline={queues.offline} />
        </>
      ) : null}
      {queues.offline ? (
        <OfflineNotice>The counts are read again when you are back online.</OfflineNotice>
      ) : null}
      {showReviews ? <ReviewTile state={reviews.state} /> : null}
      {showQueues ? <QueueSections state={queues.state} now={new Date()} /> : null}
    </>
  );
}
