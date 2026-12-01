'use client';

import { useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import type { DataState } from '../property-dashboard/revalidating-load';
import { type KeptDeps, loadKept, retainListed, settleKept } from './kept-controller';
import { type KeptKind, type KeptPage, ownerTag } from './kept-reads';
import { type KeptMode, keptMode } from './kept-state';

/**
 * A screen's kept read (FIX-HO-019 plan D-5, D-6). React glue only: every decision is in
 * `kept-controller.ts` (tested there). Read once for the home when the screen mounts; written from
 * each fresh server answer for the person the screen was mounted for; forgotten on a 403 or 404;
 * shown (with its mode) only while the server has not answered or could not be reached and nothing
 * is held in memory. The server's answer always replaces it.
 */
function useKeptDeps(): KeptDeps {
  const { kept, session, provider } = useServices();
  // the person this screen was mounted for (a person change remounts it under `Protected`)
  const [deps] = useState<KeptDeps>(() => {
    const bound = session.bind();
    return {
      kept,
      current: () => bound.current() && session.getState().status === 'signed_in',
      owner: () => {
        let subject: string | undefined;
        try {
          subject = provider.subject?.();
        } catch {
          subject = undefined;
        }
        return ownerTag(subject);
      },
    };
  });
  return deps;
}

export function useKeptRead<T>(
  kind: KeptKind,
  propertyId: string,
  state: DataState<T>,
  build: (data: T, at: number) => KeptPage | undefined,
): { readonly page: KeptPage; readonly mode: KeptMode } | undefined {
  const { reporter } = useServices();
  const deps = useKeptDeps();
  const [held, setHeld] = useState<{ readonly id: string; readonly page: KeptPage } | undefined>();
  // once the server has answered on this screen, a later load (older pages, a retry) shows its own
  // loading state, not the kept copy
  const [answered, setAnswered] = useState<string | undefined>();
  const builder = useRef(build);
  useEffect(() => {
    builder.current = build;
  });

  useEffect(() => {
    let live = true;
    void loadKept(deps, kind, propertyId).then((page) => {
      if (!live || page === undefined) return;
      // a fresh answer that arrived first is newer than the stored copy
      setHeld((current) => (current?.id === propertyId ? current : { id: propertyId, page }));
    });
    return () => {
      live = false;
    };
  }, [deps, kind, propertyId]);

  useEffect(() => {
    let live = true;
    void settleKept(deps, state, propertyId, builder.current, Date.now()).then((settled) => {
      if (!live) return;
      if (settled.kind === 'answered') {
        setAnswered(propertyId);
        if (settled.page !== undefined) setHeld({ id: propertyId, page: settled.page });
      } else if (settled.kind === 'forgotten') {
        setHeld(undefined);
      }
    });
    return () => {
      live = false;
    };
  }, [deps, state, propertyId]);

  const raw = keptMode(state);
  const mode = raw === 'checking' && answered === propertyId ? undefined : raw;
  const page = held?.id === propertyId ? held.page : undefined;
  const shownMode = page === undefined ? undefined : mode;
  useEffect(() => {
    if (shownMode === undefined) return;
    reporter.report({
      kind: 'funnel',
      name: 'kept_read_shown',
      route: window.location.pathname,
      state: kind,
      code: shownMode,
    });
  }, [shownMode, kind, reporter]);
  return page === undefined || shownMode === undefined ? undefined : { page, mode: shownMode };
}

/** Forgets the kept reads of every home the server no longer lists for this person (D-4). */
export function useRetainKept(
  state: DataState<{ readonly properties: readonly { readonly property_id: string }[] }>,
): void {
  const { kept } = useServices();
  useEffect(() => {
    void retainListed({ kept }, state);
  }, [state, kept]);
}
