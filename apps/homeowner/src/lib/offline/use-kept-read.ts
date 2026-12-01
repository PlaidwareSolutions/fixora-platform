'use client';

import { useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import type { DataState } from '../property-dashboard/revalidating-load';
import type { KeptKind, KeptPage } from './kept-reads';
import { type KeptMode, forgetsKept, freshAnswer, keptMode } from './kept-state';

/**
 * A screen's kept read (FIX-HO-019 plan D-5, D-6): read once for the home when the screen mounts;
 * written from each fresh server answer, only for the person the screen was mounted for; forgotten
 * on a 403 or 404; shown (with its mode) only while the server has not answered or could not be
 * reached and nothing is held in memory. The server's answer always replaces it.
 */
export function useKeptRead<T>(
  kind: KeptKind,
  propertyId: string,
  state: DataState<T>,
  build: (data: T, at: number) => KeptPage | undefined,
): { readonly page: KeptPage; readonly mode: KeptMode } | undefined {
  const { kept, session, reporter } = useServices();
  // the person this screen was mounted for (a person change remounts it under `Protected`)
  const [owner] = useState(() => session.bind());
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
    if (session.getState().status !== 'signed_in') return undefined;
    void kept.read(kind, propertyId).then((page) => {
      if (!live || page === undefined || !owner.current()) return;
      // a fresh answer that arrived first is newer than the stored copy
      setHeld((current) => (current?.id === propertyId ? current : { id: propertyId, page }));
    });
    return () => {
      live = false;
    };
  }, [kept, session, owner, kind, propertyId]);

  useEffect(() => {
    let live = true;
    if (freshAnswer(state)) {
      const page = builder.current(state.data, Date.now());
      void (
        page?.propertyId === propertyId ? kept.keep(page, owner.current) : Promise.resolve()
      ).then(() => {
        if (!live) return;
        setAnswered(propertyId);
        if (page !== undefined && owner.current()) setHeld({ id: propertyId, page });
      });
    } else if (state.phase === 'error' && forgetsKept(state.state)) {
      void kept.forget(propertyId).then(() => {
        if (live) setHeld(undefined);
      });
    }
    return () => {
      live = false;
    };
  }, [state, kept, owner, propertyId]);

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
  const ids = freshAnswer(state)
    ? state.data.properties.map((property) => property.property_id).join(',')
    : undefined;
  useEffect(() => {
    if (ids === undefined) return;
    void kept.retain(ids === '' ? [] : ids.split(','));
  }, [ids, kept]);
}
