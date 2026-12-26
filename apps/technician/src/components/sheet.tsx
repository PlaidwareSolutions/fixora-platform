'use client';

import type { KeyboardEvent, ReactNode, Ref } from 'react';

const STOPS =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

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
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onDismiss();
      return;
    }
    if (event.key !== 'Tab') return;
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(STOPS)];
    const first = stops[0];
    const last = stops.at(-1);
    const at = document.activeElement;
    if (event.shiftKey && (at === first || at === event.currentTarget)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && at === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  return (
    <section
      className="state sheet"
      data-state={state}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      ref={focusRef}
      onKeyDown={onKeyDown}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </section>
  );
}
