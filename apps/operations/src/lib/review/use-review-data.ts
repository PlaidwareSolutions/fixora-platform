'use client';

import type { HeldCasesResponse, HumanReviewQueueEntry } from '@fixora/api-client';
import { usePageRead } from '@fixora/staff-shell';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { useRefreshTriggers } from '../use-read';
import type { Refusal } from './refusals';
import { type ReviewDeps, readHeld, readQueue } from './review-api';

/**
 * The two lists of the review screens (FIX-OPSW-005 D14): the open reviews and the held cases, read
 * together. Read when the screen opens, when the tab becomes visible again, when the browser comes
 * back online and on a refresh; there is no timer. A failed read keeps the lists already shown and
 * says so; nothing is cached anywhere else.
 */

export interface ReviewLists {
  readonly reviews: readonly HumanReviewQueueEntry[];
  readonly held: HeldCasesResponse['cases'];
}

export type ReviewListsState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly lists: ReviewLists; readonly stale?: Refusal }
  | { readonly phase: 'failed'; readonly refusal: Refusal };

export function useReviewDeps(): ReviewDeps | undefined {
  const { api, session, drafts } = useServices();
  return useMemo(
    () => (api === undefined ? undefined : { api, session, drafts }),
    [api, session, drafts],
  );
}

export function useReviewLists(options: { readonly withHeld?: boolean } = {}): {
  readonly state: ReviewListsState;
  readonly refresh: () => void;
  readonly busy: boolean;
  /** The browser has no connection: actions wait until it is back and the lists are read again. */
  readonly offline: boolean;
} {
  const deps = useReviewDeps();
  const { reporter } = useServices();
  // the workbench needs the queue only: a failed held read must not block it
  const withHeld = options.withHeld !== false;
  const [state, setState] = useState<ReviewListsState>({ phase: 'loading' });
  const [tick, setTick] = useState(0);
  const [answered, setAnswered] = useState(-1);
  const latest = useRef(0);

  const refresh = useCallback(() => {
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (deps === undefined) return;
    const run = ++latest.current;
    void Promise.all([
      readQueue(deps),
      withHeld
        ? readHeld(deps)
        : Promise.resolve({ ok: true as const, data: { cases: [] }, replayed: false }),
    ]).then(([queue, held]) => {
      if (run !== latest.current) return;
      setAnswered(tick);
      if (queue.ok && held.ok) {
        setState({
          phase: 'ready',
          lists: { reviews: queue.data.reviews, held: held.data.cases },
        });
        return;
      }
      const refusal = !queue.ok ? queue.refusal : !held.ok ? held.refusal : undefined;
      if (refusal === undefined) return;
      reporter.report({
        kind: 'error',
        name: 'review_load_failed',
        route: '/ops/ai-review',
        state: refusal.id,
        correlationId: refusal.reference,
      });
      setState((previous) =>
        previous.phase === 'ready'
          ? { phase: 'ready', lists: previous.lists, stale: refusal }
          : { phase: 'failed', refusal },
      );
    });
  }, [deps, tick, reporter, withHeld]);

  const offline = useRefreshTriggers(refresh);

  const busy = deps !== undefined && answered !== tick;
  usePageRead(
    busy,
    state.phase === 'failed' || (state.phase === 'ready' && state.stale !== undefined),
  );
  return { state, refresh, busy, offline };
}
