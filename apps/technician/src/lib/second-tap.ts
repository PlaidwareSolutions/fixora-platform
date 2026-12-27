/**
 * The second half of a double tap never leaves the page. A tap on "Save" replaces the form with a
 * short message, the page below moves up, and the second tap of a quick double tap can land on a
 * link that was not there when the person aimed: the screen would be left before it could say what
 * Fixora answered. So a link that is tapped at the place of a button tapped a moment earlier is not
 * followed; half a second later it works. A key press, a tap elsewhere and a later tap are never touched,
 * and nothing about a button changes here: each screen already sends one request for a double tap.
 *
 * A mouse is held only while the answer is awaited, or when the browser itself counts a double click:
 * once the answer is on the screen, a separate click on the link that took the button's place is
 * meant. A finger is always held for the half second, because phones do not reliably count its taps.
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
  /** The browser's own count: 2 for the second click of a double click. */
  readonly count: number;
  /** Anything but a mouse: a finger, a pen, or a browser that does not say. */
  readonly touch: boolean;
  /** Whether the screen still waits for the answer to what was just sent. */
  readonly waiting: boolean;
}

/** Whether `tap` is the second half of a double tap that began on a button and now meets a link. */
export function isStrayTap(before: Tap | undefined, tap: Tap): boolean {
  return (
    before?.on === 'button' &&
    tap.on === 'link' &&
    (tap.touch || tap.waiting || tap.count > 1) &&
    tap.at - before.at <= SECOND_TAP_MS &&
    Math.hypot(tap.x - before.x, tap.y - before.y) <= SECOND_TAP_PX
  );
}

/** The states in which the screens say "sending": `data-state`, `data-finding-state` and the others. */
const SENDING = [
  'state',
  'finding-state',
  'scope-state',
  'change-state',
  'task-state',
  'part-state',
]
  .map((name) => `main [data-${name}$="sending"]`)
  .join(', ');

function tapOf(event: MouseEvent, touch: boolean): Tap {
  const control = event.target instanceof Element ? event.target.closest('a[href], button') : null;
  return {
    on: control === null ? 'other' : control.matches('button') ? 'button' : 'link',
    at: event.timeStamp,
    x: event.clientX,
    y: event.clientY,
    count: event.detail,
    touch,
    waiting: document.querySelector(SENDING) !== null,
  };
}

/** Watches the taps of the page, before any screen hears them. Returns the function that stops it. */
export function holdStrayTaps(target: Window): () => void {
  let before: Tap | undefined;
  let touch = true;
  const onPointer = (event: PointerEvent): void => {
    touch = event.pointerType !== 'mouse';
  };
  const onClick = (event: MouseEvent): void => {
    if (event.detail === 0) return; // a key press, or a click made by the page: it has no place
    const tap = tapOf(event, touch);
    if (isStrayTap(before, tap)) {
      event.preventDefault();
      event.stopPropagation();
      return; // still the same impatient tapping: a third tap is held by the same button tap
    }
    before = tap;
  };
  // the press comes before the tap and would take the focus from the message the screen just showed
  const onPress = (event: MouseEvent): void => {
    if (isStrayTap(before, tapOf(event, touch))) event.preventDefault();
  };
  target.addEventListener('pointerdown', onPointer, true);
  target.addEventListener('mousedown', onPress, true);
  target.addEventListener('click', onClick, true);
  return () => {
    target.removeEventListener('pointerdown', onPointer, true);
    target.removeEventListener('mousedown', onPress, true);
    target.removeEventListener('click', onClick, true);
  };
}
