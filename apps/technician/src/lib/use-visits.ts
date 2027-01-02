'use client';

import {
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useServices } from './app-context';
import { type ScheduleAnswer, loadAppointments } from './appointments';
import { loadMyJobs } from './jobs';
import { POLL_INTERVAL_MS } from './offers';
import { type Poller, createPoller } from './poller';
import { accountRefusalOf, createRounds, isReadRefusal } from './refusal';
import { isExpiredAnswer } from './use-load';
import { deviceZone } from './zoned-time';
import { type HeldJobs, NO_JOBS_YET, type VisitsAnswer, nextJobs, visitsOf } from './visits';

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
  readonly round: number;
  readonly answer: ApiResult<ScheduleAnswer>;
  readonly correlationId: string;
}

type Listed =
  | Exclude<VisitsPhase, { phase: 'ready' }>
  | { readonly phase: 'ready'; readonly answer: ScheduleAnswer };

/**
 * The visits, polled while the page is visible (the TECH-002 pattern), for the schedule and the
 * calendar. The appointments are shown as soon as they answer; the job list is read beside them and
 * added when it arrives. Its last good answer is kept, and said to be, when a later read of it fails;
 * it is dropped when the server refuses the list. A refusal of the account, heard by either read,
 * takes both away.
 */
export function useVisits(route: '/schedule' | '/calendar'): VisitsRead {
  const { api, session, reporter } = useServices();
  const [listed, setView] = useState<Listed>({ phase: 'loading' });
  const [jobs, setJobs] = useState<HeldJobs>(NO_JOBS_YET);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => Date.now());
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const pollerRef = useRef<Poller | undefined>(undefined);

  const refresh = useCallback(() => {
    void pollerRef.current?.refresh();
  }, []);

  useEffect(() => {
    let live = true;
    let reading = false;
    const rounds = createRounds();
    /** The account is refused: neither list, nor an answer still on its way, is shown any more. */
    const refuseAccount = (state: ClientState, reference: string): void => {
      rounds.refuse();
      setJobs(NO_JOBS_YET);
      setView({ phase: 'error', state, reference });
    };
    const readJobs = async (correlationId: string, round: number): Promise<void> => {
      if (reading) return;
      reading = true;
      try {
        const own = await session.withRenewal(
          () => loadMyJobs(api, correlationId),
          isExpiredAnswer,
        );
        if (!live) return;
        const refusal = accountRefusalOf(own);
        if (refusal !== undefined) {
          const { state, reference } = refusal;
          reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
          refuseAccount(state, reference);
        } else if (!rounds.isRefused(round)) setJobs((held) => nextJobs(held, own));
      } finally {
        reading = false;
      }
    };
    const load = async (): Promise<Polled> => {
      const { correlationId } = createCorrelation();
      const round = rounds.begin();
      void readJobs(correlationId, round);
      const answer = await session.withRenewal(
        () => loadAppointments(api, correlationId),
        isExpiredAnswer,
      );
      return { answer, correlationId, round };
    };
    const apply = ({ answer, correlationId, round }: Polled): void => {
      const at = Date.now();
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        setFailedAt(at);
        const refusal = accountRefusalOf(answer);
        if (refusal !== undefined) {
          refuseAccount(refusal.state, refusal.reference);
          return;
        }
        // the refusal already on the page says why there is nothing: a failure does not replace it
        if (rounds.isRefused(round)) return;
        setView((current) =>
          current.phase === 'ready' && !isReadRefusal(state)
            ? current
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      if (rounds.isRefused(round)) return;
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
      live = false;
      poller.stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api, session, reporter, route]);

  // asked at every render, as the note beside the visits does: both name the same zone
  const here = deviceZone();
  const view = useMemo<VisitsPhase>(
    () =>
      listed.phase !== 'ready'
        ? listed
        : {
            phase: 'ready',
            answer:
              listed.answer.kind === 'refused'
                ? { kind: 'refused' }
                : visitsOf(listed.answer.appointments, jobs, here),
          },
    [listed, jobs, here],
  );
  return { view, refresh, refreshing, updatedAt, failedAt };
}
