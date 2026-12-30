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
  readonly since?: Since<T>;
}

/** What the page showed before the answer it shows now; absent for the first answer. */
export interface Since<T> {
  /** The last answer that was not an error. */
  readonly data?: T;
  readonly failed: boolean;
}

function sinceOf<T>(last: Stored<T> | undefined, key: string): { readonly since?: Since<T> } {
  if (last?.key !== key || last.result.phase === 'loading') return {};
  if (last.result.phase === 'success') return { since: { data: last.result.data, failed: false } };
  return { since: { ...last.since, failed: true } };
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
  /** Reads again while the last answer stays on the page. Where an error is shown it is a `retry`. */
  readonly refresh: () => void;
  readonly behind: boolean;
  /** `result` is being read again. */
  readonly checking: boolean;
  readonly since?: Since<T>;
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
          setStored((last) => ({
            token,
            key,
            result: { phase: 'success', data: answer.data },
            behind: false,
            ...sinceOf(last, key),
          }));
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
        setStored((last) => ({
          token,
          key,
          result: { phase: 'error', state, failure: answer.failure },
          behind: false,
          ...sinceOf(last, key),
        }));
      });
    return () => {
      live = false;
    };
  }, [token, key, quiet, session, reporter]);
  const retry = useCallback(() => {
    setTurn((last) => ({ attempt: last.attempt + 1 }));
  }, []);
  const shown = useRef<'nothing' | 'answer' | 'error'>('nothing');
  const refresh = useCallback(() => {
    // nothing is shown yet: the read that is under way stands
    if (shown.current === 'nothing') return;
    const quietFor = shown.current === 'answer' ? { quietFor: key } : {};
    setTurn((last) => ({ attempt: last.attempt + 1, ...quietFor }));
  }, [key]);
  // a new key or a retry shows loading until its own answer arrives
  const current =
    stored?.key === key && (stored.token === token || (quiet && stored.result.phase === 'success'));
  const result: LoadState<T> = current ? stored.result : { phase: 'loading' };
  // an ended session is read again by the sign-in itself, never by a return to the page
  const showing =
    result.phase === 'success'
      ? 'answer'
      : result.phase === 'error' && result.state !== 'session_expired'
        ? 'error'
        : 'nothing';
  useEffect(() => {
    shown.current = showing;
  }, [showing]);
  return {
    result,
    retry,
    refresh,
    behind: current && stored.behind,
    checking: current && stored.token !== token,
    ...(current && stored.since !== undefined ? { since: stored.since } : {}),
  };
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
