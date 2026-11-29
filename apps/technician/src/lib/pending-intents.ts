import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';

/**
 * The in-flight intent of an offer response (FIX-TECH-003 D6; Client Experience Standard sections
 * 14 and 20): the one `Idempotency-Key` of an accept or decline, written BEFORE the request is sent
 * and reused on every retry, including after a reload. Local and non-authoritative: it only lets the
 * client resend the same key, so the server returns the prior result instead of running twice.
 * It holds the offer id, the action, the key, the correlation id and the creation time: no name,
 * address, token or answer. Entries are keyed by offer, not by user (known limitation: on a shared
 * device a stale entry for another person's offer waits for the 30-day drop; that person's request
 * is refused by the server, never resent here). Storage may be unavailable; every access is guarded and the screen
 * works from memory then.
 */

export type OfferAction = 'accept' | 'decline';

export interface PendingIntent {
  readonly offerId: string;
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
}

export interface IntentStore {
  /** The unresolved intent for an offer, if any. */
  get(offerId: string): PendingIntent | undefined;
  /**
   * The intent to send for this offer and action: the stored one when it is the same action, a new
   * one (persisted at once) otherwise. `undefined` when a DIFFERENT action is still unresolved.
   */
  begin(offerId: string, action: OfferAction): PendingIntent | undefined;
  /** Removes the intent: the server answered definitively. */
  resolve(offerId: string): void;
  /** FIX-TECH-017 S-4: every stored unresolved offer response, oldest first. Nothing is written. */
  list(): readonly PendingIntent[];
}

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
      (e.action === 'accept' || e.action === 'decline') &&
      isUuid(e.idempotencyKey) &&
      isUuid(e.correlationId) &&
      typeof e.createdAt === 'number' &&
      nowMs - e.createdAt <= INTENT_MAX_AGE_MS &&
      !kept.some((k) => k.offerId === e.offerId)
    ) {
      kept.push({
        offerId: e.offerId,
        action: e.action,
        idempotencyKey: e.idempotencyKey,
        correlationId: e.correlationId,
        createdAt: e.createdAt,
      });
    }
  }
  return kept;
}

function writeAll(storage: StorageLike | undefined, intents: readonly PendingIntent[]): void {
  if (storage === undefined) return;
  try {
    storage.setItem(INTENTS_STORAGE_KEY, JSON.stringify({ version: 1, intents }));
  } catch {
    // storage full or blocked: the intent lives in memory only
  }
}

export function createIntentStore(
  storage: StorageLike | undefined,
  options: { readonly now?: () => number; readonly generateId?: IdGenerator } = {},
): IntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  // the memory copy keeps the intent when storage refuses to hold it
  const memory = new Map<string, PendingIntent>();
  const find = (offerId: string): PendingIntent | undefined => {
    const stored = readAll(storage, now()).find((i) => i.offerId === offerId);
    if (stored !== undefined) return stored;
    const kept = memory.get(offerId);
    // the memory copy ages like a stored one (the server forgets the key at 30 days either way)
    if (kept !== undefined && now() - kept.createdAt > INTENT_MAX_AGE_MS) {
      memory.delete(offerId);
      return undefined;
    }
    return kept;
  };
  return Object.freeze({
    get: find,
    begin(offerId: string, action: OfferAction) {
      const existing = find(offerId);
      if (existing !== undefined) return existing.action === action ? existing : undefined;
      const made = createIntent(generateId);
      const intent: PendingIntent = Object.freeze({
        offerId,
        action,
        idempotencyKey: made.idempotencyKey,
        correlationId: made.correlationId,
        createdAt: now(),
      });
      memory.set(offerId, intent);
      // read-merge-write against what the store holds NOW, so another tab's entry for a different offer survives
      writeAll(storage, [...readAll(storage, now()).filter((i) => i.offerId !== offerId), intent]);
      return intent;
    },
    resolve(offerId: string) {
      memory.delete(offerId);
      writeAll(
        storage,
        readAll(storage, now()).filter((i) => i.offerId !== offerId),
      );
    },
    list() {
      return Object.freeze(readAll(storage, now()).sort((a, b) => a.createdAt - b.createdAt));
    },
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
  return createIntentStore(storage);
}
