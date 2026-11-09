'use client';

import {
  type ApiFailure,
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from './app-context';

/**
 * Server reads of the screens (FIX-TECH-001 D4; the read half of FIX-HO-001 `use-server`). Remote
 * data is held only as a derived copy in component memory; a session-expired answer marks the
 * session expired and leaves the screen in place; every failure keeps its correlation id as the
 * support reference.
 */

/** Whether an API answer says the credential or session was refused. */
export function isExpiredAnswer(answer: ApiResult<unknown>): boolean {
  return !answer.ok && classifyFailure(answer.failure) === 'session_expired';
}

export type LoadState<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'success'; readonly data: T }
  | { readonly phase: 'error'; readonly state: ClientState; readonly failure: ApiFailure };

export function useLoad<T>(
  load: (correlationId: string) => Promise<ApiResult<T>>,
  key: string,
): { readonly result: LoadState<T>; readonly retry: () => void } {
  const { session, reporter } = useServices();
  const [attempt, setAttempt] = useState(0);
  const token = `${key}#${String(attempt)}`;
  const [stored, setStored] = useState<{ readonly token: string; readonly result: LoadState<T> }>();
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  // a load refused because the session had expired runs again once the person signed in in place
  const expiredLoad = useRef(false);
  useEffect(
    () =>
      session.subscribe((next) => {
        if (next.status === 'signed_in' && expiredLoad.current) {
          expiredLoad.current = false;
          setAttempt((value) => value + 1);
        }
      }),
    [session],
  );
  useEffect(() => {
    let live = true;
    const { correlationId } = createCorrelation();
    // a refused credential is renewed once where the provider allows it before the person is asked
    void session
      .withRenewal(() => loader.current(correlationId), isExpiredAnswer)
      .then((answer) => {
        if (!live) return;
        if (answer.ok) {
          setStored({ token, result: { phase: 'success', data: answer.data } });
          return;
        }
        const state = classifyFailure(answer.failure);
        if (state === 'session_expired') expiredLoad.current = true; // the controller has marked it
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: window.location.pathname,
          state,
          correlationId,
        });
        setStored({ token, result: { phase: 'error', state, failure: answer.failure } });
      });
    return () => {
      live = false;
    };
  }, [token, session, reporter]);
  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);
  // a new key or a retry shows loading until its own answer arrives
  const result: LoadState<T> = stored?.token === token ? stored.result : { phase: 'loading' };
  return { result, retry };
}
