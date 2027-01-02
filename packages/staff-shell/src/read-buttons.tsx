'use client';

import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';

import { pageReads, useHeld, usePageReads } from './page-reads.js';
import { useGiven } from './use-announced.js';
import { takeFocus } from './use-confirm-focus.js';

/**
 * The buttons that read something again or read more (FIX-OPSW-015 and FIX-MGMT-015, section 22 item
 * 7; WCAG 2.4.3 and 4.1.3). A button that is `disabled` while it reads loses the focus, and the next
 * Tab starts at the top of the page. So none of these is: while a read is under way it says so
 * (`aria-disabled`) and a press does nothing. When the read has answered, a screen reader is told once.
 * Only a pressed button tells: a read the page makes by itself says nothing. No focus is ever taken
 * from anything that has it.
 */

/** Words for a screen reader only, said once for each new `answer`; `undefined` says nothing. */
export function Told({
  answer,
  children,
}: {
  readonly answer: object | undefined;
  readonly children: ReactNode;
}) {
  const given = useGiven(answer);
  return (
    <span className="heard-only" aria-live="polite" data-told>
      {given ? children : null}
    </span>
  );
}

/**
 * One press, one time. A key that is held down presses again and again, and a button that keeps the
 * focus gets every one of them: "Enter" is taken once, until it is let go. ("Space" presses when it is
 * let go, so it needs nothing.) For a button, a form, or a part of a page with either in it; in a text
 * of many lines the key still makes lines.
 */
export function oncePerPress(event: KeyboardEvent): void {
  if (event.repeat && event.key === 'Enter' && !(event.target instanceof HTMLTextAreaElement))
    event.preventDefault();
}

/** A button that starts a read and keeps its place while that runs. */
export function ReadButton({
  reading,
  off = false,
  submit = false,
  className = 'secondary',
  label,
  onPress,
  children,
}: {
  readonly reading: boolean;
  /** Off for a reason that no wait ends, such as being offline: then it is `disabled`. */
  readonly off?: boolean;
  /** Its form is sent; the form's own handler must refuse while `reading`. */
  readonly submit?: boolean;
  readonly className?: string | undefined;
  /** Its name, where the visible words alone say too little. */
  readonly label?: string | undefined;
  readonly onPress?: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type={submit ? 'submit' : 'button'}
      className={className}
      disabled={off}
      aria-disabled={reading ? true : undefined}
      aria-label={label}
      onKeyDown={oncePerPress}
      onClick={() => {
        if (!reading) onPress?.();
      }}
    >
      {children}
    </button>
  );
}

/**
 * What became of the reads a person asked for with one button: `press` before the read starts, and
 * `answered` is a new object each time such a read has ended well. A failed one says so itself.
 */
export function useAskedRead(
  reading: boolean,
  failed: boolean,
): {
  readonly press: () => void;
  readonly answered: object | undefined;
  /** Pressed, and not answered yet. */
  readonly asked: boolean;
  /** The answer is no longer about what the page shows. */
  readonly forget: () => void;
} {
  const [step, setStep] = useState<'none' | 'pressed' | 'reading'>('none');
  const [answered, setAnswered] = useState<object | undefined>(undefined);
  // a list may tell the page a moment later that it reads, so the end is one that was seen to begin
  if (step === 'pressed' && reading) setStep('reading');
  if (step === 'reading' && !reading) {
    setStep('none');
    if (!failed) setAnswered({});
  }
  return {
    press: () => {
      setStep('pressed');
      setAnswered(undefined);
    },
    answered,
    asked: step !== 'none',
    forget: () => {
      setAnswered(undefined);
    },
  };
}

/**
 * "Refresh" of a page. It waits for every read of the page (`page-reads.ts`), also one that starts
 * after another. When any of them has failed, the notice of that part speaks and nothing is said here.
 */
export function RefreshButton({
  busy,
  onRefresh,
  className,
  label,
}: {
  readonly busy: boolean;
  readonly onRefresh: () => void;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}) {
  const reads = usePageReads();
  const [before, setBefore] = useState(0);
  const going = useHeld(busy || reads.running);
  const { press, answered, asked } = useAskedRead(going, reads.failures > before);
  return (
    <>
      <ReadButton
        reading={busy || (asked && going)}
        className={className}
        label={label}
        onPress={() => {
          setBefore(pageReads().failures);
          press();
          onRefresh();
        }}
      >
        Refresh
      </ReadButton>
      <Told answer={answered}>This page was read again.</Told>
    </>
  );
}

/**
 * "Show more" under a list that is read page by page. Always rendered, also when there is no more: once
 * the last part has come, the button goes and a line that says so takes its place and its focus.
 */
export function MoreButton({
  more,
  reading,
  failed,
  off = false,
  counted = false,
  onMore,
  children,
}: {
  /** There is more to read. */
  readonly more: boolean;
  readonly reading: boolean;
  readonly failed: boolean;
  readonly off?: boolean;
  /** A line of the list already tells how many are shown, so that is not said again here. */
  readonly counted?: boolean;
  readonly onMore: () => void;
  readonly children: ReactNode;
}) {
  const { press, answered, asked, forget } = useAskedRead(reading, failed);
  const { running } = usePageReads();
  const place = useRef<HTMLDivElement>(null);
  const onEnd = useRef(false);
  const ended = !more && answered !== undefined;
  const [wasEnded, setWasEnded] = useState(false);
  if (ended !== wasEnded) setWasEnded(ended);
  const [wasRunning, setWasRunning] = useState(running);
  if (running !== wasRunning) setWasRunning(running);
  // the list has begun anew, or the page is read again: what the last press brought is no news then
  const readAgain = running && !wasRunning && !asked;
  if (answered !== undefined && more && (wasEnded || readAgain)) forget();
  useLayoutEffect(() => {
    // the line had the focus, and now the button is back in its place
    const back = !ended && onEnd.current;
    onEnd.current = false;
    if (ended || back)
      takeFocus(place.current?.querySelector<HTMLElement>('button, p') ?? null, {
        preventScroll: true,
      });
  }, [ended]);
  if (!more && !ended) return null;
  return (
    <div className="actions" ref={place}>
      {more ? (
        <ReadButton
          reading={reading}
          off={off}
          onPress={() => {
            press();
            onMore();
          }}
        >
          {children}
        </ReadButton>
      ) : (
        <p
          className="help"
          tabIndex={-1}
          onFocus={() => {
            onEnd.current = true;
          }}
          onBlur={() => {
            onEnd.current = false;
          }}
        >
          {counted ? 'End of the list.' : 'Everything is shown.'}
        </p>
      )}
      <Told answer={more && !counted ? answered : undefined}>More is shown in the list above.</Told>
    </div>
  );
}
