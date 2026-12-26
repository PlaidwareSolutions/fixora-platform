/**
 * The second half of a double tap never leaves the page. A tap on "Save" replaces the form with a
 * short message, the page below moves up, and the second tap of a quick double tap can land on a
 * link that was not there when the person aimed: the screen would be left before it could say what
 * Fixora answered. So a link that is tapped at the place of a button tapped a moment earlier is not
 * followed; half a second later it works. A key press, a tap elsewhere and a later tap are never touched,
 * and nothing about a button changes here: each screen already sends one request for a double tap.
 */

/** Longer than any system's double tap, shorter than reading a new page. */
export const SECOND_TAP_MS = 500;
/** How far apart, in CSS pixels, the two taps of one double tap may land. */
export const SECOND_TAP_PX = 24;

export interface Tap {
  readonly on: 'button' | 'link' | 'other';
  readonly at: number;
  readonly x: number;
  readonly y: number;
}

/** Whether `tap` is the second half of a double tap that began on a button and now meets a link. */
export function isStrayTap(before: Tap | undefined, tap: Tap): boolean {
  return (
    before?.on === 'button' &&
    tap.on === 'link' &&
    tap.at - before.at <= SECOND_TAP_MS &&
    Math.hypot(tap.x - before.x, tap.y - before.y) <= SECOND_TAP_PX
  );
}

function tapOf(event: MouseEvent): Tap {
  const control = event.target instanceof Element ? event.target.closest('a[href], button') : null;
  return {
    on: control === null ? 'other' : control.matches('button') ? 'button' : 'link',
    at: event.timeStamp,
    x: event.clientX,
    y: event.clientY,
  };
}

/** Watches the taps of the page, before any screen hears them. Returns the function that stops it. */
export function holdStrayTaps(target: Window): () => void {
  let before: Tap | undefined;
  const onClick = (event: MouseEvent): void => {
    if (event.detail === 0) return; // a key press, or a click made by the page: it has no place
    const tap = tapOf(event);
    if (isStrayTap(before, tap)) {
      event.preventDefault();
      event.stopPropagation();
      return; // still the same impatient tapping: a third tap is held by the same button tap
    }
    before = tap;
  };
  // the press comes before the tap and would take the focus from the message the screen just showed
  const onPress = (event: MouseEvent): void => {
    if (isStrayTap(before, tapOf(event))) event.preventDefault();
  };
  target.addEventListener('mousedown', onPress, true);
  target.addEventListener('click', onClick, true);
  return () => {
    target.removeEventListener('mousedown', onPress, true);
    target.removeEventListener('click', onClick, true);
  };
}
