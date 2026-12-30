'use client';

import type { StatusStreamEvent, StreamingApiClient } from '@fixora/api-client';
import { PageTitle } from '@fixora/staff-shell';
import Link from 'next/link';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ageOf, queueLabel } from '../../lib/queues/filters';
import type { QueueRefusal } from '../../lib/queues/refusals';
import { refusalIn } from '../../lib/queues/reread';
import { INCIDENT_QUEUE_KEY } from '../../lib/queues/urgent';
import { useHomeQueues, useHomeReviews } from '../../lib/queues/use-home-queues';
import { type OpsQueue, useQueueDeps } from '../../lib/queues/use-queue-data';
import { takeFocus } from '../../lib/use-confirm-focus';
import { useLiveRefresh, useStreamOpener } from '../../lib/use-live-refresh';
import type { Loaded } from '../../lib/use-read';
import { whenText } from '../../lib/words';
import { Cell, Empty, Loading, Records, RowHead, When } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { IncidentNotice, LastRead } from './incident-notice';
import { QueueNotice, ReviewCountNotice } from './queue-notice';
import { SafetyAnswerNotice } from './safety-answer-notice';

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
      label="Queues (list)"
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
        {queues.some((queue) => queue.open_case_count > 0)
          ? ' To take one, open a queue below.'
          : null}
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
  if (state.phase === 'failed') return <QueueNotice refusal={state.refusal} reads="unsaid" />;
  return (
    <>
      {state.stale === undefined ? null : <QueueNotice refusal={state.stale} reads="unsaid" />}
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

/** Two reads made together answer within this; further apart, the count says when it was read. */
export const READ_TOGETHER_MS = 10_000;

/** When the count was read, unless the time of the queues beside it already says so. */
export function reviewCountAge(
  readAt: string | undefined,
  queuesReadAt: string | undefined,
  stale: boolean,
): string | undefined {
  if (readAt === undefined) return undefined;
  const apart =
    queuesReadAt === undefined
      ? Infinity
      : Math.abs(new Date(readAt).getTime() - new Date(queuesReadAt).getTime());
  return stale || apart > READ_TOGETHER_MS ? readAt : undefined;
}

/**
 * The AI review link with the count the server returned (D-3) and, where the page's own "Last read"
 * is another moment, when it was read. When it cannot be read the tile says that and offers to read
 * it again (G-OPSW-015-5): never a zero, and never nothing.
 */
export function ReviewTile({
  state,
  readAt,
  queuesReadAt,
  busy = false,
  onRetry = () => undefined,
}: {
  readonly state: Loaded<number, QueueRefusal>;
  readonly readAt?: string | undefined;
  readonly queuesReadAt?: string | undefined;
  readonly busy?: boolean;
  readonly onRetry?: () => void;
}) {
  const refusal = refusalIn(state);
  const count = useRef<HTMLSpanElement>(null);
  /** The focus was in the notice as it went: it is owed to the number. */
  const owed = useRef(false);
  // the button says that it reads only when the person pressed it, not at every timed read
  const [asked, setAsked] = useState(false);
  if (asked && !busy) setAsked(false);
  const leave = useCallback(() => {
    owed.current = true;
  }, []);
  // the button goes with its notice once the number is read: the focus moves to the number
  useLayoutEffect(() => {
    if (owed.current) takeFocus(count.current);
    owed.current = false;
  }, [state]);
  const age = reviewCountAge(readAt, queuesReadAt, refusal !== undefined);
  return (
    <>
      <p className="review-tile" data-testid="review-tile">
        <span className="icon-chip" data-icon="spark" aria-hidden="true" />
        <Link href="/ops/ai-review">AI review queue</Link>
        {state.phase === 'ready' ? (
          <>
            <span className="chip" data-testid="review-count" ref={count} tabIndex={-1}>
              {state.data >= REVIEW_COUNT_BOUND
                ? `${String(REVIEW_COUNT_BOUND)} or more open`
                : `${String(state.data)} open`}
              {refusal === undefined ? null : ' when last read'}
            </span>
            {age === undefined ? null : (
              <span className="row-note" data-testid="review-count-read">
                Read {whenText(age, true)}
              </span>
            )}
          </>
        ) : (
          <span className="row-note" data-testid="review-count-unknown">
            {state.phase === 'loading' ? 'Reading the number' : 'Number not known'}
          </span>
        )}
      </p>
      {refusal === undefined ? null : (
        <ReviewCountNotice
          refusal={refusal}
          earlier={state.phase === 'ready'}
          busy={busy}
          asked={asked}
          onFocusLost={leave}
          onRetry={() => {
            if (busy) return;
            setAsked(true);
            onRetry();
          }}
        />
      )}
    </>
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
  const reviews = useHomeReviews(showReviews, showQueues ? queues : undefined);
  const open = useMemo(
    (): Loaded<number, QueueRefusal> =>
      reviews.state.phase === 'ready'
        ? { ...reviews.state, data: reviews.state.data.open }
        : reviews.state,
    [reviews.state],
  );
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
          <PageTitle name="Home" />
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
                // the review count is read with the queues
                queues.refresh();
                live.reconnect();
              } else {
                reviews.refresh();
              }
            }}
          >
            Refresh
          </button>
        ) : null}
      </div>
      {showReviews ? <SafetyAnswerNotice state={reviews.state} readAt={reviews.readAt} /> : null}
      {showQueues ? (
        <>
          <IncidentNotice state={queues.state} readAt={queues.readAt} />
          <LastRead state={queues.state} readAt={queues.readAt} offline={queues.offline} />
        </>
      ) : null}
      {queues.offline ? (
        <OfflineNotice>The counts are read again when you are back online.</OfflineNotice>
      ) : null}
      {showReviews ? (
        <ReviewTile
          state={open}
          readAt={reviews.readAt}
          queuesReadAt={showQueues ? queues.readAt : undefined}
          busy={reviews.busy}
          onRetry={reviews.refresh}
        />
      ) : null}
      {showQueues ? <QueueSections state={queues.state} now={new Date()} /> : null}
    </>
  );
}
