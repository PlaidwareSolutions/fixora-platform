'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

/** What the device's own state changed about the send on the page. */
export type SendNoticeKind =
  /** Another tab answered, forgot or replaced it; whether it had gone out before is not known here. */
  | 'elsewhere'
  /** "Forget it" was refused by the device: the send is still kept. */
  | 'kept'
  /** The same for a finding that the app sends by itself. */
  | 'kept_waiting'
  /** After "Forget it": whether it is gone could not be checked right then. */
  | 'not_seen'
  /** An earlier try to keep it is not there: nobody here knows whether it was ever kept, sent or forgotten. */
  | 'missing'
  /** The words of a Save were tried before, and that try is not here: the person decides what this one is. */
  | 'earlier_try'
  /** There was no room to finish keeping a finding, and nothing of it is left. */
  | 'full'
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
  kept_waiting:
    'This device did not let the app remove it, so it is still kept here, and the app may still send it. This page does not send it by itself. Free some space on this device, then forget it again.',
  not_seen:
    'This device could not show right then whether it was removed. This page shows what is known now. If it is still here, forget it again in a moment.',
  missing:
    'An earlier try to keep this is not on this device now. It may never have been kept, another tab may have sent or forgotten it, or your "Forget it" may have worked. Check what this page shows, then do it again if it is missing.',
  earlier_try:
    'You tried to save these words on this job before, and that try is not on this device now. Fixora may already have recorded it, so nothing new was sent or kept. Your words are still on this page. Look at your findings first. If it is not there, use "Record it as a new finding".',
  full: 'This device has no room to keep this finding, so nothing was sent or kept. Your words are still on this page. Free some space on this device, then save again.',
  unchecked:
    'This device cannot read what it keeps right now, so nothing was sent or removed just now. Anything already kept stays kept. Try again in a moment. If this goes on, close the app and open it again.',
  unproven:
    'This device took your finding, but it cannot show right now what it keeps. Count on it being kept: the app may send it by itself when the connection is back. Your words stay in the form until the finding is recorded. Look here again in a moment.',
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
