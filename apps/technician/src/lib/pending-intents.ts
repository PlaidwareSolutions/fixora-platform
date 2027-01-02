import { createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { IntentStoreOptions } from './job-intents';
import { type Standing, type StorageLike, clearKeptSends, createKeptSends } from './kept-sends';
import { thisPage } from './shown-send';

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
   * when no owner is known, or when the device cannot say now whether one is (`canRead`): nothing is
   * stored or sent.
   */
  begin(offerId: string, ownerId: OwnerId, action: OfferAction): PendingIntent | undefined;
  /**
   * Removes the owner's intent: the server answered definitively.
   * With the key of the send that was answered or forgotten, only that send goes: a newer one for the
   * same subject, and anyone else's, stay.
   */
  resolve(offerId: string, ownerId: OwnerId, sentKey?: string): void;
  /**
   * The person forgets the send. False when the device refused the removal, or cannot say whether it
   * still holds it: it is still kept then, and still shown.
   */
  forget(offerId: string, ownerId: OwnerId, sentKey: string): boolean;
  /** FIX-TECH-017 S-4: the owner's stored offer responses, oldest first; nothing for an unknown owner. Nothing is written. */
  list(ownerId: OwnerId): readonly PendingIntent[];
  /** FIX-TECH-017 S-5: whether any well-formed entry with an owner is stored, whoever's. */
  hasAny(): boolean;
  /**
   * Whether this send may go out, and what the screen says when it may not (`Standing`). Asked right
   * before every attempt.
   */
  standing(ownerId: OwnerId, sendKey: string): Standing;
  /** The person's tap to send it again: an earlier wish to forget it is over (`KeptSends.takeBack`). */
  takeBack(ownerId: OwnerId, key: string): void;
  /** False while the device cannot say what it keeps: an empty answer then means nothing. */
  canRead(): boolean;
  /**
   * Whether this device still holds the send with this key, whoever's; undefined when its storage
   * cannot be read.
   */
  holds(sendKey: string): boolean | undefined;
}

/** One well-formed entry WITH an owner (any owner), or undefined. */
function intentOf(item: unknown): PendingIntent | undefined {
  if (typeof item !== 'object' || item === null) return undefined;
  const e = item as Record<string, unknown>;
  if (
    typeof e.offerId !== 'string' ||
    !known(e.ownerId as OwnerId) ||
    (e.action !== 'accept' && e.action !== 'decline') ||
    !isUuid(e.idempotencyKey) ||
    !isUuid(e.correlationId) ||
    typeof e.createdAt !== 'number'
  ) {
    return undefined;
  }
  return {
    offerId: e.offerId,
    ownerId: e.ownerId as string,
    action: e.action,
    idempotencyKey: e.idempotencyKey,
    correlationId: e.correlationId,
    createdAt: e.createdAt,
  };
}

export function createIntentStore(
  storage: StorageLike | undefined,
  options: IntentStoreOptions = {},
): IntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const kept = createKeptSends<PendingIntent>(
    {
      storageKey: INTENTS_STORAGE_KEY,
      list: 'intents',
      parse: intentOf,
      about: (intent) => ({
        owner: intent.ownerId,
        subject: intent.offerId,
        key: intent.idempotencyKey,
        at: intent.createdAt,
      }),
      maxAgeMs: INTENT_MAX_AGE_MS,
    },
    storage,
    options,
  );
  const find = (offerId: string, ownerId: OwnerId): PendingIntent | undefined => {
    if (!known(ownerId)) return undefined;
    const held = kept.held(offerId, ownerId);
    return held.kind === 'held' ? held.send : undefined;
  };
  return Object.freeze({
    get(offerId: string, ownerId: OwnerId) {
      if (known(ownerId)) kept.claim(ownerId);
      return find(offerId, ownerId);
    },
    peek: find,
    begin(offerId: string, ownerId: OwnerId, action: OfferAction) {
      if (!known(ownerId)) return undefined;
      const begun = kept.begin(offerId, ownerId, () => {
        const made = createIntent(generateId);
        return Object.freeze({
          offerId,
          ownerId,
          action,
          idempotencyKey: made.idempotencyKey,
          correlationId: made.correlationId,
          createdAt: now(),
        });
      });
      if (begun.kind === 'unreadable' || begun.send.action !== action) return undefined;
      kept.takeBack(ownerId, begun.send.idempotencyKey);
      return begun.send;
    },
    resolve(offerId: string, ownerId: OwnerId, sentKey?: string) {
      if (!known(ownerId)) return;
      const key = sentKey ?? find(offerId, ownerId)?.idempotencyKey;
      // the answer counts also when another tab removed the send first
      if (key !== undefined) kept.settle(ownerId, key);
    },
    forget(_offerId: string, ownerId: OwnerId, sentKey: string) {
      return known(ownerId) && kept.forget(ownerId, sentKey);
    },
    list(ownerId: OwnerId) {
      return Object.freeze(known(ownerId) ? kept.list(ownerId) : []);
    },
    hasAny: kept.hasAny,
    standing(ownerId: OwnerId, sendKey: string) {
      return known(ownerId) ? kept.standing(ownerId, sendKey) : 'gone';
    },
    takeBack(ownerId: OwnerId, key: string) {
      if (known(ownerId)) kept.takeBack(ownerId, key);
    },
    canRead: kept.canRead,
    holds: kept.holds,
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
  clearKeptSends(INTENTS_STORAGE_KEY, storage, thisPage().kept);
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
