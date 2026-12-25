'use client';

import { type RefObject, useLayoutEffect, useRef } from 'react';

/**
 * The panel whose button is owed the focus while the panel is being rebuilt. Set as the old panel
 * goes and taken by its replacement in the same commit; never kept past it.
 */
let handedOn: string | undefined;

/**
 * Keyboard focus around a confirmation step (FIX-OPSW-015 D-5; WCAG 2.4.3). Opening the step removes
 * the pressed button, and closing it removes the pressed "Go back", so without this the focus falls
 * to the top of the document and the statement is never read out. Opening moves the focus to the
 * step; closing returns it to the button, unless the person has already moved elsewhere. A disabled
 * button takes no focus, so while the button is off (`waiting`) the return waits for it.
 *
 * A record read again at a new version is a new set of panels, so the
 * button that is owed the focus may go. With an `id`, unique on the page, the panel of the same id
 * that replaces it returns the focus instead (G-OPSW-015-6).
 */
export function useConfirmFocus<T extends HTMLElement>(
  confirming: boolean,
  waiting: boolean,
  id?: string,
): { readonly step: RefObject<T | null>; readonly trigger: RefObject<HTMLButtonElement | null> } {
  const step = useRef<T>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const owed = useRef(false);

  // layout effects: the old panel's cleanup and its replacement's effect run in one commit
  useLayoutEffect(() => {
    if (id === undefined) return;
    if (handedOn === id) owed.current = true;
    return () => {
      if (!opened.current && !owed.current) return;
      handedOn = id;
      queueMicrotask(() => {
        handedOn = undefined;
      });
    };
  }, [id]);

  useLayoutEffect(() => {
    if (confirming) {
      if (!opened.current) step.current?.focus();
      opened.current = true;
      return;
    }
    if (opened.current) {
      opened.current = false;
      owed.current = true;
    }
    if (!owed.current || waiting) return;
    owed.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) trigger.current?.focus();
  }, [confirming, waiting]);
  return { step, trigger };
}
