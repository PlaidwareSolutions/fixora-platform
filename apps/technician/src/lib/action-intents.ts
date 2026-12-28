import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { recordLacksKey } from './pending-intents';

/**
 * The in-flight intent of a technician write (FIX-TECH-004 D6; Client Experience Standard sections 14
 * and 20): the one `Idempotency-Key` of a reschedule, a cancel, an availability save, the start
 * or submit of the technician's own profile (FIX-VS-003 section 7.5) or a visit time (FIX-TECH-020), written
 * BEFORE the request is sent and reused on every retry, including after a reload, together with the
 * EXACT payload it was made for (the server replays a key only for the same body). Local and
 * non-authoritative. It holds ids, the action, window instants or a reason code: no name, address,
 * token or answer. Entries are keyed by subject (an appointment id, a technician id, or a profile
 * step and a technician id, or a request id for a visit time). Storage may
 * be unavailable; every access is guarded and the screen works from memory then.
 *
 * Owner-bound (FIX-TECH-OWNER-BIND, the rules of `job-intents.ts`): every entry names its OWNER, the
 * signed-in person as the server names them (`user_id` of `getOrganizationMemberships`). An entry of
 * another person, or with no owner (written before this rule), is never returned, never reused and
 * so never sent, and is deleted when the store is read for an owner. No owner known means nothing is
 * returned and nothing is begun. The store is emptied at every sign-out through the session's own
 * cleanups (`clearActionIntentsOnSignOut`).
 */
export type ActionKind =
  | 'reschedule'
  | 'cancel'
  | 'availability'
  | 'en_route'
  | 'arrived'
  | 'profile_start'
  | 'profile_submit'
  /** FIX-TECH-020: setting the visit time of a job (subject: the request id). */
  | 'schedule';
export type Payload = Readonly<Record<string, unknown>>;

export interface ActionIntent {
  readonly subjectId: string;
  /** The signed-in person who made it, as the server names them. */
  readonly ownerId: string;
  readonly action: ActionKind;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly payload: Payload;
  /** Epoch milliseconds, device clock: the time of the tap. It drops an entry the server has forgotten. */
  readonly createdAt: number;
}

/**
 * FIX-TECH-016 Part 2 (G-TECH-016-3 option A): the Wave 4 build (FIX-TECH-005 D5) kept an en-route
 * or arrival tap made offline with `sent: false` and sent it later. Such an entry is NEVER sent: it is
 * not returned by the store. It stays, through every write, until its own visit is opened, where
 * `dropQueuedTap` deletes it and the person is told (or until the sign-out). An entry with
 * `sent: true` (or without the field) was sent and is an ordinary unresolved send.
 */
export function isQueuedTap(item: unknown): boolean {
  return (
    typeof item === 'object' &&
    item !== null &&
    !Array.isArray(item) &&
    (item as { readonly sent?: unknown }).sent === false
  );
}

export const ACTION_INTENTS_STORAGE_KEY = 'fixora.technician.action-intents.v1';

/** FD-14 statement 8: after 30 days the server forgets an idempotency key, so a stored one is useless. */
export const ACTION_INTENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const ACTIONS: readonly string[] = [
  'reschedule',
  'cancel',
  'availability',
  'en_route',
  'arrived',
  'profile_start',
  'profile_submit',
  'schedule',
];

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The signed-in person as the server names them; `undefined` (or empty) when not known: fail closed. */
export type OwnerId = string | undefined;

const known = (ownerId: OwnerId): ownerId is string =>
  typeof ownerId === 'string' && ownerId !== '';

/** A Wave 4 queued tap found for a subject: its action, and whether the device let it be deleted. */
export interface DroppedTap {
  readonly action: 'en_route' | 'arrived';
  readonly removed: boolean;
}

export type Begun =
  | { readonly kind: 'intent'; readonly intent: ActionIntent }
  /**
   * A DIFFERENT action or payload for this subject is still unresolved, or no owner is known:
   * nothing is started.
   */
  | { readonly kind: 'blocked' };

