import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { createSendMemory, madeSince, storageHolds, thisPage } from './shown-send';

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
 * not returned by the store, every write leaves it out, and `dropQueuedTap` deletes it. An entry with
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
  /**
   * For a screen being loaded, right after the server named the person: the owner's unresolved send
   * for the subject; entries of anyone else are deleted, never returned.
   */
  get(subjectId: string, ownerId: OwnerId): ActionIntent | undefined;
  /**
   * For a button or a send: the same, but nothing of anyone else is deleted. The screen may be an old
   * one, and somebody else signed in in another tab by now.
   */
  peek(subjectId: string, ownerId: OwnerId): ActionIntent | undefined;
  /** What `get` deletes, for a screen that is loaded and shows no stored send. */
  claim(ownerId: OwnerId): void;
  /**
   * The owner's stored intent when it is the same action and payload; a new one (persisted at once)
   * when none; else blocked (blocked too when no owner is known: nothing is stored or sent).
   */
  begin(subjectId: string, ownerId: OwnerId, action: ActionKind, payload: Payload): Begun;
  /**
   * Deletes, unsent, a tap the Wave 4 build queued offline for this subject (FIX-TECH-016 Part 2) and
   * says which and whether the delete was written (review MINOR-3: a refused write leaves it stored,
   * still never returned and never sent); undefined when there is none.
   */
  dropQueuedTap(subjectId: string): DroppedTap | undefined;
  /**
   * Removes the owner's intent for the subject: the server answered definitively.
   * With the key of the send that was answered or forgotten, only that send goes: a newer one for the
   * same subject, and anyone else's, stay.
   */
  resolve(subjectId: string, ownerId: OwnerId, sentKey?: string): void;
  /**
   * The person forgets the send. False when the device refused the removal, or cannot say whether it
   * still holds it: it is still kept then, and still shown.
   */
  forget(subjectId: string, ownerId: OwnerId, sentKey: string): boolean;
  /**
   * FIX-TECH-017 S-4 (with FIX-TECH-OWNER-BIND): every stored unresolved send of the owner, oldest
   * first (a Wave 4 queued tap is never returned); nothing for an unknown owner. Nothing is written.
   */
  list(ownerId: OwnerId): readonly ActionIntent[];
  /** FIX-TECH-017 S-5: whether any well-formed entry with an owner is stored, whoever's. */
  hasAny(): boolean;
  /**
   * Whether this device still holds the send with this key, whoever's; undefined when its storage
   * cannot be read. A forgotten send is said to be gone only when this says false.
   */
  holds(sendKey: string): boolean | undefined;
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
      !kept.some((k) => k.subjectId === item.subjectId && k.ownerId === item.ownerId)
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

