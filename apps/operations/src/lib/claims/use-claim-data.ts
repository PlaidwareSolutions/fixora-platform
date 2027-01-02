'use client';

import type { ClaimDetailResponse, ClaimListResponse } from '@fixora/api-client';
import { usePageRead } from '@fixora/staff-shell';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { useReviewDeps } from '../review/use-review-data';
import {
  type ClaimDeps,
  type ClaimResult,
  type ClaimStatus,
  readClaim,
  readClaims,
} from './claim-api';
import type { ClaimRefusal } from './refusals';

/**
 * The reads of the claim screens (FIX-OPSW-009 D-3). Read when the screen opens, when the tab becomes
 * visible again, when the browser comes back online and on a refresh; there is no timer. A failed
 * re-read keeps what is shown and says so (`stale`); actions are off until a read answers again, and
 * while the browser is offline (amendment A-43). Nothing is cached anywhere else.
 */

const CLAIM_LOAD = Object.freeze({ name: 'claim_load_failed', route: '/ops/claims' });

export const useClaimDeps = (): ClaimDeps | undefined => useReviewDeps();

export type Loaded<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly data: T; readonly stale?: ClaimRefusal }
  | { readonly phase: 'failed'; readonly refusal: ClaimRefusal };

export interface ReadState<T> {
  readonly state: Loaded<T>;
  readonly refresh: () => void;
  /** A read is in flight. */
  readonly busy: boolean;
  readonly offline: boolean;
}

function useRefreshTriggers(refresh: () => void): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine,
  );
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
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
  }, [refresh]);
  return offline;
}

/**
 * One read that may be repeated; the latest answer wins, a failure after a success is `stale`. Shared
 * by the complaint and incident screens (FIX-OPSW-009 Part 2).
 */
export function useRead<T>(
  read: ((deps: ClaimDeps) => Promise<ClaimResult<T>>) | undefined,
  report: { readonly name: string; readonly route: string } = CLAIM_LOAD,
): ReadState<T> {
  const deps = useClaimDeps();
  const { reporter } = useServices();
  // each answer is held with the read it answers: when the read changes (another state, work order
  // or id), an earlier answer, or one still arriving for the earlier read, is never shown for it
  type Read = typeof read;
  const [held, setHeld] = useState<{ readonly of: Read; readonly loaded: Loaded<T> } | undefined>();
  const [answered, setAnswered] = useState<{ readonly of: Read; readonly tick: number }>();
  const [tick, setTick] = useState(0);
  const latest = useRef(0);
  const refresh = useCallback(() => {
    setTick((value) => value + 1);
  }, []);
  const offline = useRefreshTriggers(refresh);

  useEffect(() => {
    if (deps === undefined || read === undefined) return;
    const run = ++latest.current;
    void read(deps).then((result) => {
      if (run !== latest.current) return;
      setAnswered({ of: read, tick });
      if (result.ok) {
        setHeld({ of: read, loaded: { phase: 'ready', data: result.data } });
        return;
      }
      const { refusal } = result;
      reporter.report({
        kind: 'error',
        name: report.name,
        route: report.route,
        state: refusal.id,
        correlationId: refusal.reference,
      });
      setHeld((previous) =>
        previous?.of === read && previous.loaded.phase === 'ready'
          ? { of: read, loaded: { phase: 'ready', data: previous.loaded.data, stale: refusal } }
          : { of: read, loaded: { phase: 'failed', refusal } },
      );
    });
  }, [deps, read, tick, reporter, report]);

  const state: Loaded<T> =
    held !== undefined && held.of === read ? held.loaded : { phase: 'loading' };
  const busy =
    deps !== undefined && read !== undefined && !(answered?.of === read && answered.tick === tick);
  usePageRead(
    busy,
    state.phase === 'failed' || (state.phase === 'ready' && state.stale !== undefined),
  );
  return { state, refresh, busy, offline };
}

/** The claims in one state (the Trust & Risk staff list). */
export function useClaimList(status: ClaimStatus): ReadState<ClaimListResponse> {
  const read = useCallback((d: ClaimDeps) => readClaims(d, status), [status]);
  return useRead(read);
}

/** One claim with its evidence and steps; `undefined` reads nothing (an id that is not a uuid). */
export function useClaim(claimId: string | undefined): ReadState<ClaimDetailResponse> {
  const read = useMemo(
    () => (claimId === undefined ? undefined : (d: ClaimDeps) => readClaim(d, claimId)),
    [claimId],
  );
  return useRead(read);
}
