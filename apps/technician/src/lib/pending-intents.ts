import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { createSendMemory, madeSince, storageHolds, thisPage } from './shown-send';

/**
 * The in-flight intent of an offer response (FIX-TECH-003 D6; Client Experience Standard sections
 * 14 and 20): the one `Idempotency-Key` of an accept or decline, written BEFORE the request is sent
 * and reused on every retry, including after a reload. Local and non-authoritative: it only lets the
 * client resend the same key, so the server returns the prior result instead of running twice.
 * It holds the offer id, the action, the key, the correlation id and the creation time: no name,
 * address, token or answer. Entries are keyed by offer and bound to their OWNER (FIX-TECH-OWNER-BIND,
 * the rules of `job-intents.ts`): the signed-in person as the server names them (`user_id` of
 * `getOrganizationMemberships`). An entry of another person, or with no owner (written before this
 * rule), is never returned, never reused and so never sent, and is deleted when the store is read
 * for an owner; no owner known means nothing is returned and nothing is begun. The store is emptied
 * at every sign-out through the session's own cleanups (`clearOfferIntentsOnSignOut`). Storage may
 * be unavailable; every access is guarded and the screen works from memory then.
 */

export type OfferAction = 'accept' | 'decline';

export interface PendingIntent {
  readonly offerId: string;
  /** The signed-in person who made it, as the server names them. */
  readonly ownerId: string;
  readonly action: OfferAction;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  /** Epoch milliseconds, device clock: used only to drop an entry the server has forgotten. */
  readonly createdAt: number;
}

export const INTENTS_STORAGE_KEY = 'fixora.technician.offer-intents.v1';

/** FD-14 statement 8: after 30 days the server forgets an idempotency key, so a stored one is useless. */
export const INTENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The signed-in person as the server names them; `undefined` (or empty) when not known: fail closed. */
export type OwnerId = string | undefined;

const known = (ownerId: OwnerId): ownerId is string =>
  typeof ownerId === 'string' && ownerId !== '';

export interface IntentStore {
  /**
   * For a screen being loaded, right after the server named the person: the owner's unresolved intent
   * for an offer, if any; anyone else's is deleted, never returned.
   */
  get(offerId: string, ownerId: OwnerId): PendingIntent | undefined;
  /**
   * For a button or a send: the same, but nothing of anyone else is deleted. The screen may be an old
   * one, and somebody else signed in in another tab by now.
   */
  peek(offerId: string, ownerId: OwnerId): PendingIntent | undefined;
  /**
   * The intent to send for this offer and action: the owner's stored one when it is the same action,
   * a new one (persisted at once) otherwise. `undefined` when a DIFFERENT action is still unresolved,
   * or when no owner is known (nothing is stored or sent).
   */
  begin(offerId: string, ownerId: OwnerId, action: OfferAction): PendingIntent | undefined;
  /**
   * Removes the owner's intent: the server answered definitively.
   * With the key of the send that was answered or forgotten, only that send goes: a newer one for the
   * same subject, and anyone else's, stay.
   */
  resolve(offerId: string, ownerId: OwnerId, sentKey?: string): void;
  /** FIX-TECH-017 S-4: the owner's stored offer responses, oldest first; nothing for an unknown owner. Nothing is written. */
  list(ownerId: OwnerId): readonly PendingIntent[];
  /** FIX-TECH-017 S-5: whether any well-formed entry with an owner is stored, whoever's. */
  hasAny(): boolean;
  /**
   * Whether this device still holds the send with this key, whoever's; undefined when its storage
   * cannot be read. A forgotten send is said to be gone only when this says false.
   */
  holds(sendKey: string): boolean | undefined;
}

/** Every well-formed, unexpired entry WITH an owner (any owner); the owner filter is the caller's. */
function readAll(storage: StorageLike | undefined, nowMs: number): PendingIntent[] {
  if (storage === undefined) return [];
  let raw: string | null;
  try {
    raw = storage.getItem(INTENTS_STORAGE_KEY);
  } catch {
    return [];
  }
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const list = (parsed as { intents?: unknown }).intents;
  if ((parsed as { version?: unknown }).version !== 1 || !Array.isArray(list)) return [];
  const kept: PendingIntent[] = [];
  for (const item of list as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const e = item as Record<string, unknown>;
    if (
      typeof e.offerId === 'string' &&
      known(e.ownerId as OwnerId) &&
      (e.action === 'accept' || e.action === 'decline') &&
      isUuid(e.idempotencyKey) &&
      isUuid(e.correlationId) &&
      typeof e.createdAt === 'number' &&
      nowMs - e.createdAt <= INTENT_MAX_AGE_MS &&
      !kept.some((k) => k.offerId === e.offerId && k.ownerId === e.ownerId)
    ) {
      kept.push({
        offerId: e.offerId,
        ownerId: e.ownerId as string,
        action: e.action,
        idempotencyKey: e.idempotencyKey,
        correlationId: e.correlationId,
        createdAt: e.createdAt,
      });
    }
  }
  return kept;
}

/** Whether the write was accepted by the device. */
function writeAll(storage: StorageLike | undefined, intents: readonly PendingIntent[]): boolean {
  if (storage === undefined) return false;
  try {
    storage.setItem(INTENTS_STORAGE_KEY, JSON.stringify({ version: 1, intents }));
    return true;
  } catch {
    // storage full or blocked: the intent lives in memory only
    return false;
  }
}

