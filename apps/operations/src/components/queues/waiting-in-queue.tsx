'use client';

import Link from 'next/link';
import { useMemo } from 'react';

import { OPS_QUEUE_PERMISSION, holdsAny } from '../../lib/access';
import { queueLabel } from '../../lib/queues/filters';
import type { QueueRefusal } from '../../lib/queues/refusals';
import { type OpsQueue, useQueues } from '../../lib/queues/use-queue-data';
import { useShell } from '../../lib/shell-context';
import type { Loaded } from '../../lib/use-read';
import { Loading, When } from '../blocks';
import { queueHref } from './queue-overview';
import { QueueNotice } from './queue-notice';

/**
 * What waits in one queue, at the top of the screen whose records it holds: the count and the oldest
 * time of the server's latest answer, and the way there. The queue read of the Operations home, for a
 * holder of its key only; without the key nothing is asked and nothing is said.
 * "No case is open" is said only of a queue the server answered with none; a read that failed, was
 * refused or left the queue out says so instead.
 */
export function QueueWaiting({
  queueKey,
  notCounted,
  state,
}: {
  /** What can be open and is not in this count. */
  readonly notCounted: string;
  readonly queueKey: string;
  readonly state: Loaded<readonly OpsQueue[], QueueRefusal>;
}) {
  if (state.phase === 'loading') return <Loading>Reading what is waiting.</Loading>;
  if (state.phase === 'failed') return <QueueNotice refusal={state.refusal} reads="unsaid" />;
  const queue = state.data.find((each) => each.queue_key === queueKey);
  if (queue === undefined) {
    return (
      <p className="notice" role="status">
        This page cannot say what is waiting: the {queueLabel(queueKey)} queue was not in the
        answer.
      </p>
    );
  }
  const open = queue.open_case_count;
  return (
    <>
      {state.stale === undefined ? null : <QueueNotice refusal={state.stale} reads="unsaid" />}
      <section className="card waiting" aria-labelledby="waiting-title" data-section="waiting">
        <div>
          <h2 id="waiting-title">Cases in the {queueLabel(queueKey)} queue</h2>
          <p data-testid="waiting-count">
            {state.stale === undefined ? null : 'When it was last read: '}
            {open === 0
              ? 'No case is open.'
              : `${String(open)} ${open === 1 ? 'case' : 'cases'} open.`}
            {queue.oldest_opened_at === null ? null : (
              <>
                {' '}
                The oldest was opened <When iso={queue.oldest_opened_at} />.
              </>
            )}{' '}
            {notCounted}
          </p>
        </div>
        <Link className="button secondary" href={queueHref(queue.id)}>
          Open the queue
        </Link>
      </section>
    </>
  );
}

/** The queue read for a holder of its key; the screen's own Refresh reads it again with the rest. */
export function useWaitingQueue(route: string) {
  const { permissions = [] } = useShell();
  const allowed = holdsAny(permissions, OPS_QUEUE_PERMISSION);
  const report = useMemo(() => ({ name: 'queue_list_load_failed', route }), [route]);
  const queues = useQueues(allowed, report);
  // a count that is never asked for is not being read: it must not hold the page's Refresh
  return { ...queues, busy: allowed && queues.busy, allowed };
}
