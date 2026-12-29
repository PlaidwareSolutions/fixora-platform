import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { canonical } from './action-intents';
import { createSendMemory, madeSince, storageHolds } from './shown-send';

/**
 * The persisted, owner-bound store of a job's ONE unresolved send (FIX-TECH-007 D-6, generalised by
 * FIX-TECH-008 D-6 so the scope screen reuses it rather than copying it; Client Experience Standard
 * sections 14 and 20): the one `Idempotency-Key` of a technician command and the EXACT body it was
 * made for, written BEFORE the request is sent and reused on every retry, after a reload and in a
 * second tab (the server replays a key only for the same body, so nothing is done twice). Local and
 * non-authoritative: the server's records are the truth. Each kind of store (`JobIntentKind`) has its
 * own storage key, its own actions and its own body parser; the rules are the same for every kind:
 * - every entry names its OWNER, the signed-in person as the server names them (FIX-TECH-007 review
 *   M1); an entry of another person, or with no owner, is never returned and is deleted when read;
 * - it is emptied at every sign-out through the session's own cleanups (`onSignOut`; OD-W5-12
 *   option A: local job data clears on sign-out);
 * - an entry is removed once the server has answered definitively, or when the person forgets it,
 *   and only when its key is the one that was answered (another tab's newer send survives);
 * - 30 days is an ENGINEERING upper bound, not a device retention window: the server forgets an
 *   idempotency key after 30 days (FD-14 statement 8), so an older entry is useless and is dropped.
 *   The device retention window itself stays the founder's (OD-W5-12, FD-14 F-4).
 * It is never a queue (OD-W5-12): a stored send is never resent by itself, only by the person's tap.
 * One entry per job (subject: the request id of the screen). Storage may be unavailable; every access
 * is guarded.
 */

/** The server's idempotency-key lifetime (FD-14 statement 8): an engineering upper bound, see above. */
export const JOB_INTENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface JobIntent<Action extends string, Body> {
  /** The request id of the job (the screen's key). */
  readonly subjectId: string;
  /** The signed-in person who made it, as the server names them. */
  readonly ownerId: string;
  /** The work order the body is for. */
  readonly workOrderId: string;
  readonly action: Action;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly body: Body;
  /** Epoch milliseconds, device clock: only to drop an entry the server has forgotten. */
  readonly createdAt: number;
}

