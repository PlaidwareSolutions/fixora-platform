'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';

import { QueuePage } from '../../../../components/queues/queue-page';
import { QueuesOnly } from '../../../../components/require-permission';

/**
 * `/ops/queues/{queueId}`: one Operations queue's cases (FIX-OPSW-002 D-4). A client component with
 * no data; the page is read through the API by the component. The page mounts its screen only for a
 * holder of `ops-queue.read` (D-8, `QueuesOnly`). The filters live in the query string.
 */
export default function OpsQueuePage() {
  const params = useParams<{ queueId: string }>();
  // a new queue is a new page: nothing answered or refused carries over
  return (
    <QueuesOnly>
      <Suspense fallback={<p role="status">Reading the queue.</p>}>
        <QueuePage key={params.queueId} queueId={params.queueId} />
      </Suspense>
    </QueuesOnly>
  );
}
