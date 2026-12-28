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
import { isExpiredAnswer } from './use-load';
import {
  type HeldJobs,
  type LeftVisit,
  NO_JOBS_YET,
  type Visit,
  type VisitsAnswer,
  joinVisits,
  leftVisits,
  leftWithoutJobs,
  nextJobs,
  visitsOf,
} from './visits';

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
  /** The visits that left the schedule or were moved while the page was open, until dismissed. */
  readonly left: readonly LeftVisit[];
  readonly dismissLeft: () => void;
}

interface Polled {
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
 * it is dropped when the server refuses the list.
 */
export function useVisits(route: '/schedule' | '/calendar'): VisitsRead {
  const { api, session, reporter } = useServices();
  const [listed, setView] = useState<Listed>({ phase: 'loading' });
  const [jobs, setJobs] = useState<HeldJobs>(NO_JOBS_YET);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => Date.now());
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const [left, setLeft] = useState<readonly LeftVisit[]>([]);
  const pollerRef = useRef<Poller | undefined>(undefined);
  /** The visits as last shown, with their zones, to compare the next answer with. */
  const shown = useRef<readonly Visit[]>([]);

  const refresh = useCallback(() => {
    void pollerRef.current?.refresh();
  }, []);

  useEffect(() => {
    let live = true;
    let reading = false;
    const readJobs = async (correlationId: string): Promise<void> => {
      if (reading) return;
      reading = true;
      try {
        const own = await session.withRenewal(
          () => loadMyJobs(api, correlationId),
          isExpiredAnswer,
        );
        if (live) setJobs((held) => nextJobs(held, own));
      } finally {
        reading = false;
      }
    };
    const load = async (): Promise<Polled> => {
      const { correlationId } = createCorrelation();
      void readJobs(correlationId);
      const answer = await session.withRenewal(
        () => loadAppointments(api, correlationId),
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
      if (answer.data.kind === 'refused') {
        setLeft([]); // the visits named there are no longer this person's to see
      } else {
        // the job list of this round may still be on its way: the shown visits name the zones
        const zones = new Map(shown.current.map((v) => [v.appointment.requestId, v]));
        const fresh = joinVisits(answer.data.appointments, []).map((v) => ({
          ...v,
          zone: zones.get(v.appointment.requestId)?.zone ?? v.zone,
        }));
        const gone = leftVisits(shown.current, fresh, at);
        if (gone.length > 0) setLeft((was) => [...was, ...gone]);
      }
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

  const view = useMemo<VisitsPhase>(
    () =>
      listed.phase !== 'ready'
        ? listed
        : {
            phase: 'ready',
            answer:
              listed.answer.kind === 'refused'
                ? { kind: 'refused' }
                : visitsOf(listed.answer.appointments, jobs),
          },
    [listed, jobs],
  );
  useEffect(() => {
    shown.current =
      view.phase === 'ready' && view.answer.kind === 'visits' ? view.answer.visits : [];
  }, [view]);
  const dismissLeft = useCallback(() => {
    setLeft([]);
  }, []);
  const told = useMemo(
    () => (jobs.read === 'refused' ? leftWithoutJobs(left) : left),
    [jobs, left],
  );
  return { view, refresh, refreshing, updatedAt, failedAt, left: told, dismissLeft };
}
