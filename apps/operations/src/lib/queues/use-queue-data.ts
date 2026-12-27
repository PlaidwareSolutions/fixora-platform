'use client';

import type { OpsQueueCasePageResponse, OpsQueueListResponse } from '@fixora/api-client';
import { useCallback } from 'react';

import { useReviewDeps } from '../review/use-review-data';
import { type ReadReport, type ReadState, useRead } from '../use-read';
import type { QueueFilters } from './filters';
import { readQueue } from '../review/review-api';
import { type QueueDeps, readQueueCases, readQueues } from './queues-api';
import type { QueueRefusal } from './refusals';

/**
 * The reads of the queue screens (FIX-OPSW-002 D-3, D-4, D-6), through the shared `useRead`: on open,
 * on visibility, when back online and on Refresh, with no timer (OD-W8-20) but the staff home's own
 * (`use-home-queues`). Every count shown is the
 * server's latest answer; nothing is summed, cached or kept across screens.
 */

export type OpsQueue = OpsQueueListResponse['queues'][number];
export type QueueRead<T> = ReadState<T, QueueRefusal>;

const QUEUE_READ_REPORT = Object.freeze({ name: 'queue_load_failed', route: '/ops/queues' });
const HOME_QUEUES_REPORT = Object.freeze({ name: 'queue_list_load_failed', route: '/ops' });
const HOME_REVIEWS_REPORT = Object.freeze({ name: 'review_count_load_failed', route: '/ops' });

export const useQueueDeps = (): QueueDeps | undefined => useReviewDeps();

/** Every queue, as the server listed it. `enabled` false sends nothing (the person lacks the key). */
export function useQueues(
  enabled: boolean,
  report: ReadReport = HOME_QUEUES_REPORT,
  options: { readonly onSuccess?: () => void; readonly joinWhenSeen?: boolean } = {},
): QueueRead<readonly OpsQueue[]> {
  const deps = useQueueDeps();
  const read = useCallback(
    (d: QueueDeps) =>
      readQueues(d).then((result) =>
        result.ok ? { ok: true as const, replayed: false, data: result.data.queues } : result,
      ),
    [],
  );
  return useRead(deps, enabled ? read : undefined, report, options.onSuccess, options.joinWhenSeen);
}

/** The count of open AI reviews the server returned (D-3), by the AI review screens' own read. */
export function useReviewCount(enabled: boolean): QueueRead<number> {
  const deps = useQueueDeps();
  const read = useCallback(
    (d: QueueDeps) =>
      readQueue(d).then((result) =>
        result.ok
          ? { ok: true as const, replayed: false, data: result.data.reviews.length }
          : result,
      ),
    [],
  );
  return useRead(deps, enabled ? read : undefined, HOME_REVIEWS_REPORT);
}

/** One queue's page for the filters in the URL (D-4). */
export function useQueueCases(
  queueId: string,
  filters: QueueFilters,
): QueueRead<OpsQueueCasePageResponse> {
  const deps = useQueueDeps();
  const { state, assignee, order } = filters;
  const read = useCallback(
    (d: QueueDeps) =>
      readQueueCases(d, queueId, {
        ...(state === undefined ? {} : { state }),
        ...(assignee === undefined ? {} : { assignee }),
        ...(order === undefined ? {} : { order }),
      }),
    [queueId, state, assignee, order],
  );
  return useRead(deps, read, QUEUE_READ_REPORT);
}
