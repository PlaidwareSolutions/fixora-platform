'use client';

import { type ApiFailure, classifyFailure, createCorrelation } from '@fixora/api-client';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { INITIAL, type DataEvent, type DataState, reduceData } from './revalidating-load';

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
): { readonly state: DataState<T>; readonly retry: () => void } {
  const { session, reporter } = useServices();
  const [state, dispatch] = useReducer(
    (current: DataState<T>, event: DataEvent<T>) => reduceData(current, event),
    INITIAL as DataState<T>,
  );
  const [attempt, setAttempt] = useState(0);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const expiredLoad = useRef(false);
  const run = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  useEffect(
    () =>
      session.subscribe((next) => {
        if (next.status === 'signed_out') dispatch({ type: 'signed_out' });
        if (next.status === 'signed_in' && expiredLoad.current) {
          expiredLoad.current = false;
          run();
        }
      }),
    [session, run],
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

  // another screen key (another property) never shows the previous key's data
  useEffect(() => {
    dispatch({ type: 'signed_out' });
  }, [key]);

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
  }, [key, attempt, session, reporter]);

  return { state, retry: run };
}
