'use client';

import { useCallback, useEffect, useState } from 'react';

import { type AccessState, nextAccess } from './access';
import { useServices, useSessionState } from './app-context';
import type { DraftStore } from './drafts';
import { loadAccess } from './load-access';
import type { ClientReporter } from './reporting';

/** The refusals that end a person's use of the application: what they typed is dropped with them. */
const PERSON_REFUSALS: ReadonlySet<string> = new Set([
  'forbidden',
  'not_registered',
  'account_restricted',
]);

const REFUSALS: ReadonlySet<string> = new Set([
  'forbidden',
  'not_registered',
  'account_restricted',
  'second_factor_required',
  'session_expired',
]);

/**
 * What one access answer does besides replacing the stored state (FIX-MGMT-001 D8, A-43): a refusal
 * of the person drops what was typed; every denial is reported by name and state only (a refusal and
 * a failure of the server or network are different events). Pure of React, so it is unit tested.
 */
export function afterAccessAnswer(
  access: AccessState,
  deps: { readonly drafts: Pick<DraftStore, 'clear'>; readonly reporter: ClientReporter },
  pathname: string,
): void {
  if (access.phase !== 'denied') return;
  if (PERSON_REFUSALS.has(access.state)) deps.drafts.clear();
  deps.reporter.report({
    kind: 'error',
    name: REFUSALS.has(access.state) ? 'access_denied' : 'access_check_failed',
    route: `/${pathname.split('/')[1] ?? ''}`,
    state: access.state,
    ...(access.reference === undefined ? {} : { correlationId: access.reference }),
  });
}

/**
 * The server's access answer for the signed-in person (FIX-OPSW-001 D7). Asked when the session
 * becomes signed in, when the tab becomes visible again, when the browser comes back online, for a
 * different person (new epoch) and on a manual retry. While a re-ask is in flight the last answer
 * stays; any later answer replaces it, so a denial removes the shell at once, except that a failure of
 * the server or network (`unavailable`, `timeout`, `offline`) keeps the last grant and marks it degraded
 * (FIX-OPSW-005 D8). A refusal of the person drops the drafts. Nothing is stored.
 */
export function useAccess(): { readonly access: AccessState; readonly retry: () => void } {
  const { api, session, reporter, drafts } = useServices();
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
      // the last grant stays when the server or network could not answer (FIX-OPSW-005 D8)
      setStored((previous) => ({
        epoch,
        access: nextAccess(previous?.epoch === epoch ? previous.access : undefined, access),
      }));
      afterAccessAnswer(access, { drafts, reporter }, window.location.pathname);
    });
    return () => {
      live = false;
    };
  }, [signedIn, epoch, attempt, api, session, reporter, drafts]);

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
