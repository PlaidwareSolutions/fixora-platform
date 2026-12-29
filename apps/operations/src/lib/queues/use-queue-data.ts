'use client';

import type {
  HumanReviewQueueResponse,
  OpsQueueCasePageResponse,
  OpsQueueListResponse,
} from '@fixora/api-client';
import { useCallback } from 'react';

import { useReviewDeps } from '../review/use-review-data';
import {
  type ReadReport,
  type ReadResult,
  type ReadState,
  type RepeatedRead,
  useRead,
} from '../use-read';
import type { QueueFilters } from './filters';
import { rememberQueues } from './known-queues';
import { readQueue } from '../review/review-api';
import { type QueueDeps, type QueueResult, readQueueCases, readQueues } from './queues-api';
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

/**
 * A success without its list is a failed read, not an endless "reading": an older or a broken server
 * answered. The reference is empty where the answer brought none.
 */
function listed<A, T>(
  result: QueueResult<A>,
  listOf: (data: A) => readonly T[],
): ReadResult<readonly T[], QueueRefusal> {
  if (!result.ok) return result;
  // the type promises the list; the answer of a server may still lack it
  const list: unknown = (result.data as A | undefined) && listOf(result.data);
  return Array.isArray(list)
    ? { ok: true, replayed: false, data: list as readonly T[] }
    : { ok: false, refusal: { id: 'unavailable', effect: 'retry', reference: '' } };
}

export const useQueueDeps = (): QueueDeps | undefined => useReviewDeps();

/** Every queue, as the server listed it. `enabled` false sends nothing (the person lacks the key). */
export function useQueues(
  enabled: boolean,
  report: ReadReport = HOME_QUEUES_REPORT,
  options: { readonly onSuccess?: () => void; readonly joinWhenSeen?: boolean } = {},
): RepeatedRead<readonly OpsQueue[], QueueRefusal> {
  const deps = useQueueDeps();
  const read = useCallback(
    (d: QueueDeps) =>
      readQueues(d).then((result) => {
        const queues = listed(result, (data) => data.queues);
        if (queues.ok) rememberQueues(queues.data);
        return queues;
      }),
    [],
  );
  return useRead(deps, enabled ? read : undefined, report, options.onSuccess, options.joinWhenSeen);
}

/** What the staff home reads of the AI reviews. */
export interface ReviewOverview {
  readonly open: number;
  /** The cases with a yes to a safety question no reviewer has taken; `undefined`: not counted. */
  readonly answers: HumanReviewQueueResponse['safety_answers'] | undefined;
}

/**
 * The count of open AI reviews the server returned (D-3), by the AI review screens' own read. With
 * `follow` it is read once with each read of the queues, so the two are as old as each other.
 */
export function useReviewCount(
  enabled: boolean,
  options: { readonly onSuccess?: () => void; readonly follow?: number | undefined } = {},
): QueueRead<ReviewOverview> {
  const deps = useQueueDeps();
  const read = useCallback(
    (d: QueueDeps) =>
      readQueue(d).then((result) => {
        const reviews = listed(result, (data) => data.reviews);
        if (!reviews.ok) return reviews;
        // an API from before the count does not say it: unknown is not zero
        const answers = result.ok ? result.data.safety_answers : undefined;
        return { ...reviews, data: { open: reviews.data.length, answers } };
      }),
    [],
  );
  return useRead(
    deps,
    enabled ? read : undefined,
    HOME_REVIEWS_REPORT,
    options.onSuccess,
    true,
    options.follow,
  );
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
      }).then((result) => {
        if (result.ok)
          rememberQueues([(result.data as Partial<OpsQueueCasePageResponse> | undefined)?.queue]);
        return result;
      }),
    [queueId, state, assignee, order],
  );
  return useRead(deps, read, QUEUE_READ_REPORT);
}
