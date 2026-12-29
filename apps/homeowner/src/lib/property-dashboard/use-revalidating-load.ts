'use client';

import {
  type ApiFailure,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { useServices } from '../app-context';
import type { ReadStarted } from './read-started';
import {
  type DataEvent,
  type DataState,
  initialKeyed,
  reduceKeyed,
  viewKeyed,
} from './revalidating-load';

/**
 * Server data of one screen (FIX-HO-003 D6): component state only, no shared cache, no storage.
 * Refetches on a new key, on return to the app (visible) and on `online`, and on retry; drops the
 * data on 403, 404, an ended session and sign-out. Reads run through `session.withRenewal`.
 * A load may answer `'pending'` (the bounded 404 wait for a just-created property, D7).
 */
export type LoadAnswer<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly failure: ApiFailure }
  | 'pending';

export function useRevalidatingLoad<T>(
  load: (correlationId: string, signal: AbortSignal) => Promise<LoadAnswer<T>>,
  key: string,
): {
  readonly state: DataState<T>;
  /** Reads again. `answered` settles once that read, or a newer one in its place, has ended. */
  readonly retry: () => ReadStarted;
  /** A read is in flight. */
  readonly reading: boolean;
  /** Counts successful loads: a child that holds its own fetched data is keyed by it. */
  readonly revision: number;
  /** A failure a child saw (a history read answering 404): drops the data like any failed load. */
  readonly fail: (state: ClientState, failure: ApiFailure) => void;
} {
  const { session, reporter } = useServices();
  // the data is held WITH the key it belongs to: a render under another key shows loading at once,
  // never one frame of the previous key's data
  const [keyed, dispatchKeyed] = useReducer(reduceKeyed<T>, initialKeyed<T>(key));
  const view = viewKeyed(keyed, key);
  const state = view.state;
  const dispatch = useCallback(
    (event: DataEvent<T>) => {
      dispatchKeyed({ key, event });
    },
    [key],
  );
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const waiting = useRef<{ readonly attempt: number; readonly settle: () => void }[]>([]);
  const turn = `${key}#${String(attempt)}`;
  const [answered, setAnswered] = useState<string | undefined>(undefined);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const expiredLoad = useRef(false);
  const run = useCallback(() => {
    latest.current += 1;
    setAttempt(latest.current);
  }, []);
  /** Settles the waits for this read or an earlier one; an older read says nothing about a newer. */
  const settled = useCallback((upTo: number) => {
    const done = waiting.current.filter((wait) => wait.attempt <= upTo);
    waiting.current = waiting.current.filter((wait) => wait.attempt > upTo);
    for (const wait of done) wait.settle();
  }, []);
  const retry = useCallback((): ReadStarted => {
    run();
    return {
      answered: new Promise((settle) => {
        waiting.current.push({ attempt: latest.current, settle });
      }),
    };
  }, [run]);
  // nobody waits for a page that is gone
  useEffect(
    () => () => {
      settled(Infinity);
    },
    [settled],
  );

  useEffect(
    () =>
      session.subscribe((next) => {
        if (next.status === 'signed_out') dispatch({ type: 'signed_out' });
        if (next.status === 'signed_in' && expiredLoad.current) {
          expiredLoad.current = false;
          run();
        }
      }),
    [session, run, dispatch],
  );
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') run();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', run);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', run);
    };
  }, [run]);

  useEffect(() => {
    const controller = new AbortController();
    const { correlationId } = createCorrelation();
    void session
      .withRenewal(
        () => loader.current(correlationId, controller.signal),
        (answer) =>
          answer !== 'pending' &&
          !answer.ok &&
          classifyFailure(answer.failure) === 'session_expired',
      )
      .then((answer) => {
        if (controller.signal.aborted) return;
        setAnswered(turn);
        settled(attempt);
        if (answer === 'pending') {
          dispatch({ type: 'pending' });
          return;
        }
        if (answer.ok) {
          dispatch({ type: 'loaded', data: answer.data });
          return;
        }
        const failureState = classifyFailure(answer.failure);
        if (failureState === 'session_expired') expiredLoad.current = true;
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: window.location.pathname,
          state: failureState,
          correlationId,
        });
        dispatch({ type: 'failed', state: failureState, failure: answer.failure });
      });
    return () => {
      controller.abort();
    };
  }, [turn, attempt, session, reporter, dispatch, settled]);

  const fail = useCallback(
    (failureState: ClientState, failure: ApiFailure) => {
      dispatch({ type: 'failed', state: failureState, failure });
    },
    [dispatch],
  );
  return { state, retry, reading: answered !== turn, revision: view.loads, fail };
}
