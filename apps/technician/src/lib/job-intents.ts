import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { canonical } from './action-intents';
import {
  type Held,
  type KeptSends,
  type Standing,
  type StorageLike,
  type Unaccounted,
  clearKeptSends,
  createKeptSends,
} from './kept-sends';
import { type PageSends, thisPage } from './shown-send';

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
 * is guarded. How a send is kept, and what may be done while the device cannot be read, is one
 * implementation for every store: `kept-sends.ts`.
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

export type { StorageLike };

export type JobBegun<Action extends string, Body> =
  | { readonly kind: 'intent'; readonly intent: JobIntent<Action, Body> }
  /** A DIFFERENT send for this job is still unresolved: nothing is started. */
  | { readonly kind: 'blocked' }
  /** The device cannot say now whether one is unresolved: nothing is started. */
  | { readonly kind: 'unreadable' };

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
  /** `peek`, saying too when the device cannot tell (`unreadable`): then there may be one. */
  held(subjectId: string, ownerId: string): Held<JobIntent<Action, Body>>;
  /** The stored intent when it is the same work order, action and body; a new one (persisted at once) when none; else blocked. */
  begin(
    subjectId: string,
    ownerId: string,
    workOrderId: string,
    action: Action,
    body: Body,
  ): JobBegun<Action, Body>;
  /**
   * Removes the job's intent only if its key is `idempotencyKey` (the one answered). With its owner,
   * only theirs.
   */
  resolve(subjectId: string, idempotencyKey: string, ownerId?: string): void;
  /**
   * The person forgets the send. False when the device refused the removal, or cannot say whether it
   * still holds it: it is still kept then, and still shown.
   */
  forget(subjectId: string, idempotencyKey: string, ownerId?: string): boolean;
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
   * Whether this send may go out, and what the screen says when it may not (`Standing`). Asked right
   * before every attempt.
   */
  standing(ownerId: string, sendKey: string): Standing;
  /**
   * The owner's earlier sends for the job that are not kept any more, and whose end this page does not
   * know (`KeptSends.unaccounted`): asked before a new send is made.
   */
  unaccounted(subjectId: string, ownerId: string): readonly Unaccounted<JobIntent<Action, Body>>[];
  /** The page said that this one is not there. */
  toldMissing(ownerId: string, key: string): void;
  /** The person decided, with that said, to make a new one all the same. */
  leaveBehind(ownerId: string, key: string): void;
  /** The person's tap to send it again: an earlier wish to forget it is over (`KeptSends.takeBack`). */
  takeBack(ownerId: string, key: string): void;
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

/** One stored entry as read back (any owner), or undefined when it is not well formed. */
function intentOf<Action extends string, Body>(
  kind: JobIntentKind<Body>,
  item: unknown,
): JobIntent<Action, Body> | undefined {
  if (!isPlain(item)) return undefined;
  const body = kind.parseBody(item.body, item.action);
  if (
    body === undefined ||
    !isUuid(item.subjectId) ||
    typeof item.ownerId !== 'string' ||
    item.ownerId === '' ||
    !isUuid(item.workOrderId) ||
    !isUuid(item.idempotencyKey) ||
    !isUuid(item.correlationId) ||
    typeof item.createdAt !== 'number'
  ) {
    return undefined;
  }
  return Object.freeze({
    subjectId: item.subjectId,
    ownerId: item.ownerId,
    workOrderId: item.workOrderId,
    action: item.action as Action,
    idempotencyKey: item.idempotencyKey,
    correlationId: item.correlationId,
    body,
    createdAt: item.createdAt,
  });
}

/** What every store of unresolved sends takes, whichever kind it is. */
export interface IntentStoreOptions {
  readonly now?: () => number;
  readonly generateId?: IdGenerator;
  /** When the page was opened or last signed in to; unset, everything of another person is removed on a load. */
  readonly openedAt?: number;
  /** The keys of the sends the page itself made or showed, shared by its stores. */
  readonly sends?: Set<string>;
  /** What the page keeps in memory of its sends, shared by its stores. */
  readonly kept?: PageSends;
}

export function createJobIntentStore<Action extends string, Body>(
  kind: JobIntentKind<Body>,
  storage: StorageLike | undefined,
  options: IntentStoreOptions = {},
): JobIntentStore<Action, Body> {
  type Intent = JobIntent<Action, Body>;
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const kept: KeptSends<Intent> = createKeptSends<Intent>(
    {
      storageKey: kind.storageKey,
      list: 'intents',
      parse: (item) => intentOf<Action, Body>(kind, item),
      about: (intent) => ({
        owner: intent.ownerId,
        subject: intent.subjectId,
        key: intent.idempotencyKey,
        at: intent.createdAt,
      }),
      maxAgeMs: JOB_INTENT_MAX_AGE_MS,
    },
    storage,
    options,
  );
  const find = (subjectId: string, ownerId: string): Intent | undefined => {
    const held = kept.held(subjectId, ownerId);
    return held.kind === 'held' ? held.send : undefined;
  };
  /** Whose sends of this job carry the key. */
  const owners = (subjectId: string, key: string, ownerId?: string): string[] =>
    kept
      .withKey(key)
      .filter((f) => f.subject === subjectId && (ownerId === undefined || f.owner === ownerId))
      .map((f) => f.owner);
  return Object.freeze({
    get(subjectId: string, ownerId: string) {
      kept.claim(ownerId);
      return find(subjectId, ownerId);
    },
    peek: find,
    held: kept.held,
    begin(
      subjectId: string,
      ownerId: string,
      workOrderId: string,
      action: Action,
      body: Body,
    ): JobBegun<Action, Body> {
      const begun = kept.begin(subjectId, ownerId, () => {
        const made = createIntent(generateId);
        return Object.freeze({
          subjectId,
          ownerId,
          workOrderId,
          action,
          idempotencyKey: made.idempotencyKey,
          correlationId: made.correlationId,
          body: Object.freeze({ ...body }),
          createdAt: now(),
        });
      });
      if (begun.kind === 'unreadable') return begun;
      const { send } = begun;
      const same =
        begun.kind === 'new' ||
        (send.workOrderId === workOrderId &&
          send.action === action &&
          canonical(send.body) === canonical(body));
      if (!same) return { kind: 'blocked' };
      kept.takeBack(ownerId, send.idempotencyKey);
      return { kind: 'intent', intent: send };
    },
    resolve(subjectId: string, idempotencyKey: string, ownerId?: string) {
      // the answer counts also when another tab removed the send first
      if (ownerId !== undefined) kept.settle(ownerId, idempotencyKey);
      else
        for (const owner of owners(subjectId, idempotencyKey)) kept.settle(owner, idempotencyKey);
    },
    forget(subjectId: string, idempotencyKey: string, ownerId?: string) {
      const theirs = owners(subjectId, idempotencyKey, ownerId);
      // not known to this page: gone, unless the device cannot say
      if (theirs.length === 0) return kept.canRead();
      return theirs.map((owner) => kept.forget(owner, idempotencyKey)).every(Boolean);
    },
    list(ownerId: string) {
      return Object.freeze(kept.list(ownerId));
    },
    hasAny: kept.hasAny,
    standing: kept.standing,
    takeBack: kept.takeBack,
    unaccounted: kept.unaccounted,
    toldMissing: kept.toldMissing,
    leaveBehind: kept.leaveBehind,
    canRead: kept.canRead,
    holds: kept.holds,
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
  clearKeptSends(storageKey, storage, thisPage().kept);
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
