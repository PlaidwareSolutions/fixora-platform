'use client';

import { usePageRead } from '@fixora/staff-shell';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from './app-context';
import type { ReviewDeps } from './review/review-api';

/**
 * One repeatable read of a screen (FIX-OPSW-006 D-3, shared by FIX-OPSW-002). Read when the screen
 * opens, when the tab becomes visible again, when the browser comes back online and on a refresh;
 * there is no timer here (OD-W8-20; the staff home alone adds one, `use-home-queues`). A failed re-read keeps what is shown and says so (`stale`), and
 * actions are switched off until a read answers again. While the browser is offline actions are off
 * too, and coming back online reads again before they return (specification section 11, amendment
 * A-43). Nothing is cached anywhere else.
 */

/** The fields of a refusal the reader reads; each screen has its own closed ids. */
export interface ReadRefusal {
  readonly id: string;
  readonly reference: string;
}

export type ReadResult<T, R extends ReadRefusal> =
  | { readonly ok: true; readonly data: T; readonly replayed: boolean }
  | { readonly ok: false; readonly refusal: R };

export type Loaded<T, R extends ReadRefusal> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly data: T; readonly stale?: R }
  | { readonly phase: 'failed'; readonly refusal: R };

export interface ReadState<T, R extends ReadRefusal> {
  readonly state: Loaded<T, R>;
  readonly refresh: () => void;
  /** A read is in flight. */
  readonly busy: boolean;
  readonly offline: boolean;
}

/** What `useRead` returns: `turn` goes up with each repeat, so that another read can follow it. */
export interface RepeatedRead<T, R extends ReadRefusal> extends ReadState<T, R> {
  readonly turn: number;
}

/** The error report of a failed read: a closed name and the screen's route. */
export interface ReadReport {
  readonly name: string;
  readonly route: string;
}

export function useRefreshTriggers(refresh: () => void, onSeen = refresh): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine,
  );
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') onSeen();
    };
    const onOnline = (): void => {
      setOffline(false);
      refresh();
    };
    const onOffline = (): void => {
      setOffline(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refresh, onSeen]);
  return offline;
}

const hasStale = (state: { readonly phase: string; readonly stale?: unknown }): boolean =>
  state.phase === 'ready' && state.stale !== undefined;

const nothing = (): void => undefined;

/**
 * What a failed read leaves. An earlier answer stays, marked `stale`, unless `drops` says that this
 * refusal ends it: it is then no longer held at all, so that only a new success can show it again.
 * Pure, so it is unit tested.
 */
export function afterFailure<T, R extends ReadRefusal>(
  previous: Loaded<T, R>,
  refusal: R,
  drops?: (refusal: R) => boolean,
): Loaded<T, R> {
  return previous.phase === 'ready' && drops?.(refusal) !== true
    ? { phase: 'ready', data: previous.data, stale: refusal }
    : { phase: 'failed', refusal };
}

/**
 * Lets only the newest question be answered. A question asked later, or `supersede`, ends every
 * earlier one, so that its late answer is never used. Outside the hook, so it is unit tested.
 */
export function newestAnswer(): {
  readonly supersede: () => void;
  readonly take: <A>(answer: Promise<A>, use: (value: A) => void) => void;
} {
  let latest = 0;
  return {
    supersede: () => {
      latest += 1;
    },
    take: (answer, use) => {
      const run = ++latest;
      void answer.then((value) => {
        if (run === latest) use(value);
      });
    },
  };
}

/** One read that may be repeated; the latest answer wins, a failure after a success is `stale`. */
export function useRead<T, R extends ReadRefusal>(
  deps: ReviewDeps | undefined,
  read: ((deps: ReviewDeps) => Promise<ReadResult<T, R>>) | undefined,
  report: ReadReport,
  onSuccess?: (data: T) => void,
  /** The tab coming into view does not start a second read beside one in flight. */
  joinWhenSeen = false,
  /** The `turn` of another read this one is made together with; it then has no triggers of its own. */
  follow?: number,
  /** The refusals after which nothing of an earlier answer is kept; a function that never changes. */
  drops?: (refusal: R) => boolean,
  /** Told of a refusal that counts, beside `onSuccess`: never of one that a newer read took over from. */
  onRefusal?: () => void,
): RepeatedRead<T, R> {
  const { reporter } = useServices();
  const [state, setState] = useState<Loaded<T, R>>({ phase: 'loading' });
  const [tick, setTick] = useState(0);
  const [answered, setAnswered] = useState<{
    readonly asked: string;
    readonly read: typeof read;
  }>();
  const [newest] = useState(newestAnswer);
  // the caller's callbacks, kept current without restarting the read
  const succeeded = useRef(onSuccess);
  const refused = useRef(onRefusal);
  useEffect(() => {
    succeeded.current = onSuccess;
    refused.current = onRefusal;
  }, [onSuccess, onRefusal]);
  const refresh = useCallback(() => {
    // review N-C: a read already in flight is superseded at once, not when the next one starts, so
    // a read started before a command can never answer (or judge the command's answer) after it
    newest.supersede();
    setTick((value) => value + 1);
  }, [newest]);
  const reading = useRef(false);
  const seen = useCallback(() => {
    if (!joinWhenSeen || !reading.current) refresh();
  }, [joinWhenSeen, refresh]);
  const following = follow !== undefined;
  const offline = useRefreshTriggers(following ? nothing : refresh, following ? nothing : seen);
  const asked = `${String(follow ?? 0)}:${String(tick)}`;
  const { name, route } = report;

  useEffect(() => {
    if (deps === undefined || read === undefined) return;
    reading.current = true;
    newest.take(read(deps), (result) => {
      reading.current = false;
      setAnswered({ asked, read });
      if (result.ok) {
        setState({ phase: 'ready', data: result.data });
        succeeded.current?.(result.data);
        return;
      }
      const { refusal } = result;
      refused.current?.();
      reporter.report({
        kind: 'error',
        name,
        route,
        state: refusal.id,
        correlationId: refusal.reference,
      });
      setState((previous) => afterFailure(previous, refusal, drops));
    });
  }, [deps, read, asked, reporter, name, route, drops, newest]);

  const underWay =
    deps !== undefined &&
    read !== undefined &&
    !(answered?.asked === asked && answered.read === read);
  usePageRead(underWay, state.phase === 'failed' || hasStale(state));
  return {
    state,
    refresh,
    busy: deps !== undefined && (answered?.asked !== asked || underWay),
    offline,
    turn: tick,
  };
}
