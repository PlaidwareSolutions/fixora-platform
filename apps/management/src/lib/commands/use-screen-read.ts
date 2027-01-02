'use client';

import { usePageRead } from '@fixora/staff-shell';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import type { CommandDeps, CommandResult } from './command-api';
import type { Refusal } from './refusals';
import { useCommandDeps } from './use-command-deps';

/**
 * The one read of a Management screen (FIX-MGMT-002 D-3, shared since FIX-MGMT-003). Read when the
 * screen opens, when the tab becomes visible again, when the browser comes back online, after every
 * command and on a refresh; no timer (OD-W8-20 A). The latest read wins. A failed re-read keeps what
 * is shown and says so (`stale`); a screen switches its actions off while stale or reading. Nothing
 * is cached anywhere else.
 */

export type ScreenState<T, R> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly data: T; readonly stale?: R | undefined }
  | { readonly phase: 'failed'; readonly refusal: R };

export interface ScreenRead<T, R> {
  readonly state: ScreenState<T, R>;
  readonly refresh: () => void;
  /** A read is in flight. */
  readonly reading: boolean;
}

const whole = (): boolean => false;

export function useScreenRead<T, R extends Refusal<string>>(
  read: (deps: CommandDeps) => Promise<CommandResult<T, R>>,
  report: { readonly name: string; readonly route: string },
  /** A part that the screen can do without could not be read; that part says so. */
  incomplete: (data: T) => boolean = whole,
): ScreenRead<T, R> {
  const deps = useCommandDeps();
  const { reporter } = useServices();
  const [state, setState] = useState<ScreenState<T, R>>({ phase: 'loading' });
  const [tick, setTick] = useState(0);
  const [answered, setAnswered] = useState(-1);
  const latest = useRef(0);
  // the read and the report names are fixed per screen: kept in refs so they do not restart reads
  const reader = useRef(read);
  const names = useRef(report);

  const refresh = useCallback(() => {
    // a read in flight is superseded at once, so a read started before a command never answers after it
    latest.current += 1;
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', refresh);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (deps === undefined) return;
    const run = ++latest.current;
    void reader.current(deps).then((result) => {
      if (run !== latest.current) return;
      setAnswered(tick);
      if (result.ok) {
        setState({ phase: 'ready', data: result.data });
        return;
      }
      const { refusal } = result;
      reporter.report({
        kind: 'error',
        name: names.current.name,
        route: names.current.route,
        state: refusal.id,
        correlationId: refusal.reference,
      });
      setState((previous) =>
        previous.phase === 'ready'
          ? { phase: 'ready', data: previous.data, stale: refusal }
          : { phase: 'failed', refusal },
      );
    });
  }, [deps, tick, reporter]);

  const reading = deps !== undefined && answered !== tick;
  usePageRead(
    reading,
    state.phase === 'failed' ||
      (state.phase === 'ready' && (state.stale !== undefined || incomplete(state.data))),
  );
  return { state, refresh, reading };
}

/**
 * Specification section 11: when actions come back (online again, or the access re-check answers
 * after a failure), the screen reads again before any edit is offered.
 */
export function useReadWhenActionsReturn(actionsAllowed: boolean, refresh: () => void): void {
  const before = useRef(actionsAllowed);
  useEffect(() => {
    if (actionsAllowed && !before.current) refresh();
    before.current = actionsAllowed;
  }, [actionsAllowed, refresh]);
}
