import type { SessionController } from '@fixora/auth-client';

/**
 * Two rules of every store that keeps an unresolved send on this device, when the app is open in more
 * than one tab (or an old screen is still on the page):
 * - a button on a screen means the send that screen shows. What is stored for the same subject may be
 *   another one by then (forgotten elsewhere, then something else was sent), and it is never sent or
 *   removed in its place;
 * - a send the device kept and no longer holds was answered or forgotten elsewhere. The copy in this
 *   tab's memory does not bring it back. A send the device never kept lives in memory only. How a send
 *   is kept, and what stands of it when the device cannot be read, is in `kept-sends.ts`.
 * And one rule when two people use the same browser: a button or a send never touches what another
 * person's send left on the device. Only a screen being loaded, right after the server named the
 * person, removes it, and only what was there before this page was opened or last signed in to, or what
 * this page itself made or showed for the person before: any other was made by somebody who signed in in another tab
 * since, and is still needed there.
 */
interface Send {
  readonly idempotencyKey: string;
}

/** This page's copies of the sends of one store, by owner and key, and the ones it heard the answer of. */
export interface StoreMemory<T> {
  /** `stored`: the device took it, so the device says whether it still counts. */
  readonly copies: Map<
    string,
    {
      readonly send: T;
      readonly stored: boolean;
      /** The device says that the app may send it by itself. */
      readonly ready: boolean;
      /** This page told the person that it is kept. */
      readonly told: boolean;
    }
  >;
  /** Answered (or never sent and withdrawn): never shown or sent again by this page. */
  readonly settled: Set<string>;
  /** Its keeping was not confirmed, so its words may still be in a form: no second one is made of it unsaid. */
  readonly withheld: Map<string, T>;
  /** Withheld, or taken by the device, and not there at a later read: nobody here knows why. */
  readonly missing: Set<string>;
  /**
   * Every send this page knew of that is not on the device now and was neither answered nor forgotten on
   * this page: Fixora may have it. `KeptSends.unaccounted` asks for them before a new one is made.
   */
  readonly unaccounted: Map<string, T>;
  /** The person asked to forget it, and the device did not confirm that: this page sends it with a tap only. */
  readonly suspended: Set<string>;
  /** Seen in the earlier builds' record: one of their tabs may write it back. */
  readonly fromRecord: Set<string>;
}

/** What one page remembers of the sends it read or made, whichever screen asked (memory only). */
export interface PageSends {
  /** Whether the device has ever let this page read or write. */
  worked: boolean;
  of<T>(storageKey: string): StoreMemory<T>;
}

export function createPageSends(): PageSends {
  const stores = new Map<string, StoreMemory<unknown>>();
  return {
    worked: false,
    of<T>(storageKey: string): StoreMemory<T> {
      const made = stores.get(storageKey) ?? {
        copies: new Map(),
        settled: new Set<string>(),
        withheld: new Map(),
        missing: new Set<string>(),
        unaccounted: new Map(),
        suspended: new Set<string>(),
        fromRecord: new Set<string>(),
      };
      stores.set(storageKey, made);
      // one store name is one kind of send
      return made as StoreMemory<T>;
    },
  };
}

/** What the stores of this device know about the page they are on, whichever screen made them. */
export interface PageFacts {
  /** When the page was opened or, if later, last signed in to (epoch milliseconds, device clock). */
  readonly openedAt: number;
  /** The keys of the sends the page itself made or showed. */
  readonly sends: Set<string>;
  /** The sends themselves, so a screen opened later knows what an earlier one was told. */
  readonly kept: PageSends;
}

let openedAt = typeof performance === 'undefined' ? Date.now() : performance.timeOrigin;
const page: PageFacts = Object.freeze({
  get openedAt() {
    return openedAt;
  },
  sends: new Set<string>(),
  kept: createPageSends(),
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

/**
 * How a send that a screen shows went, when it is not kept any more and did not end on this page;
 * undefined when it is still kept, or ended here (the page said so itself then).
 */
export function endedElsewhere(
  stores: readonly {
    unaccounted(
      subject: string,
      owner: string,
    ): readonly { readonly key: string; readonly missing: boolean }[];
  }[],
  subject: string,
  owner: string,
  key: string | undefined,
): 'missing' | 'elsewhere' | undefined {
  if (key === undefined) return undefined;
  for (const store of stores)
    for (const each of store.unaccounted(subject, owner))
      if (each.key === key) return each.missing ? 'missing' : 'elsewhere';
  return undefined;
}
