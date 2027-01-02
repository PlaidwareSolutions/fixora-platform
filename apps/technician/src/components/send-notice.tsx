'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

/** What the device's own state changed about the send on the page. */
export type SendNoticeKind =
  /** Another tab answered, forgot or replaced it; whether it had gone out before is not known here. */
  | 'elsewhere'
  /** "Forget it" was refused by the device: the send is still kept. */
  | 'kept'
  /** The device cannot say now what it keeps: nothing was sent, removed or begun. */
  | 'unchecked'
  /** Kept, and the device could not show it again just now: it may still be sent by the app itself. */
  | 'unproven'
  /** The same after a request had already gone out without an answer: Fixora may have it. */
  | 'unconfirmed';

const TEXT: Record<SendNoticeKind, string> = {
  elsewhere:
    'This was answered or forgotten in another tab, so the app stopped here. This page now shows what Fixora and this device hold.',
  kept: 'This device did not let the app remove it, so it is still kept here. Try again, or free some space on this device first.',
  unchecked:
    'This device cannot read what it keeps right now, so nothing was sent or removed just now. Anything already kept stays kept. Try again in a moment. If this goes on, close the app and open it again.',
  unproven:
    'This device took your finding, but it cannot show right now what it keeps. Count on it being kept: the app may send it by itself when the connection is back. Look here again in a moment.',
  unconfirmed:
    'We could not confirm this. Fixora may or may not have received it. This device cannot read what it keeps right now, so the app stopped here. Anything already kept stays kept. Check it again in a moment.',
};

/** The control that was used is usually gone by now: the notice takes the focus when it appears. */
export function SendNoticeView({ kind }: { readonly kind: SendNoticeKind }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <p
      ref={ref}
      tabIndex={-1}
      role="status"
      className="notice"
      data-kind={kind}
      data-testid="send-notice"
    >
      {TEXT[kind]}
    </p>
  );
}

export interface SendNotice {
  /** Shown above the screen's body, whatever phase that is in. */
  readonly node: ReactNode;
  readonly say: (kind: SendNoticeKind) => void;
  /** A new send starts: what was said before is over. */
  readonly clear: () => void;
}

/** The one notice of every screen that keeps an unresolved send. `say` and `clear` never change. */
export function useSendNotice(): SendNotice {
  const [said, setSaid] = useState<{ readonly kind: SendNoticeKind; readonly nth: number }>();
  const say = useCallback((kind: SendNoticeKind) => {
    setSaid((before) => ({ kind, nth: (before?.nth ?? 0) + 1 }));
  }, []);
  const clear = useCallback(() => {
    setSaid(undefined);
  }, []);
  return {
    node:
      // said again: a new one, so it is announced and focused again
      said === undefined ? null : <SendNoticeView key={said.nth} kind={said.kind} />,
    say,
    clear,
  };
}
