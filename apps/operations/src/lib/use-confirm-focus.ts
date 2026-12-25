'use client';

import { type RefObject, useEffect, useRef } from 'react';

/**
 * Keyboard focus around a confirmation step (FIX-OPSW-015 D-5; WCAG 2.4.3). Opening the step removes
 * the pressed button, and closing it removes the pressed "Go back", so without this the focus falls
 * to the top of the document and the statement is never read out. Opening moves the focus to the
 * step; closing returns it to the button, unless the person has already moved elsewhere. A step that
 * closes as its command is sent leaves the button off until the answer (`waiting`): a disabled button
 * takes no focus, so the return waits for it.
 */
export function useConfirmFocus<T extends HTMLElement>(
  confirming: boolean,
  waiting = false,
): { readonly step: RefObject<T | null>; readonly trigger: RefObject<HTMLButtonElement | null> } {
  const step = useRef<T>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) {
      if (!opened.current) step.current?.focus();
      opened.current = true;
      return;
    }
    if (!opened.current || waiting) return;
    opened.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      trigger.current?.focus();
    }
  }, [confirming, waiting]);
  return { step, trigger };
}
