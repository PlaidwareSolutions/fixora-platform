'use client';

import type { MarketListResponse } from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { useCommandDeps } from '../commands/use-command-deps';
import { readMarkets } from './geography-api';
import type { GeographyRefusal } from './refusals';

/**
 * The markets read (FIX-MGMT-002 D-3). Read when the screen opens, when the tab becomes visible
 * again, when the browser comes back online, after every command and on a refresh; no timer
 * (OD-W8-20 A). The latest read wins. A failed re-read keeps what is shown and says so (`stale`);
 * actions are off while it is stale, while a read is in flight and while offline, so an edit is never
 * offered on a version that was not just read (specification section 11: "After reconnect, refetch
 * the current version before allowing edits"). Nothing is cached anywhere else.
 */

export type Market = MarketListResponse['markets'][number];
export type ServiceRegion = Market['service_regions'][number];
export type Community = ServiceRegion['communities'][number];

export type MarketsState =
  | { readonly phase: 'loading' }
  | {
      readonly phase: 'ready';
      readonly markets: readonly Market[];
      readonly stale?: GeographyRefusal | undefined;
    }
  | { readonly phase: 'failed'; readonly refusal: GeographyRefusal };

export interface MarketsRead {
  readonly state: MarketsState;
  readonly refresh: () => void;
  /** A read is in flight. */
  readonly reading: boolean;
}

export function useMarkets(): MarketsRead {
  const deps = useCommandDeps();
  const { reporter } = useServices();
  const [state, setState] = useState<MarketsState>({ phase: 'loading' });
  const [tick, setTick] = useState(0);
  const [answered, setAnswered] = useState(-1);
  const latest = useRef(0);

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
    void readMarkets(deps).then((result) => {
      if (run !== latest.current) return;
      setAnswered(tick);
      if (result.ok) {
        setState({ phase: 'ready', markets: result.data.markets });
        return;
      }
      const { refusal } = result;
      reporter.report({
        kind: 'error',
        name: 'markets_load_failed',
        route: '/manage/markets',
        state: refusal.id,
        correlationId: refusal.reference,
      });
      setState((previous) =>
        previous.phase === 'ready'
          ? { phase: 'ready', markets: previous.markets, stale: refusal }
          : { phase: 'failed', refusal },
      );
    });
  }, [deps, tick, reporter]);

  return { state, refresh, reading: deps !== undefined && answered !== tick };
}
