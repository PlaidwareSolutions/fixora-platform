import type { StaffPayoutResponse } from '@fixora/api-client';

import { type amountToSend, readAmount } from './money';

/**
 * The one thing these screens keep in the browser (FIX-OPSW-008 D-15): the request code of a payout
 * release or a refund that has no final answer, with exactly what must be sent beside it for the
 * server to recognise it (the version, the reason and a refund's amount). A release can stay pending
 * when the server's safety reads gave no answer, and an answer can be lost on its way; only asking
 * again with the same code is sure not to be a second one, and a page reload would lose the code.
 *
 * Session storage only, so it lives in this tab (a tab opened from it starts with a copy). It is
 * removed as soon as the request is answered for good, and at sign-out, in the other tabs too, or when
 * the person changes (`app-context.tsx`). It never goes in a URL, a log or a report, and no screen
 * shows the code. A storage that refuses is replaced by this page's memory, which a reload empties.
 */

export const RELEASE_KEYS_ITEM = 'fixora.ops.pending-requests';

/** `start`: a new request for a stuck payout (section 4d, P-3). */
export type ReleaseKind = 'release' | 'retry' | 'start';

export interface HeldRelease {
  readonly kind: ReleaseKind;
  readonly key: string;
  /** The payout's version the request was made at. */
  readonly version: number;
  readonly reason: string;
}

export interface HeldRefund {
  readonly kind: 'refund';
  readonly key: string;
  /** The payment's version the request was made at. */
  readonly version: number;
  readonly amount: ReturnType<typeof amountToSend>;
  readonly reason: string;
}

export type HeldRequest = HeldRelease | HeldRefund;
type Requests = Readonly<Record<string, HeldRequest>>;

interface Stored {
  /** The person who asked; another person never reads the entries. */
  readonly person: string;
  /** By the identifier of the payout or the payment. */
  readonly requests: Requests;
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

const isHeld = (value: unknown): value is HeldRequest =>
  isRecord(value) &&
  (value.kind === 'release' ||
    value.kind === 'retry' ||
    value.kind === 'start' ||
    (value.kind === 'refund' && readAmount(value.amount) !== undefined)) &&
  typeof value.key === 'string' &&
  value.key !== '' &&
  typeof value.version === 'number' &&
  typeof value.reason === 'string';

export interface ReleaseKeys {
  read(person: string, payoutId: string): HeldRelease | undefined;
  readRefund(person: string, paymentId: string): HeldRefund | undefined;
  keep(person: string, recordId: string, held: HeldRequest): void;
  remove(recordId: string): void;
  /** Drops an entry the payout, as just read, no longer needs. A refund's has no such rule. */
  reconcile(person: string, payout: StaffPayoutResponse): void;
  clear(): void;
}

/** A failure of the storage never stops a screen or a request. */
export function createReleaseKeys(storage: () => TabStorage | undefined = tabStorage): ReleaseKeys {
  /** What the storage refused to hold. */
  let memory: Stored | undefined;
  const clear = (): void => {
    memory = undefined;
    try {
      storage()?.removeItem(RELEASE_KEYS_ITEM);
    } catch {
      // a storage that cannot be written holds nothing of ours
    }
  };
  const load = (): Stored | undefined => {
    if (memory !== undefined) return memory;
    try {
      const text = storage()?.getItem(RELEASE_KEYS_ITEM) ?? null;
      if (text === null) return undefined;
      const value: unknown = JSON.parse(text);
      if (!isRecord(value) || typeof value.person !== 'string' || !isRecord(value.requests)) {
        return undefined;
      }
      return {
        person: value.person,
        requests: Object.fromEntries(
          Object.entries(value.requests).filter((e): e is [string, HeldRequest] => isHeld(e[1])),
        ),
      };
    } catch {
      return undefined;
    }
  };
  const save = (stored: Stored): void => {
    if (Object.keys(stored.requests).length === 0) {
      clear();
      return;
    }
    try {
      const tab = storage();
      if (tab === undefined) {
        memory = stored;
        return;
      }
      tab.setItem(RELEASE_KEYS_ITEM, JSON.stringify(stored));
      memory = undefined;
    } catch {
      // full or refused: this page still asks again; only a reload cannot
      memory = stored;
    }
  };
  const requestsOf = (person: string): Requests => {
    const stored = load();
    if (stored === undefined) return {};
    if (stored.person === person) return stored.requests;
    // another person's entries never outlive them
    clear();
    return {};
  };
  const requestOf = (person: string, id: string): HeldRequest | undefined => {
    const requests = requestsOf(person);
    return Object.hasOwn(requests, id) ? requests[id] : undefined;
  };

  const keys: ReleaseKeys = {
    read(person, payoutId) {
      const held = requestOf(person, payoutId);
      return held === undefined || held.kind === 'refund' ? undefined : held;
    },
    readRefund(person, paymentId) {
      const held = requestOf(person, paymentId);
      return held?.kind === 'refund' ? held : undefined;
    },
    keep(person, recordId, held) {
      save({ person, requests: { ...requestsOf(person), [recordId]: held } });
    },
    remove(recordId) {
      const stored = load();
      if (stored === undefined) return;
      const { person, requests } = stored;
      save({
        person,
        requests: Object.fromEntries(Object.entries(requests).filter(([id]) => id !== recordId)),
      });
    },
    reconcile(person, payout) {
      const held = keys.read(person, payout.id);
      if (held !== undefined && !stillOpen(held, payout)) keys.remove(payout.id);
    },
    clear,
  };
  return Object.freeze(keys);
}

/** A kept start of a stuck payout, with the payout as it was when the person asked. */
export const notYetStarted = (held: HeldRelease, payout: StaffPayoutResponse): boolean =>
  held.kind === 'start' && payout.state === 'RELEASE_PENDING' && payout.version === held.version;

/**
 * Whether the kept request may still be unanswered: the payout is where it was when the person asked
 * (no answer arrived), or one step on in `RELEASE_PENDING` with its request not settled.
 */
export function stillOpen(held: HeldRelease, payout: StaffPayoutResponse): boolean {
  // a stuck payout keeps its state when it is started again: only its version moves
  if (held.kind === 'start' && notYetStarted(held, payout)) return true;
  if (held.kind !== 'start' && payout.state === (held.kind === 'release' ? 'HOLD' : 'FAILED')) {
    return payout.version === held.version;
  }
  return (
    payout.state === 'RELEASE_PENDING' &&
    payout.version === held.version + 1 &&
    payout.release_requests.at(-1)?.resolution === null
  );
}

export const releaseKeys = createReleaseKeys();
