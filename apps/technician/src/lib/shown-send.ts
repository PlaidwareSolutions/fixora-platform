import type { SessionController } from '@fixora/auth-client';

/**
 * Two rules of every store that keeps an unresolved send on this device, when the app is open in more
 * than one tab (or an old screen is still on the page):
 * - a button on a screen means the send that screen shows. What is stored for the same subject may be
 *   another one by then (forgotten elsewhere, then something else was sent), and it is never sent or
 *   removed in its place;
 * - a send the device kept and no longer holds was answered or forgotten elsewhere. The copy in this
 *   tab's memory does not bring it back. A send the device never kept lives in memory only.
 * And one rule when two people use the same browser: a button or a send never touches what another
 * person's send left on the device. Only a screen being loaded, right after the server named the
 * person, removes it, and only what was there before this page was opened or last signed in to, or what
 * this page itself made or showed for the person before: any other was made by somebody who signed in in another tab
 * since, and is still needed there.
 */
interface Send {
  readonly idempotencyKey: string;
}

/** What the stores of this device know about the page they are on, whichever screen made them. */
export interface PageFacts {
  /** When the page was opened or, if later, last signed in to (epoch milliseconds, device clock). */
  readonly openedAt: number;
  /** The keys of the sends the page itself made or showed. */
  readonly sends: Set<string>;
}

let openedAt = typeof performance === 'undefined' ? Date.now() : performance.timeOrigin;
const page: PageFacts = Object.freeze({
  get openedAt() {
    return openedAt;
  },
  sends: new Set<string>(),
});
export const thisPage = (): PageFacts => page;

/**
 * Somebody who signs in on a page that is already open is as new to the device as a page opened now:
 * what others left there until then goes when a screen is loaded. A page that only takes up its session
 * again (a reload, a renewal) is not a sign-in.
 */
export function followSignIns(
  session: Pick<SessionController, 'getState' | 'subscribe'>,
  now: () => number = () => Date.now(),
): () => void {
  let before = session.getState().status;
  return session.subscribe(({ status }) => {
    if (status === 'signed_in' && (before === 'signing_in' || before === 'session_expired'))
      openedAt = Math.max(openedAt, now());
    before = status;
  });
}

/**
 * Whether a send was made after the page was opened or signed in to. One dated later than now was made
 * while the device's clock was ahead: nobody can tell, and it would stay for ever, so it does not count.
 */
export const madeSince = (since: number | undefined, createdAt: number, nowMs: number): boolean =>
  since !== undefined && createdAt > since && createdAt <= nowMs;

/** The stored send, only when it is the one shown (or begun); otherwise nothing is sent or removed. */
export function stillStored<T extends Send>(
  stored: T | undefined,
  shownKey: string | undefined,
): T | undefined {
  return stored !== undefined && stored.idempotencyKey === shownKey ? stored : undefined;
}

/** Whether the device's storage holds a send; undefined when it cannot be read, so nothing is known. */
export function storageHolds(
  storage: { getItem(key: string): string | null } | undefined,
  storageKey: string,
  sendKey: string,
): boolean | undefined {
  if (storage === undefined) return false;
  try {
    return storage.getItem(storageKey)?.includes(sendKey) ?? false;
  } catch {
    return undefined;
  }
}

/** This tab's copies of the sends it began, one per subject. */
export interface SendMemory<T extends Send> {
  /** Keeps a send just begun, after the device was asked to store it: whether it accepted the write. */
  keep(subject: string, send: T, written: boolean): void;
  /** A send just read from the device: remembered, should the device refuse the next read. */
  note(subject: string, send: T): void;
  /** The copy, unless the device kept that send and no longer holds it. */
  get(subject: string): T | undefined;
  delete(subject: string): void;
  /**
   * Whether the device kept this very send and cannot say now whether it still does. It cannot be
   * forgotten then: the copy here is all that shows it.
   */
  unsure(subject: string, sendKey: string): boolean;
  /** Whether this page itself made or showed that send. */
  knows(sendKey: string): boolean;
  /** Deletes every copy that is not wanted. */
  deleteWhere(unwanted: (send: T) => boolean): void;
}

export function createSendMemory<T extends Send>(
  holds: (sendKey: string) => boolean | undefined,
  sends: Set<string> = new Set<string>(),
): SendMemory<T> {
  const copies = new Map<string, { readonly send: T; readonly stored: boolean }>();
  return Object.freeze({
    keep(subject: string, send: T, written: boolean) {
      sends.add(send.idempotencyKey);
      // accepted, and then not readable for a moment: it is on the device all the same
      copies.set(subject, { send, stored: holds(send.idempotencyKey) ?? written });
    },
    note(subject: string, send: T) {
      sends.add(send.idempotencyKey);
      // a send the device never kept lives only here: it is not replaced
      if (copies.get(subject)?.stored !== false) copies.set(subject, { send, stored: true });
    },
    get(subject: string) {
      const copy = copies.get(subject);
      if (copy === undefined) return undefined;
      if (copy.stored && holds(copy.send.idempotencyKey) === false) {
        copies.delete(subject);
        return undefined;
      }
      return copy.send;
    },
    unsure(subject: string, sendKey: string) {
      const copy = copies.get(subject);
      return (
        copy?.stored === true &&
        copy.send.idempotencyKey === sendKey &&
        holds(sendKey) === undefined
      );
    },
    delete(subject: string) {
      copies.delete(subject);
    },
    knows(sendKey: string) {
      return sends.has(sendKey);
    },
    deleteWhere(unwanted: (send: T) => boolean) {
      for (const [subject, copy] of copies) if (unwanted(copy.send)) copies.delete(subject);
    },
  });
}

/**
 * What a job's screen shows of its stored send once it was read again: the stored one, never one that
 * was forgotten or replaced elsewhere. The one already shown stays as it is, with what was heard of it.
 */
export function storedOutcome<T extends Send, Other extends { readonly kind: string }>(
  current: Other | undefined,
  stored: T | undefined,
): Other | { readonly kind: 'pending'; readonly intent: T; readonly initial: true } | undefined {
  const shown =
    current?.kind === 'pending'
      ? (current as unknown as { readonly intent: Send }).intent.idempotencyKey
      : undefined;
  if (stored === undefined) return shown === undefined ? current : undefined;
  return shown === stored.idempotencyKey
    ? current
    : { kind: 'pending', intent: stored, initial: true };
}
