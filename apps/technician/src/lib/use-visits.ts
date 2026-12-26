'use client';

import {
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from './app-context';
import { POLL_INTERVAL_MS } from './offers';
import { type Poller, createPoller } from './poller';
import { isExpiredAnswer } from './use-load';
import { type VisitsAnswer, loadVisits } from './visits';

export type VisitsPhase =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | { readonly phase: 'ready'; readonly answer: VisitsAnswer };

export interface VisitsRead {
  readonly view: VisitsPhase;
  readonly refresh: () => void;
  readonly refreshing: boolean;
  readonly updatedAt: number;
  /** When the latest poll failed; the last good answer then stays on the screen. */
  readonly failedAt: number | null;
}

interface Polled {
  readonly answer: ApiResult<VisitsAnswer>;
  readonly correlationId: string;
}

/** The visits, polled while the page is visible (the TECH-002 pattern), for the schedule and the calendar. */
export function useVisits(route: '/schedule' | '/calendar'): VisitsRead {
  const { api, session, reporter } = useServices();
  const [view, setView] = useState<VisitsPhase>({ phase: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => Date.now());
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const pollerRef = useRef<Poller | undefined>(undefined);

  const refresh = useCallback(() => {
    void pollerRef.current?.refresh();
  }, []);

  useEffect(() => {
    const load = async (): Promise<Polled> => {
      const { correlationId } = createCorrelation();
      const answer = await session.withRenewal(
        () => loadVisits(api, correlationId),
        isExpiredAnswer,
      );
      return { answer, correlationId };
    };
    const apply = ({ answer, correlationId }: Polled): void => {
      const at = Date.now();
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        setFailedAt(at);
        setView((current) =>
          current.phase === 'ready'
            ? current
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      setFailedAt(null);
      setUpdatedAt(at);
      setView({ phase: 'ready', answer: answer.data });
    };
    const poller = createPoller({
      intervalMs: POLL_INTERVAL_MS,
      isVisible: () => document.visibilityState === 'visible',
      load,
      apply,
      onBusy: setRefreshing,
    });
    pollerRef.current = poller;
    poller.start();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poller.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api, session, reporter, route]);

  return { view, refresh, refreshing, updatedAt, failedAt };
}
