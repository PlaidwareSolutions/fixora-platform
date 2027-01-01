'use client';

import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Keeps the keyboard and screen reader place when a read replaces the element that had the focus: the
 * focus goes to the card (`data-card`) it was in, or to `box` where that card is gone, never to the
 * top of the page. Nothing moves when the focus was elsewhere. `box` stays mounted.
 */
export function useKeepFocus(box: RefObject<HTMLElement | null>): void {
  const held = useRef<{ readonly element: Element; readonly card: string | null } | undefined>(
    undefined,
  );
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const enter = (event: FocusEvent): void => {
      if (!(event.target instanceof Element)) return;
      const card = event.target.closest('[data-card]')?.getAttribute('data-card') ?? null;
      held.current = { element: event.target, card };
    };
    const leave = (event: FocusEvent): void => {
      const left = event.target;
      // later: a browser may report the leaving while it removes the element
      window.setTimeout(() => {
        const still =
          left instanceof Element && left.isConnected && left !== document.activeElement;
        // the person went elsewhere on the page; going to another window is not leaving
        if (still && document.hasFocus() && held.current?.element === left)
          held.current = undefined;
      }, 0);
    };
    element.addEventListener('focusin', enter);
    element.addEventListener('focusout', leave);
    return () => {
      element.removeEventListener('focusin', enter);
      element.removeEventListener('focusout', leave);
    };
  }, [box]);
  useLayoutEffect(() => {
    const last = held.current;
    if (last === undefined || last.element.isConnected) return;
    held.current = undefined;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const cards = [...(box.current?.querySelectorAll<HTMLElement>('article[data-card]') ?? [])];
    const card = cards.find((one) => one.dataset.card === last.card);
    (card ?? box.current)?.focus({ preventScroll: true });
  });
}
