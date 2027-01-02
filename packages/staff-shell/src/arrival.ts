'use client';

import { type RefObject, useLayoutEffect } from 'react';

import { nothingFocused, takeFocus } from './use-confirm-focus.js';

/**
 * The way through the sign-in by keyboard (WCAG 2.4.3). Each step replaces the one before, with the
 * button that was pressed, so without this every step starts at the top of the page. A press says that
 * its person is on the way; the step that comes next, or the page behind the last one, takes the focus.
 * Whoever moves anywhere meanwhile has moved on and is not called back, and a page that opens without
 * a press moves nobody. Focus only: nothing is said here, sent or decided.
 */
let onTheWay = false;
/** Where the last one to arrive was put. */
let arrivedAt: HTMLElement | undefined;

const movedOn = (): void => {
  onTheWay = false;
  document.removeEventListener('focusin', movedOn);
  document.removeEventListener('pointerdown', movedOn);
};

/** The person pressed the button of a step. */
export function setOut(): void {
  onTheWay = true;
  document.addEventListener('focusin', movedOn);
  document.addEventListener('pointerdown', movedOn);
}

/** The step stays, for example because its code was refused. */
export const stayHere = movedOn;

/** Whether somebody is on the way and has nothing that has the focus. */
export const isOnTheWay = (): boolean => onTheWay && nothingFocused();

/** Gives the focus to `place` when somebody is on the way to it. */
export function arriveAt(place: HTMLElement | null): void {
  if (!isOnTheWay() || place === null) return;
  if (place.tabIndex < 0) place.tabIndex = -1;
  takeFocus(place);
  arrivedAt = place;
  movedOn();
}

/**
 * The focus is still where the arrival put it: the person has gone nowhere since, so a page that knows
 * a better place, such as the button whose command was refused for the code, may take them there.
 */
export const hasJustArrived = (): boolean =>
  arrivedAt !== undefined && document.activeElement === arrivedAt;

/** The page behind the sign-in: its name takes the focus, or the page itself while it has none. */
export function useArriveOnPage(shown: boolean): void {
  useLayoutEffect(() => {
    if (!shown) return;
    arriveAt(
      document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('main'),
    );
  }, [shown]);
}

/** A step of the sign-in: the element that `ref` names takes the focus each time `step` changes. */
export function useArriveAt(ref: RefObject<HTMLElement | null>, step: string): void {
  useLayoutEffect(() => {
    arriveAt(ref.current);
  }, [ref, step]);
}
