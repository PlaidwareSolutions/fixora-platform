import type { StaffPayoutResponse } from '@fixora/api-client';

/**
 * The one thing these screens keep in the browser (FIX-OPSW-008 D-15): the request code of a payout
 * release that has no final answer, with exactly what must be sent beside it for the server to
 * recognise it (the version and the reason). A release can stay pending when the server's safety reads
 * gave no answer; only the same person asking again with the same code moves it on, and a page reload
 * would otherwise lose the code.
 *
 * Session storage only, so it lives in this tab and nowhere else. It is removed as soon as the request
 * is answered for good, and at sign-out or when the person changes (`app-context.tsx`). It never goes in
 * a URL, a log or a report, and no screen shows it.
 */

export const RELEASE_KEYS_ITEM = 'fixora.ops.pending-releases';

export type ReleaseKind = 'release' | 'retry';

export interface HeldRelease {
  readonly kind: ReleaseKind;
  readonly key: string;
  /** The payout's version the request was made at. */
  readonly version: number;
  readonly reason: string;
}

interface Stored {
  /** The person who asked; another person never reads the entries. */
  readonly person: string;
  readonly payouts: Readonly<Record<string, HeldRelease>>;
}

type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function tabStorage(): TabStorage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isHeld = (value: unknown): value is HeldRelease =>
  isRecord(value) &&
  (value.kind === 'release' || value.kind === 'retry') &&
  typeof value.key === 'string' &&
  value.key !== '' &&
  typeof value.version === 'number' &&
  typeof value.reason === 'string';

export interface ReleaseKeys {
  read(person: string, payoutId: string): HeldRelease | undefined;
  keep(person: string, payoutId: string, held: HeldRelease): void;
  remove(payoutId: string): void;
  /** Drops an entry the payout, as just read, no longer needs. */
  reconcile(person: string, payout: StaffPayoutResponse): void;
  clear(): void;
}

/** Every failure of the storage means "nothing is kept": it never stops a screen or a request. */
export function createReleaseKeys(storage: () => TabStorage | undefined = tabStorage): ReleaseKeys {
  const clear = (): void => {
    try {
      storage()?.removeItem(RELEASE_KEYS_ITEM);
    } catch {
      // a storage that cannot be written holds nothing of ours
    }
  };
  const load = (): Stored | undefined => {
    try {
      const text = storage()?.getItem(RELEASE_KEYS_ITEM) ?? null;
      if (text === null) return undefined;
      const value: unknown = JSON.parse(text);
      if (!isRecord(value) || typeof value.person !== 'string' || !isRecord(value.payouts)) {
        return undefined;
      }
      return {
        person: value.person,
        payouts: Object.fromEntries(
          Object.entries(value.payouts).filter((e): e is [string, HeldRelease] => isHeld(e[1])),
        ),
      };
    } catch {
      return undefined;
    }
  };
  const save = (stored: Stored): void => {
    if (Object.keys(stored.payouts).length === 0) {
      clear();
      return;
    }
    try {
      storage()?.setItem(RELEASE_KEYS_ITEM, JSON.stringify(stored));
    } catch {
      // full or refused: the request is still sent; only a reload cannot ask again
    }
  };
  const payoutsOf = (person: string): Readonly<Record<string, HeldRelease>> => {
    const stored = load();
    if (stored === undefined) return {};
    if (stored.person === person) return stored.payouts;
    // another person's entries never outlive them
    clear();
    return {};
  };
  const without = (payouts: Readonly<Record<string, HeldRelease>>, payoutId: string) =>
    Object.fromEntries(Object.entries(payouts).filter(([id]) => id !== payoutId));

  const keys: ReleaseKeys = {
    read(person, payoutId) {
      const payouts = payoutsOf(person);
      return Object.hasOwn(payouts, payoutId) ? payouts[payoutId] : undefined;
    },
    keep(person, payoutId, held) {
      save({ person, payouts: { ...payoutsOf(person), [payoutId]: held } });
    },
    remove(payoutId) {
      const stored = load();
      if (stored !== undefined) {
        save({ person: stored.person, payouts: without(stored.payouts, payoutId) });
      }
    },
    reconcile(person, payout) {
      const held = keys.read(person, payout.id);
      if (held !== undefined && !stillOpen(held, payout)) keys.remove(payout.id);
    },
    clear,
  };
  return Object.freeze(keys);
}

/**
 * Whether the kept request may still be unanswered: the payout is where it was when the person asked
 * (no answer arrived), or one step on in `RELEASE_PENDING` with its request not settled.
 */
export function stillOpen(held: HeldRelease, payout: StaffPayoutResponse): boolean {
  if (payout.state === (held.kind === 'release' ? 'HOLD' : 'FAILED')) {
    return payout.version === held.version;
  }
  return (
    payout.state === 'RELEASE_PENDING' &&
    payout.version === held.version + 1 &&
    payout.release_requests.at(-1)?.resolution === null
  );
}

export const releaseKeys = createReleaseKeys();