/** The action of a Wave 4 queued tap stored for this subject, if any (never its key or body). */
function queuedTapOf(
  storage: StorageLike | undefined,
  subjectId: string,
): 'en_route' | 'arrived' | undefined {
  if (storage === undefined) return undefined;
  try {
    const raw = storage.getItem(ACTION_INTENTS_STORAGE_KEY);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlain(parsed) || !Array.isArray(parsed.intents)) return undefined;
    for (const item of parsed.intents as unknown[]) {
      if (
        isQueuedTap(item) &&
        isPlain(item) &&
        item.subjectId === subjectId &&
        (item.action === 'en_route' || item.action === 'arrived')
      )
        return item.action;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Whether the write was accepted by the device. */
function writeAll(storage: StorageLike | undefined, intents: readonly ActionIntent[]): boolean {
  if (storage === undefined) return false;
  try {
    storage.setItem(ACTION_INTENTS_STORAGE_KEY, JSON.stringify({ version: 1, intents }));
    return true;
  } catch {
    // storage full or blocked: the intent lives in memory only
    return false;
  }
}

export function createActionIntentStore(
  storage: StorageLike | undefined,
  options: {
    readonly now?: () => number;
    readonly generateId?: IdGenerator;
    /** When the page was opened or last signed in to; unset, everything of another person is removed on a load. */
    readonly openedAt?: number;
    /** The keys of the sends the page itself made or showed, shared by its stores. */
    readonly sends?: Set<string>;
  } = {},
): ActionIntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const holds = (sendKey: string): boolean | undefined =>
    storageHolds(storage, ACTION_INTENTS_STORAGE_KEY, sendKey);
  const memory = createSendMemory<ActionIntent>(holds, options.sends);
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
        raw = storage.getItem(ACTION_INTENTS_STORAGE_KEY);
      } catch {
        raw = null;
      }
      // rewrite when anything else was there (another person's text never stays readable here)
      if (raw !== null && raw !== JSON.stringify({ version: 1, intents: kept }))
        writeAll(storage, kept);
    }
    memory.deleteWhere((held) => held.ownerId !== ownerId);
  };
  const find = (subjectId: string, ownerId: OwnerId): ActionIntent | undefined => {
    if (!known(ownerId)) return undefined;
    const stored = readAll(storage, now()).find(
      (i) => i.subjectId === subjectId && i.ownerId === ownerId,
    );
    if (stored !== undefined) {
      memory.note(subjectId, stored);
      return stored;
    }
    const kept = memory.get(subjectId);
    if (kept !== undefined && now() - kept.createdAt > ACTION_INTENT_MAX_AGE_MS) {
      memory.delete(subjectId);
      return undefined;
    }
    return kept?.ownerId === ownerId ? kept : undefined;
  };
  const resolve = (subjectId: string, ownerId: OwnerId, sentKey?: string): void => {
    if (!known(ownerId)) return;
    if (sentKey !== undefined) {
      const sent = (i: { readonly subjectId: string; readonly idempotencyKey: string }): boolean =>
        i.subjectId === subjectId && i.idempotencyKey === sentKey;
      const held = memory.get(subjectId);
      if (held !== undefined && sent(held)) memory.delete(subjectId);
      const all = readAll(storage, now());
      if (all.some(sent))
        writeAll(
          storage,
          all.filter((i) => !sent(i)),
        );
      return;
    }
    const held = memory.get(subjectId);
    if (held?.ownerId === ownerId) {
      memory.delete(subjectId);
    }
    writeAll(
      storage,
      readAll(storage, now()).filter((i) => !(i.subjectId === subjectId && i.ownerId === ownerId)),
    );
  };
  return Object.freeze({
    get(subjectId: string, ownerId: OwnerId) {
      if (known(ownerId)) claim(ownerId);
      return find(subjectId, ownerId);
    },
    peek: find,
    claim(ownerId: OwnerId) {
      if (known(ownerId)) claim(ownerId);
    },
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
      // read-merge-write against what the store holds NOW, so another tab's entry for a
      // different subject, and another person's, survives
      const written = writeAll(storage, [
        ...readAll(storage, now()).filter(
          (i) => !(i.subjectId === subjectId && i.ownerId === ownerId),
        ),
        intent,
      ]);
      memory.keep(subjectId, intent, written);
      return { kind: 'intent', intent };
    },
    dropQueuedTap(subjectId: string): DroppedTap | undefined {
      const queued = queuedTapOf(storage, subjectId);
      if (queued === undefined) return undefined;
      // the write keeps only what readAll returns, so every Wave 4 queued tap goes, never sent
      const written = writeAll(storage, readAll(storage, now()));
      return { action: queued, removed: written && queuedTapOf(storage, subjectId) === undefined };
    },
    resolve,
    forget(subjectId: string, ownerId: OwnerId, sentKey: string) {
      if (memory.unsure(subjectId, sentKey)) return false;
      resolve(subjectId, ownerId, sentKey);
      return holds(sentKey) !== true;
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
export function deviceActionIntentStore(): ActionIntentStore {
  let storage: Storage | undefined;
  try {
    storage = typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    storage = undefined;
  }
  return createActionIntentStore(storage, thisPage());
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
