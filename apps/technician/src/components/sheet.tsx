'use client';

import { type ReactNode, type Ref, useEffect, useRef } from 'react';

const STOPS =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

const isRadio = (el: Element | null | undefined): el is HTMLInputElement =>
  el instanceof HTMLInputElement && el.type === 'radio' && el.name !== '';

/** Whether two controls are one Tab stop: the same control, or radio buttons of one group. */
const oneStop = (a: Element | null | undefined, b: Element | null | undefined): boolean =>
  a === b || (isRadio(a) && isRadio(b) && a.name === b.name);

/** The control of a stop that takes the focus: the chosen radio button of a group, else itself. */
const entryOf = (
  stops: readonly HTMLElement[],
  stop: HTMLElement | undefined,
): HTMLElement | undefined =>
  stops.find((el) => oneStop(el, stop) && isRadio(el) && el.checked) ?? stop;

/**
 * The phone design's dialog: a step asked in place, above the screen it belongs to. The screen moves
 * the focus to it; Tab stays inside it and Escape is the same answer as its "keep" button. It is not
 * modal to the pointer: a link behind it still works, and the screen's own rules count that as
 * leaving the step unanswered.
 */
export function Sheet({
  state,
  titleId,
  title,
  onDismiss,
  focusRef,
  children,
}: {
  /** The `data-state` word of the step, for styles and tests. */
  readonly state: string;
  readonly titleId: string;
  readonly title: string;
  readonly onDismiss: () => void;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  });
  // on the document, so the keys still work after a tap beside the dialog moved the focus out of it
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const dialog = box.current?.parentElement;
      if (dialog === null || dialog === undefined) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const stops = [...dialog.querySelectorAll<HTMLElement>(STOPS)];
      const first = stops[0];
      const last = stops.at(-1);
      const at = document.activeElement;
      const outside = at === null || at === dialog || !dialog.contains(at);
      if (event.shiftKey ? outside || oneStop(at, first) : outside || oneStop(at, last)) {
        event.preventDefault();
        entryOf(stops, event.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  return (
    <section
      className="state sheet"
      data-state={state}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      ref={focusRef}
    >
      <div ref={box}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </section>
  );
}
