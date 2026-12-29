'use client';

import {
  type ApiFailure,
  type ClientState,
  type PropertyTwinResponse,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { isExpiredAnswer } from '../commands';
import { waitForPropertyAccess } from '../property/grant-wait';
import { propertyStores } from '../property/stores';

export type AccessState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly twin: PropertyTwinResponse }
  | { readonly phase: 'pending' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly failure: ApiFailure };

/**
 * Reads a property's twin, waiting only for a grant this tab expects (FIX-HO-002 D3): an id created
 * in this tab may answer 404 until Customer & Identity consumes PROPERTY_CREATED; any other id is
 * final at once. A final 404 is the not-found state; the expected window is never reported as a
 * failure. The data in view stays while a refresh runs. `reread` is `recheck` with a promise that is
 * settled once that read has answered, whatever it answered.
 */
export function usePropertyAccess(propertyId: string | undefined) {
  const { api, session, reporter } = useServices();
  const [stored, setStored] = useState<
    { readonly propertyId: string; readonly token: string; readonly state: AccessState } | undefined
  >(undefined);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const waiting = useRef<{ readonly attempt: number; readonly settle: () => void }[]>([]);
  const recheck = useCallback(() => {
    latest.current += 1;
    setAttempt(latest.current);
  }, []);
  /** Settles the waits for this read or an earlier one; an older read says nothing about a newer. */
  const settled = useCallback((upTo: number) => {
    const done = waiting.current.filter((wait) => wait.attempt <= upTo);
    waiting.current = waiting.current.filter((wait) => wait.attempt > upTo);
    for (const wait of done) wait.settle();
  }, []);
  const reread = useCallback((): Promise<void> => {
    recheck();
    return new Promise((settle) => {
      waiting.current.push({ attempt: latest.current, settle });
    });
  }, [recheck]);
  // nobody waits for a page that is gone
  useEffect(
    () => () => {
      settled(Infinity);
    },
    [settled],
  );
  const expired = useRef(false);

  useEffect(
    () =>
      session.subscribe((next) => {
        if (next.status === 'signed_in' && expired.current) {
          expired.current = false;
          recheck();
        }
      }),
    [session, recheck],
  );

  useEffect(() => {
    if (propertyId === undefined) return;
    const controller = new AbortController();
    const token = `${propertyId}#${String(attempt)}`;
    const { correlationId } = createCorrelation();
    const expectGrant = propertyStores(session).recentCreation.has(propertyId);
    void waitForPropertyAccess(
      () =>
        session.withRenewal(
          () =>
            api.call('getPropertyTwin', {
              params: { propertyId },
              correlationId,
              signal: controller.signal,
            }),
          isExpiredAnswer,
        ),
      { expectGrant, signal: controller.signal },
    ).then((outcome) => {
      if (controller.signal.aborted) return;
      if (outcome.kind === 'ready')
        setStored({ propertyId, token, state: { phase: 'ready', twin: outcome.data } });
      else if (outcome.kind === 'pending')
        setStored({ propertyId, token, state: { phase: 'pending' } });
      else if (outcome.kind === 'not_found' || outcome.kind === 'failed') {
        const result = outcome.result;
        if (result.ok) return;
        const failureState = classifyFailure(result.failure);
        if (failureState === 'session_expired') expired.current = true;
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: window.location.pathname,
          state: failureState,
          correlationId,
        });
        setStored({
          propertyId,
          token,
          state: { phase: 'error', state: failureState, failure: result.failure },
        });
      }
      settled(attempt);
    });
    return () => {
      controller.abort();
    };
  }, [propertyId, attempt, api, session, reporter, settled]);

  // the answer of this read; while a re-read runs, the data already in view stays (no flash)
  const token = `${propertyId ?? ''}#${String(attempt)}`;
  const access: AccessState =
    propertyId === undefined || stored?.propertyId !== propertyId
      ? { phase: 'loading' }
      : stored.token === token || stored.state.phase === 'ready'
        ? stored.state
        : { phase: 'loading' };
  return { access, recheck, reread };
}
