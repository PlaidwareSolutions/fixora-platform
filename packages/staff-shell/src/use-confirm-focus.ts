'use client';

import { type RefObject, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

/**
 * The panel whose button is owed the focus while the panel is being rebuilt. Set as the old panel
 * goes and taken by its replacement in the same commit; never kept past it.
 */
let handedOn: string | undefined;

/** The field a person was in when its panel was rebuilt; the same rule as `handedOn`. */
interface KeptField {
  readonly panel: string;
  readonly field: string;
  readonly caret: readonly [number, number] | undefined;
  readonly scrolled: number;
}
let keptField: KeptField | undefined;

/** The panels that are owed the focus and wait, for an answer or a read, to give it back. */
const owing = new Set<object>();
const watchers = new Set<() => void>();

function setOwing(panel: object, on: boolean): void {
  if (owing.has(panel) === on) return;
  if (on) owing.add(panel);
  else owing.delete(panel);
  for (const tell of watchers) tell();
}

const watchOwing = (tell: () => void): (() => void) => {
  watchers.add(tell);
  return () => {
    watchers.delete(tell);
  };
};

/** A panel will take the focus back when what it waits for is there: nobody else may take it now. */
export const focusIsOwed = (): boolean => owing.size > 0;

/** `focusIsOwed`, for a component that waits until it no longer is. */
export const useFocusIsOwed = (): boolean =>
  useSyncExternalStore(watchOwing, focusIsOwed, () => false);

const FIELDS = 'input, select, textarea';

/**
 * The person is in a field. A command gives the focus back to a button or a heading, so whoever is in
 * a field when its answer comes has moved on: nothing may move the page under them.
 */
export const personInField = (): boolean => document.activeElement?.matches(FIELDS) === true;

export const nothingFocused = (): boolean =>
  document.activeElement === null || document.activeElement === document.body;

/**
 * A `ref` for the text that takes the place of the button just pressed (with `tabIndex={-1}`): it gets
 * the focus when it appears and nothing else has it.
 */
export const takeFocus = (element: HTMLElement | null, options?: FocusOptions): void => {
  if (element !== null && nothingFocused()) element.focus(options);
};

/**
 * The button is there but off for a reason that no wait ends: an accepted command emptied the fields
 * it needs. It takes no focus, so the heading of its panel does, and the person stays where they were:
 * the page is not moved, and the next Tab is the first field. A panel that can be folded has its
 * heading in the line that folds it, which takes the focus by itself.
 */
function focusPanel(button: HTMLElement | null): void {
  const panel = button?.closest('[data-action]');
  const heading = panel?.querySelector<HTMLElement>('summary, h3');
  if (heading === undefined || heading === null) return;
  if (heading.tabIndex < 0) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/** The panel is gone for good, with its button: the refusal that says why is the nearest place. */
function focusRefusal(): void {
  const refusal = document.querySelector<HTMLElement>('main [data-refusal]');
  if (refusal === null || !nothingFocused()) return;
  refusal.tabIndex = -1;
  refusal.focus();
}

const panelOf = (element: Element): string | null | undefined =>
  element.closest('[data-action]')?.getAttribute('data-action');

function fieldToKeep(panel: string, element: Element): KeptField {
  const text =
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      ? element
      : undefined;
  // a field without a caret, such as a date, answers `null`
  const from = text?.selectionStart ?? null;
  const to = text?.selectionEnd ?? null;
  return {
    panel,
    field: element.id,
    caret: from === null || to === null ? undefined : [from, to],
    scrolled: element.scrollTop,
  };
}

/**
 * Puts the person back in the field they were in. Whether it was there. The page is not moved for it:
 * `useFieldInPlace` keeps the field where it was in the window.
 */
function returnToField({ field, caret, scrolled }: KeptField): boolean {
  const element = document.getElementById(field);
  if (element === null) return false;
  if (element.tabIndex < 0) element.tabIndex = -1;
  element.focus({ preventScroll: true });
  if (document.activeElement !== element) return false;
  if (
    caret !== undefined &&
    (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
  )
    element.setSelectionRange(...caret);
  element.scrollTop = scrolled;
  return true;
}

export interface FocusPanel {
  /** The `data-action` of the panel, unique on the page. */
  readonly id: string;
  readonly refused: boolean;
  /** The page shows the answer somewhere else: the button takes the focus back without a scroll. */
  readonly still?: boolean;
}

/**
 * Keyboard focus around a confirmation step (FIX-OPSW-015 D-5; WCAG 2.4.3). Opening the step removes
 * the pressed button, and closing it removes the pressed "Go back", so without this the focus falls
 * to the top of the document and the statement is never read out. Opening moves the focus to the
 * step; closing returns it to the button, unless the person has already moved elsewhere. A disabled
 * button takes no focus, so while a command or a read is under way (`waiting`) the return waits for it;
 * a person who moves anywhere meanwhile is owed nothing more. A button that is off after that, because
 * its fields are empty again, gives the focus to the heading of its panel. While the return waits,
 * `useFocusIsOwed` says so, and a message that would take a focus nobody has leaves it alone.
 *
 * The wait switches buttons off, also one the person has moved to in another panel, and a button that
 * is switched off loses the focus: that panel owes it back too.
 *
 * A record read again at a new version is a new set of panels, so the button that is owed the focus
 * may go. With a `panel`, whose `id` is unique on the page, the panel of the same id that replaces it
 * returns the focus instead; when none does and this panel's own command was refused, the focus goes
 * to the refusal on the page (G-OPSW-015-6). After an accepted command it goes to no refusal: one that
 * is shown then is about something else. A person who was in a field of a panel that is rebuilt, maybe
 * after another panel's command, is put back in the same field, at the same place in what they typed.
 */
export function useConfirmFocus<T extends HTMLElement>(
  confirming: boolean,
  waiting: boolean,
  panel?: FocusPanel,
): { readonly step: RefObject<T | null>; readonly trigger: RefObject<HTMLButtonElement | null> } {
  const step = useRef<T>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const owed = useRef(false);
  const refused = useRef(false);
  const id = panel?.id;
  const nowRefused = panel?.refused ?? false;
  const still = panel?.still ?? false;

  useLayoutEffect(() => {
    refused.current = nowRefused;
  }, [nowRefused]);

  // layout effects: the old panel's cleanup, before its elements go, and its replacement's effect run
  // in one commit
  useLayoutEffect(() => {
    if (id === undefined) return;
    if (handedOn === id) {
      handedOn = undefined;
      owed.current = true;
    }
    if (keptField?.panel === id) {
      const kept = keptField;
      keptField = undefined;
      if (nothingFocused() && !returnToField(kept)) owed.current = true;
    }
    return () => {
      setOwing(owed, false);
      const at = document.activeElement;
      if (at !== null && panelOf(at) === id) {
        if (at.id === '') owed.current = true;
        else keptField = fieldToKeep(id, at);
      }
      if (owed.current) handedOn = id;
      // each panel clears only what it handed on itself: many may go in one commit
      queueMicrotask(() => {
        if (keptField?.panel === id) keptField = undefined;
        if (handedOn !== id) return;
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
      setOwing(owed, false);
    };
    document.addEventListener('focusin', moved);
    return () => {
      document.removeEventListener('focusin', moved);
      setOwing(owed, false);
    };
  }, []);

  useLayoutEffect(() => {
    if (confirming && !opened.current) {
      opened.current = true;
      step.current?.focus();
    }
    if (!confirming && opened.current) {
      opened.current = false;
      owed.current = nothingFocused();
    }
    if (waiting) {
      // the browser takes the focus from a button that is switched off, a moment after this
      const at = document.activeElement;
      const own = at !== null && (at === trigger.current || step.current?.contains(at) === true);
      if (own && at.matches(':disabled')) owed.current = true;
      setOwing(owed, owed.current);
      return;
    }
    const back = owed.current;
    owed.current = false;
    if (back) {
      // still owed means that nothing has the focus: whatever took it since would have cleared it
      const place = confirming ? step.current : trigger.current;
      place?.focus({ preventScroll: still });
      if (document.activeElement !== place) focusPanel(trigger.current);
    }
    setOwing(owed, false);
  }, [confirming, waiting, still]);
  return { step, trigger };
}

/** Where the field a person is in was last seen: in the window, and on the page. */
interface Place {
  readonly top: number;
  readonly scrollY: number;
}
const placeOf = (element: Element): Place => ({
  top: element.getBoundingClientRect().top,
  scrollY: window.scrollY,
});

/**
 * Keeps the field a person is in at its height in the window while the page changes around it: an
 * answer comes, a list above gets shorter, the panels of a record are built anew. Once for each app, in
 * its frame. Browsers do this only in part (`overflow-anchor`: not for a part that is replaced, and
 * Safari not at all), so theirs is off meanwhile. A scroll of the person is never taken back.
 */
export function useFieldInPlace(): void {
  useLayoutEffect(() => {
    const page = document.documentElement;
    let field: Element | undefined;
    /** Unknown for a moment after the focus came: the browser may still scroll to the field. */
    let was: Place | undefined;
    let frame = 0;
    const measure = (): void => {
      was = field?.isConnected === true ? placeOf(field) : undefined;
    };
    const forget = (): void => {
      field = undefined;
      was = undefined;
      page.style.removeProperty('overflow-anchor');
    };
    const onFocus = (): void => {
      const now = document.activeElement;
      if (now?.matches(FIELDS) !== true) {
        forget();
        return;
      }
      // the same field of a panel that was built anew: it goes to where the old one was
      const anew = field?.isConnected === false && field.id !== '' && field.id === now.id;
      if (anew && was !== undefined) {
        const { top } = was;
        field = now;
        window.scrollBy({ top: placeOf(now).top - top, behavior: 'instant' });
        // what else this change brings is seen below
        was = placeOf(now);
        return;
      }
      field = now;
      was = undefined;
      page.style.setProperty('overflow-anchor', 'none');
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const onChange = (): void => {
      if (field === undefined || was === undefined || !field.isConnected) return;
      const now = placeOf(field);
      const end = page.scrollHeight - window.innerHeight;
      // the page got too short for where it was: the browser moved it, not the person
      const cut = now.scrollY < was.scrollY && now.scrollY >= end - 1;
      const scrolled = cut ? 0 : now.scrollY - was.scrollY;
      const moved = now.top + scrolled - was.top;
      if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
      measure();
    };
    const mutations = new MutationObserver(onChange);
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    const sizes = new ResizeObserver(onChange);
    sizes.observe(document.body);
    document.addEventListener('focusin', onFocus);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      mutations.disconnect();
      sizes.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', onFocus);
      window.removeEventListener('scroll', measure);
      forget();
    };
  }, []);
}
