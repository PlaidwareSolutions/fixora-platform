'use client';

import { type RefObject, useLayoutEffect, useRef } from 'react';

/**
 * The panel whose button is owed the focus while the panel is being rebuilt. Set as the old panel
 * goes and taken by its replacement in the same commit; never kept past it.
 */
let handedOn: string | undefined;

export const nothingFocused = (): boolean =>
  document.activeElement === null || document.activeElement === document.body;

/**
 * A `ref` for the text that takes the place of the button just pressed (with `tabIndex={-1}`): it gets
 * the focus when it appears and nothing else has it.
 */
export const takeFocus = (element: HTMLElement | null): void => {
  if (element !== null && nothingFocused()) element.focus();
};

/**
 * The button is there but off for a reason that no wait ends: an accepted command emptied the fields
 * it needs. It takes no focus, so the heading of its panel does, and the person stays where they were:
 * the page is not moved, and the next Tab is the first field.
 */
function focusPanel(button: HTMLElement): void {
  const heading = button.closest('[data-action]')?.querySelector<HTMLElement>('h3');
  if (heading === undefined || heading === null) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/** The panel is gone for good, with its button: the refusal that says why is the nearest place. */
function focusRefusal(): void {
  const refusal = document.querySelector<HTMLElement>('main [data-refusal]');
  if (refusal === null || !nothingFocused()) return;
  refusal.tabIndex = -1;
  refusal.focus();
}

/**
 * Keyboard focus around a confirmation step (FIX-OPSW-015 D-5; WCAG 2.4.3). Opening the step removes
 * the pressed button, and closing it removes the pressed "Go back", so without this the focus falls
 * to the top of the document and the statement is never read out. Opening moves the focus to the
 * step; closing returns it to the button, unless the person has already moved elsewhere. A disabled
 * button takes no focus, so while a command or a read is under way (`waiting`) the return waits for it;
 * a person who moves anywhere meanwhile is owed nothing more. A button that is off after that, because
 * its fields are empty again, gives the focus to the heading of its panel.
 *
 * A record read again at a new version is a new set of panels, so the button that is owed the focus
 * may go. With a `panel`, whose `id` is unique on the page, the panel of the same id that replaces it
 * returns the focus instead; when none does and this panel's own command was refused, the focus goes
 * to the refusal on the page (G-OPSW-015-6). After an accepted command it goes to no refusal: one that
 * is shown then is about something else. A step that is only open is owed nothing: another panel's
 * command may be the one that was refused.
 */
export function useConfirmFocus<T extends HTMLElement>(
  confirming: boolean,
  waiting: boolean,
  panel?: { readonly id: string; readonly refused: boolean },
): { readonly step: RefObject<T | null>; readonly trigger: RefObject<HTMLButtonElement | null> } {
  const step = useRef<T>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const owed = useRef(false);
  const refused = useRef(false);
  const id = panel?.id;
  const nowRefused = panel?.refused ?? false;

  useLayoutEffect(() => {
    refused.current = nowRefused;
  }, [nowRefused]);

  // layout effects: the old panel's cleanup and its replacement's effect run in one commit
  useLayoutEffect(() => {
    if (id === undefined) return;
    if (handedOn === id) {
      handedOn = undefined;
      owed.current = true;
    }
    return () => {
      if (!owed.current) return;
      handedOn = id;
      queueMicrotask(() => {
        if (handedOn === undefined) return;
        handedOn = undefined;
        if (refused.current) focusRefusal();
      });
    };
  }, [id]);

  // the focus reaching anything is the person moving on: the step and the button take it only once
  // nothing is owed
  useLayoutEffect(() => {
    const moved = (): void => {
      owed.current = false;
    };
    document.addEventListener('focusin', moved);
    return () => {
      document.removeEventListener('focusin', moved);
    };
  }, []);

  useLayoutEffect(() => {
    if (confirming) {
      if (!opened.current) step.current?.focus();
      opened.current = true;
      return;
    }
    if (opened.current) {
      opened.current = false;
      owed.current = nothingFocused();
    }
    if (!owed.current || waiting) return;
    owed.current = false;
    // still owed means that nothing has the focus: whatever took it since would have cleared it
    if (trigger.current?.disabled === true) focusPanel(trigger.current);
    else trigger.current?.focus();
  }, [confirming, waiting]);
  return { step, trigger };
}
