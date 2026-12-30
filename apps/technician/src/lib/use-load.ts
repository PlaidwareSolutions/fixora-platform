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
import { createReturnGate } from './sync-center';

/**
 * Server reads of the screens (FIX-TECH-001 D4; the read half of FIX-HO-001 `use-server`). Remote
 * data is held only as a derived copy in component memory; a session-expired answer marks the
 * session expired and leaves the screen in place; every failure keeps its correlation id as the
 * support reference.
 */

const always = (): boolean => true;

/** Whether an API answer says the credential or session was refused. */
export function isExpiredAnswer(answer: ApiResult<unknown>): boolean {
  return !answer.ok && classifyFailure(answer.failure) === 'session_expired';
}

export type LoadState<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'success'; readonly data: T }
  | { readonly phase: 'error'; readonly state: ClientState; readonly failure: ApiFailure };

interface Turn {
  readonly attempt: number;
  /** The key this turn reads again quietly, with its last answer still on the page. */
  readonly quietFor?: string;
}

interface Stored<T> {
  readonly token: string;
  readonly key: string;
  readonly result: LoadState<T>;
  /** The last quiet read had no answer, so `result` is the answer before it. */
  readonly behind: boolean;
}

/** A failure that says nothing about the data itself; every other one takes the data away. */
const SAYS_NOTHING: ReadonlySet<ClientState> = new Set<ClientState>([
  'offline',
  'timeout',
  'unavailable',
  'provider_unavailable',
]);

export interface LoadOptions {
  /** A quiet read that got no answer leaves what is shown (`behind` says so). Off: it shows the error. */
  readonly keepOnNoAnswer?: boolean;
  /** Asked when a quiet read starts; what it returns is asked again before the answer is shown. */
  readonly guard?: () => () => boolean;
}

export interface Load<T> {
  readonly result: LoadState<T>;
  /** Reads again and shows loading. */
  readonly retry: () => void;
  /** Reads again while the last answer stays on the page. */
  readonly refresh: () => void;
  readonly behind: boolean;
}

export function useLoad<T>(
  load: (correlationId: string) => Promise<ApiResult<T>>,
  key: string,
  options: LoadOptions = {},
): Load<T> {
  const { session, reporter } = useServices();
  const [turn, setTurn] = useState<Turn>({ attempt: 0 });
  const { attempt } = turn;
  const quiet = turn.quietFor === key;
  const token = `${key}#${String(attempt)}`;
  const [stored, setStored] = useState<Stored<T>>();
  const loader = useRef(load);
  const chosen = useRef(options);
  useEffect(() => {
    loader.current = load;
    chosen.current = options;
  });
  // a load refused because the session had expired runs again once the person signed in in place
  const expiredLoad = useRef(false);
  useEffect(
    () =>
      session.subscribe((next) => {
        if (next.status === 'signed_in' && expiredLoad.current) {
          expiredLoad.current = false;
          setTurn((last) => ({ attempt: last.attempt + 1 }));
        }
      }),
    [session],
  );
  useEffect(() => {
    let live = true;
    const { correlationId } = createCorrelation();
    const mayShow = quiet ? (chosen.current.guard?.() ?? always) : always;
    /** The answer before this read stays, under this read's token. */
    const keep = (behind: boolean | undefined) => {
      setStored((last) =>
        last === undefined ? last : { ...last, token, behind: behind ?? last.behind },
      );
    };
    // a refused credential is renewed once where the provider allows it before the person is asked
    void session
      .withRenewal(() => loader.current(correlationId), isExpiredAnswer)
      .then((answer) => {
        if (!live) return;
        if (!mayShow()) {
          keep(undefined);
          return;
        }
        if (answer.ok) {
          setStored({ token, key, result: { phase: 'success', data: answer.data }, behind: false });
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
        if (quiet && chosen.current.keepOnNoAnswer === true && SAYS_NOTHING.has(state)) {
          keep(true);
          return;
        }
        setStored({
          token,
          key,
          result: { phase: 'error', state, failure: answer.failure },
          behind: false,
        });
      });
    return () => {
      live = false;
    };
  }, [token, key, quiet, session, reporter]);
  const retry = useCallback(() => {
    setTurn((last) => ({ attempt: last.attempt + 1 }));
  }, []);
  const shown = useRef(false);
  const refresh = useCallback(() => {
    // nothing is shown yet, or an error is: the read that is under way, or "Try again", stands
    if (shown.current) setTurn((last) => ({ attempt: last.attempt + 1, quietFor: key }));
  }, [key]);
  // a new key or a retry shows loading until its own answer arrives
  const current =
    stored !== undefined &&
    stored.key === key &&
    (stored.token === token || (quiet && stored.result.phase === 'success'));
  const result: LoadState<T> = current ? stored.result : { phase: 'loading' };
  const ready = result.phase === 'success';
  useEffect(() => {
    shown.current = ready;
  }, [ready]);
  return { result, retry, refresh, behind: current && stored.behind };
}

/**
 * Calls `onReturn` when the person comes back to the page: once for each time away, from another tab,
 * another window or another app (the pattern of the Sync Center, FIX-TECH-017 second review MINOR-3).
 */
export function useReturn(onReturn: () => void): void {
  const [gate] = useState(createReturnGate);
  useEffect(() => {
    const leave = (): void => {
      gate.away();
    };
    const back = (): void => {
      if (document.visibilityState === 'hidden') gate.away();
      else if (gate.back()) onReturn();
    };
    window.addEventListener('blur', leave);
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [gate, onReturn]);
}