export function createIntentStore(
  storage: StorageLike | undefined,
  options: {
    readonly now?: () => number;
    readonly generateId?: IdGenerator;
    /** When the page was opened or last signed in to; unset, everything of another person is removed on a load. */
    readonly openedAt?: number;
    /** The keys of the sends the page itself made or showed, shared by its stores. */
    readonly sends?: Set<string>;
  } = {},
): IntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  // the memory copy keeps the intent when storage refuses to hold it
  const holds = (sendKey: string): boolean | undefined =>
    storageHolds(storage, INTENTS_STORAGE_KEY, sendKey);
  const memory = createSendMemory<PendingIntent>(holds, options.sends);
  /**
   * For a screen being loaded, right after the server named the person. Of what is not theirs, deleted
   * is: what was on the device before this page was opened or signed in to (another person, no owner,
   * malformed), and what this page itself made or showed for the person before. What somebody else sent since, in
   * another tab, stays: it is still needed there. Never for a button or a send.
   */
  const claim = (ownerId: string): void => {
    if (storage !== undefined) {
      const kept = readAll(storage, now()).filter(
        (i) =>
          i.ownerId === ownerId ||
          (madeSince(options.openedAt, i.createdAt, now()) && !memory.knows(i.idempotencyKey)),
      );
      let raw: string | null;
      try {
        raw = storage.getItem(INTENTS_STORAGE_KEY);
      } catch {
        raw = null;
      }
      // rewrite when anything else was there (another person's text never stays readable here)
      if (raw !== null && raw !== JSON.stringify({ version: 1, intents: kept }))
        writeAll(storage, kept);
    }
    memory.deleteWhere((held) => held.ownerId !== ownerId);
  };
  const find = (offerId: string, ownerId: OwnerId): PendingIntent | undefined => {
    if (!known(ownerId)) return undefined;
    const stored = readAll(storage, now()).find(
      (i) => i.offerId === offerId && i.ownerId === ownerId,
    );
    if (stored !== undefined) {
      memory.note(offerId, stored);
      return stored;
    }
    const kept = memory.get(offerId);
    // the memory copy ages like a stored one (the server forgets the key at 30 days either way)
    if (kept !== undefined && now() - kept.createdAt > INTENT_MAX_AGE_MS) {
      memory.delete(offerId);
      return undefined;
    }
    return kept?.ownerId === ownerId ? kept : undefined;
  };
  return Object.freeze({
    get(offerId: string, ownerId: OwnerId) {
      if (known(ownerId)) claim(ownerId);
      return find(offerId, ownerId);
    },
    peek: find,
    begin(offerId: string, ownerId: OwnerId, action: OfferAction) {
      if (!known(ownerId)) return undefined;
      const existing = find(offerId, ownerId);
      if (existing !== undefined) return existing.action === action ? existing : undefined;
      const made = createIntent(generateId);
      const intent: PendingIntent = Object.freeze({
        offerId,
        ownerId,
        action,
        idempotencyKey: made.idempotencyKey,
        correlationId: made.correlationId,
        createdAt: now(),
      });
      // read-merge-write against what the store holds NOW, so another tab's entry for a
      // different offer, and another person's, survives
      const written = writeAll(storage, [
        ...readAll(storage, now()).filter((i) => !(i.offerId === offerId && i.ownerId === ownerId)),
        intent,
      ]);
      memory.keep(offerId, intent, written);
      return intent;
    },
    resolve(offerId: string, ownerId: OwnerId, sentKey?: string) {
      if (!known(ownerId)) return;
      if (sentKey !== undefined) {
        const sent = (i: { readonly offerId: string; readonly idempotencyKey: string }): boolean =>
          i.offerId === offerId && i.idempotencyKey === sentKey;
        const held = memory.get(offerId);
        if (held !== undefined && sent(held)) memory.delete(offerId);
        const all = readAll(storage, now());
        if (all.some(sent))
          writeAll(
            storage,
            all.filter((i) => !sent(i)),
          );
        return;
      }
      const held = memory.get(offerId);
      if (held?.ownerId === ownerId) {
        memory.delete(offerId);
      }
      writeAll(
        storage,
        readAll(storage, now()).filter((i) => !(i.offerId === offerId && i.ownerId === ownerId)),
      );
    },
    list(ownerId: OwnerId) {
      return Object.freeze(
        known(ownerId)
          ? readAll(storage, now())
              .filter((i) => i.ownerId === ownerId)
              .sort((a, b) => a.createdAt - b.createdAt)
          : [],
      );
    },
    hasAny() {
      return readAll(storage, now()).length > 0;
    },
    holds,
  });
}

/** The store over this device's `localStorage`, or over nothing when the browser refuses access. */
export function deviceIntentStore(): IntentStore {
  let storage: Storage | undefined;
  try {
    storage = typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    storage = undefined;
  }
  return createIntentStore(storage, thisPage());
}

/**
 * Every unresolved offer response on this device is removed, anyone's (FIX-TECH-OWNER-BIND;
 * OD-W5-12 option A). It undoes nothing on the server.
 */
export function clearOfferIntents(storage: StorageLike | undefined): void {
  if (storage === undefined) return;
  try {
    if (storage.removeItem === undefined) storage.setItem(INTENTS_STORAGE_KEY, '');
    else storage.removeItem(INTENTS_STORAGE_KEY);
  } catch {
    // storage blocked: nothing could have been written either
  }
}

/**
 * The clear runs through the session's own sign-out cleanups, so it runs at every sign-out the
 * session performs. Returns the unregister function.
 */
export function clearOfferIntentsOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return session.onSignOut(() => {
    let target = storage;
    if (target === undefined) {
      try {
        target = typeof window === 'undefined' ? undefined : window.localStorage;
      } catch {
        target = undefined;
      }
    }
    clearOfferIntents(target);
  });
}