export interface ActionIntentStore {
  /** The owner's unresolved send for the subject; entries of anyone else are deleted, never returned. */
  get(subjectId: string, ownerId: OwnerId): ActionIntent | undefined;
  /**
   * The owner's stored intent when it is the same action and payload; a new one (persisted at once)
   * when none; else blocked (blocked too when no owner is known: nothing is stored or sent).
   */
  begin(subjectId: string, ownerId: OwnerId, action: ActionKind, payload: Payload): Begun;
  /**
   * Deletes, unsent, a tap the Wave 4 build queued offline for this subject (FIX-TECH-016 Part 2),
   * leaves those of other subjects for when they are opened, and
   * says which and whether the delete was written (review MINOR-3: a refused write leaves it stored,
   * still never returned and never sent); undefined when there is none.
   */
  dropQueuedTap(subjectId: string): DroppedTap | undefined;
  /**
   * Removes the owner's send with this key: it is finished. Another send for the same subject stays:
   * a page that was left goes on with its tries, and its late answer is not the newer send's.
   */
  resolve(subjectId: string, ownerId: OwnerId, idempotencyKey: string): void;
  /** Whether the stored record no longer holds this send: another page or tab got its answer. */
  settledElsewhere(intent: ActionIntent): boolean;
  /**
   * FIX-TECH-017 S-4 (with FIX-TECH-OWNER-BIND): every stored unresolved send of the owner, oldest
   * first (a Wave 4 queued tap is never returned); nothing for an unknown owner. Nothing is written.
   */
  list(ownerId: OwnerId): readonly ActionIntent[];
  /** FIX-TECH-017 S-5: whether any well-formed entry with an owner is stored, whoever's. */
  hasAny(): boolean;
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A stable text of a payload: keys sorted, so the same content compares equal. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${(value as unknown[]).map(canonical).join(',')}]`;
  if (isPlain(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Every well-formed, unexpired entry WITH an owner (any owner); the owner filter is the caller's. */
function readAll(storage: StorageLike | undefined, nowMs: number): ActionIntent[] {
  if (storage === undefined) return [];
  let parsed: unknown;
  try {
    const raw = storage.getItem(ACTION_INTENTS_STORAGE_KEY);
    if (raw === null) return [];
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isPlain(parsed) || parsed.version !== 1 || !Array.isArray(parsed.intents)) return [];
  const kept: ActionIntent[] = [];
  for (const item of parsed.intents as unknown[]) {
    if (!isPlain(item) || isQueuedTap(item)) continue;
    if (
      typeof item.subjectId === 'string' &&
      known(item.ownerId as OwnerId) &&
      typeof item.action === 'string' &&
      ACTIONS.includes(item.action) &&
      isUuid(item.idempotencyKey) &&
      isUuid(item.correlationId) &&
      isPlain(item.payload) &&
      typeof item.createdAt === 'number' &&
      nowMs - item.createdAt <= ACTION_INTENT_MAX_AGE_MS &&
      !kept.some((k) => k.subjectId === item.subjectId)
    ) {
      kept.push({
        subjectId: item.subjectId,
        ownerId: item.ownerId as string,
        action: item.action as ActionKind,
        idempotencyKey: item.idempotencyKey,
        correlationId: item.correlationId,
        payload: item.payload,
        createdAt: item.createdAt,
      });
    }
  }
  return kept;
}

/** A Wave 4 queued tap as it is stored: only its visit and its action are ever read. */
interface QueuedTap {
  readonly subjectId: string;
  readonly action: 'en_route' | 'arrived';
}

/** The Wave 4 queued taps on this device, whichever visit they are for. */
function queuedTaps(storage: StorageLike | undefined): readonly QueuedTap[] {
  if (storage === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(ACTION_INTENTS_STORAGE_KEY) ?? 'null');
    if (!isPlain(parsed) || !Array.isArray(parsed.intents)) return [];
    return (parsed.intents as unknown[]).filter(
      (item): item is QueuedTap & Record<string, unknown> =>
        isQueuedTap(item) &&
        isPlain(item) &&
        typeof item.subjectId === 'string' &&
        (item.action === 'en_route' || item.action === 'arrived'),
    );
  } catch {
    return [];
  }
}

/** The stored text: the queued taps as they were found, then the sends. */
const recordOf = (taps: readonly QueuedTap[], intents: readonly ActionIntent[]): string =>
  JSON.stringify({ version: 1, intents: [...taps, ...intents] });

/** Whether the write was accepted by the device. Queued taps are kept unless `taps` says which. */
function writeAll(
  storage: StorageLike | undefined,
  intents: readonly ActionIntent[],
  taps: readonly QueuedTap[] = queuedTaps(storage),
): boolean {
  if (storage === undefined) return false;
  try {
    storage.setItem(ACTION_INTENTS_STORAGE_KEY, recordOf(taps, intents));
    return true;
  } catch {
    // storage full or blocked: the intent lives in memory only
    return false;
  }
}

export function createActionIntentStore(
  storage: StorageLike | undefined,
  options: { readonly now?: () => number; readonly generateId?: IdGenerator } = {},
): ActionIntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const memory = new Map<string, ActionIntent>();
  /** Keys the device refused to store: their absence from the record says nothing. */
  const unwritten = new Set<string>();
  /** The owner's entries; anything else of the storage (another person, no owner, malformed) is deleted. */
  const ownEntries = (ownerId: string): ActionIntent[] => {
    const own = readAll(storage, now()).filter((i) => i.ownerId === ownerId);
    if (storage !== undefined) {
      let raw: string | null;
      try {
        raw = storage.getItem(ACTION_INTENTS_STORAGE_KEY);
      } catch {
        raw = null;
      }
      // rewrite when anything else was there (another person's entry never stays readable here)
      if (raw !== null && raw !== recordOf(queuedTaps(storage), own)) {
        writeAll(storage, own);
      }
    }
    for (const [key, held] of memory) if (held.ownerId !== ownerId) memory.delete(key);
    return own;
  };
  const find = (subjectId: string, ownerId: OwnerId): ActionIntent | undefined => {
    if (!known(ownerId)) return undefined;
    const stored = ownEntries(ownerId).find((i) => i.subjectId === subjectId);
    if (stored !== undefined) return stored;
    const kept = memory.get(subjectId);
    if (kept !== undefined && now() - kept.createdAt > ACTION_INTENT_MAX_AGE_MS) {
      memory.delete(subjectId);
      return undefined;
    }
    return kept?.ownerId === ownerId ? kept : undefined;
  };
  return Object.freeze({
    get: find,
    begin(subjectId: string, ownerId: OwnerId, action: ActionKind, payload: Payload): Begun {
      if (!known(ownerId)) return { kind: 'blocked' };
      const existing = find(subjectId, ownerId);
      if (existing !== undefined) {
        return existing.action === action && canonical(existing.payload) === canonical(payload)
          ? { kind: 'intent', intent: existing }
          : { kind: 'blocked' };
      }
      const made = createIntent(generateId);
      const intent: ActionIntent = Object.freeze({
        subjectId,
        ownerId,
        action,
        idempotencyKey: made.idempotencyKey,
        correlationId: made.correlationId,
        payload: Object.freeze({ ...payload }),
        createdAt: now(),
      });
      memory.set(subjectId, intent);
      // read-merge-write against what the store holds NOW, so another tab's entry for a different subject survives
      const others = ownEntries(ownerId).filter((i) => i.subjectId !== subjectId);
      if (!writeAll(storage, [...others, intent])) unwritten.add(intent.idempotencyKey);
      return { kind: 'intent', intent };
    },
    dropQueuedTap(subjectId: string): DroppedTap | undefined {
      const taps = queuedTaps(storage);
      const queued = taps.find((tap) => tap.subjectId === subjectId);
      if (queued === undefined) return undefined;
      const others = taps.filter((tap) => tap.subjectId !== subjectId);
      const written = writeAll(storage, readAll(storage, now()), others);
      return {
        action: queued.action,
        removed: written && !queuedTaps(storage).some((tap) => tap.subjectId === subjectId),
      };
    },
    resolve(subjectId: string, ownerId: OwnerId, idempotencyKey: string) {
      if (!known(ownerId)) return;
      const held = memory.get(subjectId);
      if (held?.ownerId === ownerId && held.idempotencyKey === idempotencyKey)
        memory.delete(subjectId);
      writeAll(
        storage,
        ownEntries(ownerId).filter(
          (i) => i.subjectId !== subjectId || i.idempotencyKey !== idempotencyKey,
        ),
      );
    },
    settledElsewhere(intent: ActionIntent) {
      return (
        !unwritten.has(intent.idempotencyKey) &&
        recordLacksKey(storage, ACTION_INTENTS_STORAGE_KEY, intent.idempotencyKey)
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
  });
}

/** The store over this device's `localStorage`, or over nothing when the browser refuses access. */
export function deviceActionIntentStore(): ActionIntentStore {
  let storage: Storage | undefined;
  try {
    storage = typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    storage = undefined;
  }
  return createActionIntentStore(storage);
}

/**
 * Every unresolved send on this device is removed, anyone's (FIX-TECH-OWNER-BIND; OD-W5-12 option A:
 * local job data clears on sign-out). It undoes nothing on the server.
 */
export function clearActionIntents(storage: StorageLike | undefined): void {
  if (storage === undefined) return;
  try {
    if (storage.removeItem === undefined) storage.setItem(ACTION_INTENTS_STORAGE_KEY, '');
    else storage.removeItem(ACTION_INTENTS_STORAGE_KEY);
  } catch {
    // storage blocked: nothing could have been written either
  }
}

/**
 * The clear runs through the session's own sign-out cleanups, so it runs at every sign-out the
 * session performs (the button, and a different person signing in over an expired session).
 * Returns the unregister function.
 */
export function clearActionIntentsOnSignOut(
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
    clearActionIntents(target);
  });
}
