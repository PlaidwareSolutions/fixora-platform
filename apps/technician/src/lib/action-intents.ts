import { createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { IntentStoreOptions } from './job-intents';
import { type Standing, type StorageLike, clearKeptSends, createKeptSends } from './kept-sends';
import { thisPage } from './shown-send';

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
  | { readonly kind: 'blocked' }
  /** The device cannot say now whether one is unresolved: nothing is started. */
  | { readonly kind: 'unreadable' };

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

/** One well-formed entry WITH an owner (any owner), or undefined; never a Wave 4 queued tap. */
function intentOf(item: unknown): ActionIntent | undefined {
  if (!isPlain(item) || isQueuedTap(item)) return undefined;
  if (
    typeof item.subjectId !== 'string' ||
    !known(item.ownerId as OwnerId) ||
    typeof item.action !== 'string' ||
    !ACTIONS.includes(item.action) ||
    !isUuid(item.idempotencyKey) ||
    !isUuid(item.correlationId) ||
    !isPlain(item.payload) ||
    typeof item.createdAt !== 'number'
  ) {
    return undefined;
  }
  return {
    subjectId: item.subjectId,
    ownerId: item.ownerId as string,
    action: item.action as ActionKind,
    idempotencyKey: item.idempotencyKey,
    correlationId: item.correlationId,
    payload: item.payload,
    createdAt: item.createdAt,
  };
}

/** The entries of the earlier builds' single record, as stored; undefined when it cannot be read. */
function recordItems(storage: StorageLike | undefined): readonly unknown[] | undefined {
  if (storage === undefined) return [];
  let raw: string | null;
  try {
    raw = storage.getItem(ACTION_INTENTS_STORAGE_KEY);
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw ?? 'null');
    return isPlain(parsed) && Array.isArray(parsed.intents) ? (parsed.intents as unknown[]) : [];
  } catch {
    return [];
  }
}

const holdsQueuedTap = (storage: StorageLike | undefined): boolean =>
  recordItems(storage)?.some(isQueuedTap) === true;

/**
 * The action of a Wave 4 queued tap stored for this subject, if any (never its key or body). Only that
 * build's single record ever held one.
 */
function queuedTapOf(
  storage: StorageLike | undefined,
  subjectId: string,
): 'en_route' | 'arrived' | 'unreadable' | undefined {
  const items = recordItems(storage);
  if (items === undefined) return 'unreadable';
  for (const item of items) {
    if (
      isQueuedTap(item) &&
      isPlain(item) &&
      item.subjectId === subjectId &&
      (item.action === 'en_route' || item.action === 'arrived')
    )
      return item.action;
  }
  return undefined;
}

export function createActionIntentStore(
  storage: StorageLike | undefined,
  options: IntentStoreOptions = {},
): ActionIntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const kept = createKeptSends<ActionIntent>(
    {
      storageKey: ACTION_INTENTS_STORAGE_KEY,
      list: 'intents',
      parse: intentOf,
      about: (intent) => ({
        owner: intent.ownerId,
        subject: intent.subjectId,
        key: intent.idempotencyKey,
        at: intent.createdAt,
      }),
      maxAgeMs: ACTION_INTENT_MAX_AGE_MS,
    },
    storage,
    options,
  );
  const find = (subjectId: string, ownerId: OwnerId): ActionIntent | undefined => {
    if (!known(ownerId)) return undefined;
    const held = kept.held(subjectId, ownerId);
    return held.kind === 'held' ? held.send : undefined;
  };
  /** A Wave 4 queued tap goes with the next write of any screen; the record is left alone otherwise. */
  const dropQueuedTaps = (): void => {
    if (holdsQueuedTap(storage)) kept.tidy();
  };
  return Object.freeze({
    get(subjectId: string, ownerId: OwnerId) {
      if (known(ownerId)) kept.claim(ownerId);
      return find(subjectId, ownerId);
    },
    peek: find,
    claim(ownerId: OwnerId) {
      if (known(ownerId)) kept.claim(ownerId);
    },
    begin(subjectId: string, ownerId: OwnerId, action: ActionKind, payload: Payload): Begun {
      if (!known(ownerId)) return { kind: 'blocked' };
      const begun = kept.begin(subjectId, ownerId, () => {
        const made = createIntent(generateId);
        return Object.freeze({
          subjectId,
          ownerId,
          action,
          idempotencyKey: made.idempotencyKey,
          correlationId: made.correlationId,
          payload: Object.freeze({ ...payload }),
          createdAt: now(),
        });
      });
      if (begun.kind === 'unreadable') return begun;
      if (begun.kind === 'new') dropQueuedTaps();
      const { send } = begun;
      const same =
        begun.kind === 'new' ||
        (send.action === action && canonical(send.payload) === canonical(payload));
      if (!same) return { kind: 'blocked' };
      kept.takeBack(ownerId, send.idempotencyKey);
      return { kind: 'intent', intent: send };
    },
    dropQueuedTap(subjectId: string): DroppedTap | undefined {
      const queued = queuedTapOf(storage, subjectId);
      if (queued === undefined || queued === 'unreadable') return undefined;
      // the write keeps only what is a send of this build, so every Wave 4 queued tap goes, never sent
      const written = kept.tidy();
      return { action: queued, removed: written && queuedTapOf(storage, subjectId) === undefined };
    },
    resolve(subjectId: string, ownerId: OwnerId, sentKey?: string) {
      if (!known(ownerId)) return;
      const key = sentKey ?? find(subjectId, ownerId)?.idempotencyKey;
      // the answer counts also when another tab removed the send first
      if (key !== undefined) kept.settle(ownerId, key);
      dropQueuedTaps();
    },
    forget(_subjectId: string, ownerId: OwnerId, sentKey: string) {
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
  clearKeptSends(ACTION_INTENTS_STORAGE_KEY, storage, thisPage().kept);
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