/** What one kind of store holds: its storage key and how a stored body of each action is read back. */
export interface JobIntentKind<Body> {
  readonly storageKey: string;
  /** The body as stored for `action`, or undefined when either is not one this kind sends. */
  readonly parseBody: (value: unknown, action: unknown) => Body | undefined;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type JobBegun<Action extends string, Body> =
  | { readonly kind: 'intent'; readonly intent: JobIntent<Action, Body> }
  /** A DIFFERENT send for this job is still unresolved: nothing is started. */
  | { readonly kind: 'blocked' };

export interface JobIntentStore<Action extends string, Body> {
  /**
   * For a screen being loaded, right after the server named the person: the owner's unresolved send
   * for the job; entries of anyone else are deleted, never returned.
   */
  get(subjectId: string, ownerId: string): JobIntent<Action, Body> | undefined;
  /**
   * For a button or a send: the same, but nothing of anyone else is deleted. The screen may be an old
   * one, and somebody else signed in in another tab by now.
   */
  peek(subjectId: string, ownerId: string): JobIntent<Action, Body> | undefined;
  /** The stored intent when it is the same work order, action and body; a new one (persisted at once) when none; else blocked. */
  begin(
    subjectId: string,
    ownerId: string,
    workOrderId: string,
    action: Action,
    body: Body,
  ): JobBegun<Action, Body>;
  /** Removes the job's intent only if its key is `idempotencyKey` (the one answered or forgotten). */
  resolve(subjectId: string, idempotencyKey: string): void;
  /**
   * The person forgets the send. False when the device refused the removal, or cannot say whether it
   * still holds it: it is still kept then, and still shown.
   */
  forget(subjectId: string, idempotencyKey: string): boolean;
  /**
   * FIX-TECH-017 S-4: every stored unresolved send of the owner, oldest first. Read only (second
   * review MINOR-1): unlike `get`, it writes nothing, so another person's entry is not returned and is
   * not deleted by it either (it goes at sign-out, or when the signed-in person's `get` reads the
   * job and finds an entry that is not theirs, which `get` deletes).
   */
  list(ownerId: string): readonly JobIntent<Action, Body>[];
  /** FIX-TECH-017 S-5: whether the storage holds any well-formed entry, whoever's (nothing returned). */
  hasAny(): boolean;
  /**
   * Whether this device still holds the send with this key, whoever's; undefined when its storage
   * cannot be read. A forgotten send is said to be gone only when this says false.
   */
  holds(sendKey: string): boolean | undefined;
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every well-formed, unexpired entry as stored (any owner); the owner filter is the caller's. */
function readAll<Action extends string, Body>(
  kind: JobIntentKind<Body>,
  storage: StorageLike | undefined,
  nowMs: number,
): JobIntent<Action, Body>[] {
  if (storage === undefined) return [];
  let parsed: unknown;
  try {
    const raw = storage.getItem(kind.storageKey);
    if (raw === null) return [];
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isPlain(parsed) || parsed.version !== 1 || !Array.isArray(parsed.intents)) return [];
  const kept: JobIntent<Action, Body>[] = [];
  for (const item of parsed.intents as unknown[]) {
    if (!isPlain(item)) continue;
    const body = kind.parseBody(item.body, item.action);
    if (
      body !== undefined &&
      isUuid(item.subjectId) &&
      typeof item.ownerId === 'string' &&
      item.ownerId !== '' &&
      isUuid(item.workOrderId) &&
      isUuid(item.idempotencyKey) &&
      isUuid(item.correlationId) &&
      typeof item.createdAt === 'number' &&
      nowMs - item.createdAt <= JOB_INTENT_MAX_AGE_MS &&
      !kept.some((k) => k.subjectId === item.subjectId && k.ownerId === item.ownerId)
    ) {
      kept.push(
        Object.freeze({
          subjectId: item.subjectId,
          ownerId: item.ownerId,
          workOrderId: item.workOrderId,
          action: item.action as Action,
          idempotencyKey: item.idempotencyKey,
          correlationId: item.correlationId,
          body,
          createdAt: item.createdAt,
        }),
      );
    }
  }
  return kept;
}

/** Whether the write was accepted by the device. */
function writeAll<Action extends string, Body>(
  kind: JobIntentKind<Body>,
  storage: StorageLike | undefined,
  intents: readonly JobIntent<Action, Body>[],
): boolean {
  if (storage === undefined) return false;
  try {
    storage.setItem(kind.storageKey, JSON.stringify({ version: 1, intents }));
    return true;
  } catch {
    // storage full or blocked: the intent lives in memory only
    return false;
  }
}

export function createJobIntentStore<Action extends string, Body>(
  kind: JobIntentKind<Body>,
  storage: StorageLike | undefined,
  options: {
    readonly now?: () => number;
    readonly generateId?: IdGenerator;
    /** When the page was opened or last signed in to; unset, everything of another person is removed on a load. */
    readonly openedAt?: number;
    /** The keys of the sends the page itself made or showed, shared by its stores. */
    readonly sends?: Set<string>;
  } = {},
): JobIntentStore<Action, Body> {
  type Intent = JobIntent<Action, Body>;
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const holds = (sendKey: string): boolean | undefined =>
    storageHolds(storage, kind.storageKey, sendKey);
  const memory = createSendMemory<Intent>(holds, options.sends);
  /**
   * For a screen being loaded, right after the server named the person. Of what is not theirs, deleted
   * is: what was on the device before this page was opened or signed in to (another person, no owner,
   * malformed), and what this page itself made or showed for the person before. What somebody else sent since, in
   * another tab, stays: it is still needed there. Never for a button or a send.
   */
  const claim = (ownerId: string): void => {
    if (storage !== undefined) {
      const kept = readAll<Action, Body>(kind, storage, now()).filter(
        (i) =>
          i.ownerId === ownerId ||
          (madeSince(options.openedAt, i.createdAt, now()) && !memory.knows(i.idempotencyKey)),
      );
      let raw: string | null;
      try {
        raw = storage.getItem(kind.storageKey);
      } catch {
        raw = null;
      }
      // rewrite when anything else was there (another person's text never stays readable here)
      if (raw !== null && raw !== JSON.stringify({ version: 1, intents: kept }))
        writeAll(kind, storage, kept);
    }
    memory.deleteWhere((held) => held.ownerId !== ownerId);
  };
  const find = (subjectId: string, ownerId: string): Intent | undefined => {
    const stored = readAll<Action, Body>(kind, storage, now()).find(
      (i) => i.subjectId === subjectId && i.ownerId === ownerId,
    );
    if (stored !== undefined) {
      memory.note(subjectId, stored);
      return stored;
    }
    const kept = memory.get(subjectId);
    if (kept !== undefined && now() - kept.createdAt > JOB_INTENT_MAX_AGE_MS) {
      memory.delete(subjectId);
      return undefined;
    }
    return kept?.ownerId === ownerId ? kept : undefined;
  };
  const resolve = (subjectId: string, idempotencyKey: string): void => {
    if (memory.get(subjectId)?.idempotencyKey === idempotencyKey) memory.delete(subjectId);
    const all = readAll<Action, Body>(kind, storage, now());
    if (all.some((i) => i.subjectId === subjectId && i.idempotencyKey === idempotencyKey)) {
      writeAll(
        kind,
        storage,
        all.filter((i) => !(i.subjectId === subjectId && i.idempotencyKey === idempotencyKey)),
      );
    }
  };
  return Object.freeze({
    get(subjectId: string, ownerId: string) {
      claim(ownerId);
      return find(subjectId, ownerId);
    },
    peek: find,
    begin(
      subjectId: string,
      ownerId: string,
      workOrderId: string,
      action: Action,
      body: Body,
    ): JobBegun<Action, Body> {
      const existing = find(subjectId, ownerId);
      if (existing !== undefined) {
        return existing.workOrderId === workOrderId &&
          existing.action === action &&
          canonical(existing.body) === canonical(body)
          ? { kind: 'intent', intent: existing }
          : { kind: 'blocked' };
      }
      const made = createIntent(generateId);
      const intent: Intent = Object.freeze({
        subjectId,
        ownerId,
        workOrderId,
        action,
        idempotencyKey: made.idempotencyKey,
        correlationId: made.correlationId,
        body: Object.freeze({ ...body }),
        createdAt: now(),
      });
      // read-merge-write against what the store holds NOW, so another tab's entry for another job, and
      // another person's, survives
      const written = writeAll(kind, storage, [
        ...readAll<Action, Body>(kind, storage, now()).filter(
          (i) => !(i.subjectId === subjectId && i.ownerId === ownerId),
        ),
        intent,
      ]);
      memory.keep(subjectId, intent, written);
      return { kind: 'intent', intent };
    },
    resolve,
    forget(subjectId: string, idempotencyKey: string) {
      if (memory.unsure(subjectId, idempotencyKey)) return false;
      resolve(subjectId, idempotencyKey);
      return holds(idempotencyKey) !== true;
    },
    list(ownerId: string) {
      return Object.freeze(
        readAll<Action, Body>(kind, storage, now())
          .filter((i) => i.ownerId === ownerId)
          .sort((a, b) => a.createdAt - b.createdAt),
      );
    },
    hasAny() {
      return readAll<Action, Body>(kind, storage, now()).length > 0;
    },
    holds,
  });
}

/** This device's `localStorage`, or nothing when the browser refuses access. */
export function deviceStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * OD-W5-12 option A: every unresolved send of one kind on this device is removed (its text
 * included). It undoes nothing on the server: what Fixora already recorded stays recorded.
 */
export function clearJobIntents(storageKey: string, storage: StorageLike | undefined): void {
  if (storage === undefined) return;
  try {
    if (storage.removeItem === undefined) storage.setItem(storageKey, '');
    else storage.removeItem(storageKey);
  } catch {
    // storage blocked: nothing could have been written either
  }
}

/**
 * The clear runs through the session's own sign-out cleanups, so it runs at every sign-out the
 * session performs (the button, and a different person signing in over an expired session), not
 * only from one button. Returns the unregister function.
 */
export function clearJobIntentsOnSignOut(
  storageKey: string,
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return session.onSignOut(() => {
    clearJobIntents(storageKey, storage ?? deviceStorage());
  });
}

/** A stored `expected_version`, or undefined. */
export function storedVersion(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

export { isPlain as isPlainRecord };
