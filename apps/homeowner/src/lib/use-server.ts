'use client';

import {
  type ApiFailure,
  type ApiResult,
  type ClientState,
  type CommandOutcome,
  type Intent,
  classifyFailure,
  createCorrelation,
  runCommand,
} from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from './app-context';

/**
 * Server reads and submissions of the screens (FIX-HO-001 D9, D12). Remote data is held only as a
 * derived copy in component memory; a session-expired answer marks the session expired and leaves
 * the screen (and its input) in place; every failure keeps its correlation id for the support
 * reference.
 */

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
    void loader.current(correlationId).then((answer) => {
      if (!live) return;
      if (answer.ok) {
        setStored({ token, result: { phase: 'success', data: answer.data } });
        return;
      }
      const state = classifyFailure(answer.failure);
      if (state === 'session_expired') {
        expiredLoad.current = true;
        session.markExpired();
      }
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

/**
 * One submission: its intent (one `Idempotency-Key`) is kept across retries of the same submission
 * and dropped only after a success, so a retry after a timeout or an offline failure reuses the key.
 */
export function useCommand<T>(): {
  readonly pending: boolean;
  readonly outcome: CommandOutcome<T> | undefined;
  readonly submit: (send: (intent: Intent) => Promise<ApiResult<T>>) => Promise<CommandOutcome<T>>;
} {
  const { session } = useServices();
  const intent = useRef<Intent | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<CommandOutcome<T> | undefined>(undefined);
  const submit = useCallback(
    async (send: (intent: Intent) => Promise<ApiResult<T>>) => {
      setPending(true);
      const result = await runCommand(
        send,
        intent.current === undefined ? {} : { intent: intent.current },
      );
      intent.current = result.ok ? undefined : result.intent;
      if (!result.ok && result.state === 'session_expired') session.markExpired();
      setOutcome(result);
      setPending(false);
      return result;
    },
    [session],
  );
  return { pending, outcome, submit };
}
