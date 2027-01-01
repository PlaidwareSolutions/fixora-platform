'use client';

import {
  type ApiFailure,
  type ApiResult,
  type ClientState,
  type CommandOutcome,
  type Intent,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from './app-context';
import { type SentBefore, lastSent, submitCommand } from './commands';

/**
 * Server reads and submissions of the screens (FIX-CON-001 D-1). Remote data is held only as a
 * derived copy in component memory; a session-expired answer marks the session expired and leaves
 * the screen (and its input) in place; every failure keeps its correlation id for the support
 * reference.
 */

/** Whether an API answer says the credential or session was refused. */
function isExpiredAnswer(answer: ApiResult<unknown>): boolean {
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
    // a refused credential is renewed once where the provider allows it (review 2) before the person is asked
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

/**
 * A submission (FIX-CON-002; the homeowner app's `useCommand`): one intent per submission, reused on
 * a retry of the same one (`repeatOf`); a version conflict reloads what the screen shows and never
 * overwrites.
 */
export function useCommand<T>(
  /** Reloads what the screen shows; a version conflict calls it. */
  refetch?: () => void,
  /** What was sent before: the last one only, unless the screen keeps more (`unsettledSent`). */
  before?: SentBefore,
): {
  readonly pending: boolean;
  readonly outcome: CommandOutcome<T> | undefined;
  /** `what`: everything the request says, the body and the ids of its address. */
  readonly submit: (
    what: object,
    send: (intent: Intent) => Promise<ApiResult<T>>,
  ) => Promise<CommandOutcome<T>>;
} {
  const { session } = useServices();
  const [own] = useState(lastSent);
  const sentBefore = before ?? own;
  // G-CMD-RETRY-PERSON-1: the commands of this mounted screen go out for the person it was mounted
  // for (a person change remounts it under `Protected`); a multi-step action or a kept intent never
  // goes out for someone else, and after a sign-out this mount sends nothing more
  const [owner] = useState(() => session.bind());
  const reload = useRef(refetch);
  useEffect(() => {
    reload.current = refetch;
  });
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<CommandOutcome<T> | undefined>(undefined);
  const submit = useCallback(
    async (what: object, send: (intent: Intent) => Promise<ApiResult<T>>) => {
      const sent = JSON.stringify(what);
      setPending(true);
      const result = await submitCommand({
        session: owner,
        send,
        ...sentBefore.repeat(sent),
        refetch: () => {
          reload.current?.();
        },
      });
      sentBefore.ended(sent, result);
      setOutcome(result);
      setPending(false);
      return result;
    },
    [owner, sentBefore],
  );
  return { pending, outcome, submit };
}
