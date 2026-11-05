'use client';

import { useCallback, useEffect, useState } from 'react';

import type { AccessState } from './access';
import { useServices, useSessionState } from './app-context';
import { loadAccess } from './load-access';

const REFUSALS: ReadonlySet<string> = new Set([
  'forbidden',
  'not_registered',
  'account_restricted',
  'second_factor_required',
  'session_expired',
]);

/**
 * The server's access answer for the signed-in person (FIX-OPSW-001 D7). Asked when the session
 * becomes signed in, when the tab becomes visible again, when the browser comes back online, for a
 * different person (new epoch) and on a manual retry. While a re-ask is in flight the last answer
 * stays; any later answer replaces it, so a denial removes the shell at once. Nothing is stored.
 */
export function useAccess(): { readonly access: AccessState; readonly retry: () => void } {
  const { api, session, reporter } = useServices();
  const state = useSessionState();
  const signedIn = state.status === 'signed_in';
  const epoch = state.epoch ?? 0;
  const [attempt, setAttempt] = useState(0);
  const [stored, setStored] = useState<
    { readonly epoch: number; readonly access: AccessState } | undefined
  >(undefined);

  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  // leaving a signed-in session (sign-out, expiry, a different person) drops the answer
  useEffect(() => {
    if (!signedIn) return;
    return () => {
      setStored(undefined);
    };
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn || api === undefined) return;
    let live = true;
    void loadAccess(api, session).then((access) => {
      if (!live) return;
      setStored({ epoch, access });
      if (access.phase === 'denied') {
        // a refusal of the person and a failure of the server or network are different events
        const refused = REFUSALS.has(access.state);
        reporter.report({
          kind: 'error',
          name: refused ? 'access_denied' : 'access_check_failed',
          route: `/${window.location.pathname.split('/')[1] ?? ''}`,
          state: access.state,
          ...(access.reference === undefined ? {} : { correlationId: access.reference }),
        });
      }
    });
    return () => {
      live = false;
    };
  }, [signedIn, epoch, attempt, api, session, reporter]);

  useEffect(() => {
    if (!signedIn) return;
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') retry();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', retry);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', retry);
    };
  }, [signedIn, retry]);

  const access: AccessState =
    signedIn && stored?.epoch === epoch ? stored.access : { phase: 'checking' };
  return { access, retry };
}
