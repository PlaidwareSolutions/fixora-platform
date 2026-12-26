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
  state,
}: {
  readonly queueKey: string;
  readonly state: Loaded<readonly OpsQueue[], QueueRefusal>;
}) {
  if (state.phase === 'loading') return <Loading>Reading what is waiting.</Loading>;
  if (state.phase === 'failed') return <QueueNotice refusal={state.refusal} />;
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
      {state.stale === undefined ? null : <QueueNotice refusal={state.stale} />}
      <section className="card waiting" aria-labelledby="waiting-title" data-section="waiting">
        <div>
          <h2 id="waiting-title">Waiting for a person</h2>
          <p data-testid="waiting-count">
            {open === 0
              ? `No case is open in the ${queueLabel(queueKey)} queue.`
              : `${String(open)} open ${open === 1 ? 'case' : 'cases'} in the ${queueLabel(queueKey)} queue.`}
            {queue.oldest_opened_at === null ? null : (
              <>
                {' '}
                The oldest was opened <When iso={queue.oldest_opened_at} />.
              </>
            )}{' '}
            A record with no case is not counted.
          </p>
        </div>
        <Link className="button secondary" href={queueHref(queue.id)}>
          Open the queue
        </Link>
      </section>
    </>
  );
}

export function WaitingInQueue({
  queueKey,
  route,
}: {
  readonly queueKey: string;
  readonly route: string;
}) {
  const { permissions = [] } = useShell();
  const allowed = holdsAny(permissions, OPS_QUEUE_PERMISSION);
  const report = useMemo(() => ({ name: 'queue_list_load_failed', route }), [route]);
  const { state } = useQueues(allowed, report);
  return allowed ? <QueueWaiting queueKey={queueKey} state={state} /> : null;
}
