import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { clearJobIntents, deviceStorage, isPlainRecord } from './job-intents';
import {
  type Held,
  type Standing,
  type StorageLike,
  type Unaccounted,
  concernsStore,
  createKeptSends,
  entriesIn,
} from './kept-sends';
import { type PageSends, thisPage } from './shown-send';

/**
 * The offline mutation queue (FIX-TECH-016; Client Experience Standard sections 12 to 14; OD-W5-12
 * option A). A tap on an ALLOWLISTED action made while the device says it is offline is kept here as
 * a pending operation envelope and replayed by the app when the connection is back (`offline-replay.ts`),
 * with its ONE idempotency key (`operation_id`) and the entity version it was written against
 * (`expected_entity_version`), both never changed. The server re-validates everything and is the
 * only authority on the outcome; this store is local and non-authoritative.
 *
 * What it holds and for how long (plan D-4 as amended by the review fix round, section 9): ONLY
 * operations not yet answered (`QUEUED`), each holding the technician's own words and ids, nothing
 * else (no photo, link, brief, address, name or answer). An entry is removed from the device:
 * - when the server answers it definitively, whatever the answer (committed, a conflict, a
 *   refusal): nothing refused or conflicted stays at rest; the words go back to the screen, in
 *   this tab's memory only (`offline-replay.ts`);
 * - when the person forgets it;
 * - at every sign-out, through the session's own cleanups (OD-W5-12 option A): every entry, anyone's.
 * There is no time limit: an entry not yet answered waits for one of the above. A late replay is
 * safe, because the server checks the version it carries (an earlier commit moved the version on,
 * so the late copy is a conflict, never a second record). No device retention window is assumed
 * (FD-14 F-4 stays the founder's). Every entry names its OWNER, the signed-in person as the server
 * names them; reading filters to the owner and never deletes another person's entry (those go at
 * sign-out). One entry per job and owner (subject: the request id of the screen). Storage may be
 * unavailable; every access is guarded and the queue then lives in this tab's memory only. How an entry
 * is kept, and what may be done while the device cannot be read, is `kept-sends.ts`, as for every store.
 */
export const OFFLINE_QUEUE_STORAGE_KEY = 'fixora.technician.offline-queue.v1';

/**
 * The allowlist (plan D-1, OD-W5-12 option A): the operation types that may be queued offline. Only
 * the specification's "draft finding updates" has a server command today (`recordTechnicianFinding`:
 * a new finding or a correction of one). Notes, evidence metadata and completion checklist progress
 * are NOT here (plan D-2: G-TECH-016-1, OD-TECH-016-01, G-TECH-016-2). Every other technician action
 * is refused offline and kept nowhere.
 */
export const OFFLINE_OPERATION_TYPES = Object.freeze({
  'service.record_finding': Object.freeze({ operationVersion: 1, entityType: 'WorkOrder' }),
} as const);

export type OfflineOperationType = keyof typeof OFFLINE_OPERATION_TYPES;

export function isQueueable(type: unknown): type is OfflineOperationType {
  return typeof type === 'string' && Object.hasOwn(OFFLINE_OPERATION_TYPES, type);
}

/** The request body of `recordTechnicianFinding`, exactly as it will be sent. */
export interface RecordFindingPayload {
  readonly expected_version: number;
  readonly description: string;
  readonly observed_at: string;
  readonly supersedes_finding_id: string | null;
}

/** `QUEUED`: not sent yet, or sent without a definite answer (sent again with the same key). The only status stored. */
export type OperationStatus = 'QUEUED';

/** The envelope of Client Experience Standard section 13, plus what this device needs to bind it. */
export interface OfflineOperation {
  /** The `Idempotency-Key` of every send of this operation. */
  readonly operation_id: string;
  readonly operation_type: OfflineOperationType;
  readonly operation_version: number;
  readonly entity_type: 'WorkOrder';
  /** The work order. */
  readonly entity_id: string;
  /** The version the payload was written against; always the payload's `expected_version`. */
  readonly expected_entity_version: number;
  /** ISO-8601, device clock. */
  readonly created_at: string;
  readonly payload: RecordFindingPayload;
  /** The job's request id (the screen's key). */
  readonly subject_id: string;
  /** The signed-in person who queued it, as the server names them. */
  readonly owner_id: string;
  readonly correlation_id: string;
  readonly status: OperationStatus;
}

export type Enqueued =
  /** `sure: false`: the device took it, and its last word could not be read back just now. */
  | { readonly kind: 'queued'; readonly operation: OfflineOperation; readonly sure: boolean }
  /** This job already holds an unresolved operation of this person (this tab or another): nothing new is kept. */
  | { readonly kind: 'blocked'; readonly operation: OfflineOperation }
  /** Not an allowlisted type, or not a well-formed payload: nothing is kept. */
  | { readonly kind: 'refused' }
  /**
   * The device cannot say now whether this job already holds one, or whether it kept this one. `full`:
   * it had no room to finish keeping it, and nothing of it is left.
   */
  | { readonly kind: 'unreadable'; readonly full?: true };

export interface EnqueueInput {
  readonly type: string;
  readonly subjectId: string;
  readonly ownerId: string;
  readonly entityId: string;
  readonly payload: RecordFindingPayload;
}

export interface OfflineQueue {
  /** Every entry of the owner, oldest first (others are filtered out, not deleted). For the Sync Center too. */
  list(ownerId: string): readonly OfflineOperation[];
  /** The owner's entry for a job, if any. */
  get(subjectId: string, ownerId: string): OfflineOperation | undefined;
  /** The same, saying too when the device cannot tell (`unreadable`): then there may be one. */
  held(subjectId: string, ownerId: string): Held<OfflineOperation>;
  enqueue(input: EnqueueInput): Enqueued;
  /** Removes the owner's entry the server answered definitively (never sent again by this tab, whatever the device does). */
  remove(operationId: string, ownerId: string): void;
  /**
   * The person forgets an entry. False when the device did not let the app remove it, or cannot say
   * whether it is gone: it is still kept then, and would still be sent.
   */
  forget(operationId: string, ownerId: string): boolean;
  /** The person's tap to send it again: an earlier wish to forget it is over (`KeptSends.takeBack`). */
  takeBack(ownerId: string, operationId: string): void;
  /** The person wants this entry sent: a provisional one becomes ready. */
  confirm(ownerId: string, operationId: string): void;
  /** What stands of an entry of the owner (`Standing`). */
  standing(ownerId: string, operationId: string): Standing;
  /**
   * The owner's earlier sends for the job that are not kept any more, and whose end this page does not
   * know (`KeptSends.unaccounted`): asked before a new send is made.
   */
  unaccounted(subjectId: string, ownerId: string): readonly Unaccounted<OfflineOperation>[];
  /** The page said that this one is not there. */
  toldMissing(ownerId: string, key: string): void;
  /** The person decided, with that said, to make a new one all the same. */
  leaveBehind(ownerId: string, key: string): void;
  /** False while the device cannot say what it keeps: an empty list then means nothing. */
  canRead(): boolean;
  /** Whether the device answers a read right now, also on a page that it never let read (the update hold). */
  readsNow(): boolean;
  /** Whether any entry is stored, whoever's; true too while the device cannot say (the update hold). */
  hasAny(): boolean;
  /**
   * Final-tip review MINOR-1: whether the queue holds any entry THIS build can read and send
   * (anyone's). The replayer and the Sync Center use this; the update hold uses `hasAny`.
   */
  hasReadable(): boolean;
  /** Called after every change of the queue (this tab's, or another tab's when the device tells). */
  subscribe(listener: () => void): () => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** A stored finding payload, or undefined (the same fields `recordTechnicianFinding` takes, only). */
export function parseFindingPayload(value: unknown): RecordFindingPayload | undefined {
  if (!isPlainRecord(value)) return undefined;
  const { expected_version, description, observed_at, supersedes_finding_id } = value;
  if (typeof expected_version !== 'number' || !Number.isSafeInteger(expected_version))
    return undefined;
  if (typeof description !== 'string' || !isInstant(observed_at)) return undefined;
  if (supersedes_finding_id !== null && !isUuid(supersedes_finding_id)) return undefined;
  return Object.freeze({ expected_version, description, observed_at, supersedes_finding_id });
}

function operationOf(item: unknown): OfflineOperation | undefined {
  if (!isPlainRecord(item)) return undefined;
  const type = item.operation_type;
  if (!isQueueable(type)) return undefined; // never an operation outside the allowlist
  const rule = OFFLINE_OPERATION_TYPES[type];
  const payload = parseFindingPayload(item.payload);
  const created = item.created_at;
  if (payload === undefined || !isInstant(created)) return undefined;
  if (item.operation_version !== rule.operationVersion || item.entity_type !== rule.entityType)
    return undefined;
  if (item.expected_entity_version !== payload.expected_version) return undefined;
  if (item.status !== 'QUEUED') return undefined;
  if (
    !isUuid(item.operation_id) ||
    !isUuid(item.correlation_id) ||
    typeof item.entity_id !== 'string' ||
    !UUID.test(item.entity_id) ||
    !isUuid(item.subject_id) ||
    typeof item.owner_id !== 'string' ||
    item.owner_id === ''
  ) {
    return undefined;
  }
  return Object.freeze({
    operation_id: item.operation_id,
    operation_type: type,
    operation_version: rule.operationVersion,
    entity_type: rule.entityType,
    entity_id: item.entity_id,
    expected_entity_version: payload.expected_version,
    created_at: created,
    payload,
    subject_id: item.subject_id,
    owner_id: item.owner_id,
    correlation_id: item.correlation_id,
    status: 'QUEUED',
  });
}

function parseAll(raw: string | null): OfflineOperation[] {
  if (raw === null || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isPlainRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.operations))
    return [];
  const kept: OfflineOperation[] = [];
  for (const item of parsed.operations as unknown[]) {
    const op = operationOf(item);
    // one entry per job and owner, and per key: a duplicate is dropped
    if (
      op !== undefined &&
      !kept.some(
        (k) =>
          (k.subject_id === op.subject_id && k.owner_id === op.owner_id) ||
          k.operation_id === op.operation_id,
      )
    ) {
      kept.push(op);
    }
  }
  return kept;
}

export function createOfflineQueue(
  storage: StorageLike | undefined,
  options: {
    readonly now?: () => number;
    readonly generateId?: IdGenerator;
    /** What the page keeps in memory of its sends. */
    readonly kept?: PageSends;
  } = {},
): OfflineQueue & { readonly notify: () => void } {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const listeners = new Set<() => void>();
  const kept = createKeptSends<OfflineOperation>(
    {
      storageKey: OFFLINE_QUEUE_STORAGE_KEY,
      list: 'operations',
      byItself: true,
      parse: operationOf,
      about: (op) => ({
        owner: op.owner_id,
        subject: op.subject_id,
        key: op.operation_id,
        at: Date.parse(op.created_at),
      }),
    },
    storage,
    { now, kept: options.kept },
  );
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return Object.freeze({
    list(ownerId: string) {
      return Object.freeze(kept.list(ownerId));
    },
    get(subjectId: string, ownerId: string) {
      const held = kept.held(subjectId, ownerId);
      return held.kind === 'held' ? held.send : undefined;
    },
    held: kept.held,
    enqueue(input: EnqueueInput): Enqueued {
      if (!isQueueable(input.type)) return { kind: 'refused' };
      const type = input.type;
      const payload = parseFindingPayload(input.payload);
      if (
        payload === undefined ||
        !isUuid(input.subjectId) ||
        !UUID.test(input.entityId) ||
        input.ownerId === ''
      ) {
        return { kind: 'refused' };
      }
      // checked against what is stored NOW (review MINOR-4): another tab's entry for this job blocks
      const begun = kept.begin(input.subjectId, input.ownerId, (): OfflineOperation => {
        const rule = OFFLINE_OPERATION_TYPES[type];
        const made = createIntent(generateId);
        return Object.freeze({
          operation_id: made.idempotencyKey,
          operation_type: type,
          operation_version: rule.operationVersion,
          entity_type: rule.entityType,
          entity_id: input.entityId,
          expected_entity_version: payload.expected_version,
          created_at: new Date(now()).toISOString(),
          payload,
          subject_id: input.subjectId,
          owner_id: input.ownerId,
          correlation_id: made.correlationId,
          status: 'QUEUED',
        });
      });
      if (begun.kind === 'unreadable') return begun;
      if (begun.kind === 'held') return { kind: 'blocked', operation: begun.send };
      notify();
      return { kind: 'queued', operation: begun.send, sure: begun.sure };
    },
    remove(operationId: string, ownerId: string) {
      const known = kept.withKey(operationId).some((facts) => facts.owner === ownerId);
      kept.settle(ownerId, operationId);
      if (known) notify();
    },
    forget(operationId: string, ownerId: string) {
      const gone = kept.forget(ownerId, operationId);
      if (gone) notify();
      return gone;
    },
    takeBack: kept.takeBack,
    confirm: kept.confirm,
    standing: kept.standing,
    unaccounted: kept.unaccounted,
    toldMissing: kept.toldMissing,
    leaveBehind: kept.leaveBehind,
    canRead: kept.canRead,
    readsNow: kept.readsNow,
    hasAny() {
      // FIX-TECH-015 lead ruling (session A): kind-agnostic by construction. ANY stored entry counts,
      // also one of an operation type this build does not read (a later part of FIX-TECH-016 written
      // by a newer build in another tab), and a record that does not parse: the update hold must not
      // miss pending work because this build's parser cannot read it. Nothing here sends or reads it
      if (kept.hasAny()) return true;
      if (storage === undefined) return false;
      let raw: string | null;
      try {
        if (entriesIn(storage, OFFLINE_QUEUE_STORAGE_KEY).length > 0) return true;
        raw = storage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
      } catch {
        return true; // there may be one that this page cannot see: looked at again until it can be read
      }
      if (raw === null || raw === '') return false;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isPlainRecord(parsed) && Array.isArray(parsed.operations)) {
          return parsed.operations.length > 0;
        }
      } catch {
        // not JSON: counted below
      }
      return true;
    },
    hasReadable: kept.hasAny,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify,
  });
}

let device: ReturnType<typeof createOfflineQueue> | undefined;

/**
 * The queue over this device's storage (one per page load, shared by the replayer and the screens),
 * or over this tab's memory when the browser refuses storage. Another tab's change is announced
 * through the browser's storage event.
 */
export function deviceOfflineQueue(): OfflineQueue {
  if (device !== undefined) return device;
  const queue = createOfflineQueue(deviceStorage(), { kept: thisPage().kept });
  device = queue;
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (concernsStore(event.key, OFFLINE_QUEUE_STORAGE_KEY)) queue.notify();
    });
  }
  return queue;
}

/**
 * OD-W5-12 option A: every queued operation on this device is removed (its text included). It
 * undoes nothing on the server: what Fixora already recorded stays recorded.
 */
export function clearOfflineQueue(storage: StorageLike | undefined = deviceStorage()): void {
  clearJobIntents(OFFLINE_QUEUE_STORAGE_KEY, storage);
  device?.notify();
}

/** The clear runs through the session's own sign-out cleanups, at every sign-out. */
export function clearOfflineQueueOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return session.onSignOut(() => {
    clearOfflineQueue(storage ?? deviceStorage());
  });
}

/** What the FIX-TECH-015 local-state check found in the stored queue (D8). */
export type StoredQueueCheck =
  /** Nothing stored, or every entry readable: nothing was changed. */
  | { readonly kind: 'compatible' }
  /** The record itself is not one this build reads: it was removed whole. */
  | { readonly kind: 'envelope_rejected'; readonly reason: 'unknown_version' | 'malformed' }
  /** These entries could not be read (another type or version, a broken field, a duplicate) and were removed. */
  | { readonly kind: 'entries_rejected'; readonly removed: number }
  /**
   * Final-tip review MINOR-2: entries could not be read, but the device refused the rewrite while
   * readable entries share the record: nothing was removed (deleting sendable work is worse than a
   * held update); the unreadable ones are still never read or sent (G-TECH-015-6).
   */
  | { readonly kind: 'rewrite_refused' };

/**
 * FIX-TECH-015 D8 (Client Experience Standard section 11 item 6): before any screen reads or
 * rewrites the queue, every stored entry this build cannot send is removed, and the caller tells
 * the person. Without this, the parser above ignores such an entry and the next write deletes it
 * without a word. Every readable entry is kept exactly as stored; nothing is written when nothing
 * is removed. Never sends anything; an entry of a type outside the allowlist (a later part of
 * FIX-TECH-016, or another build) is never read as one of ours.
 */
export function checkStoredQueue(
  storage: Pick<StorageLike, 'getItem' | 'setItem' | 'removeItem'> | undefined,
): StoredQueueCheck {
  if (storage === undefined) return { kind: 'compatible' };
  /** That record alone: the entries kept one by one are not part of what could not be read. */
  const removeRecord = (): void => {
    try {
      storage.removeItem(OFFLINE_QUEUE_STORAGE_KEY);
    } catch {
      // refused: it is still never read or sent
    }
  };
  let raw: string | null;
  try {
    raw = storage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
  } catch {
    return { kind: 'compatible' };
  }
  if (raw === null || raw === '') return { kind: 'compatible' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    removeRecord();
    return { kind: 'envelope_rejected', reason: 'malformed' };
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed.operations) || parsed.version !== 1) {
    removeRecord();
    const version = isPlainRecord(parsed) ? parsed.version : undefined;
    return {
      kind: 'envelope_rejected',
      reason: typeof version === 'number' && version !== 1 ? 'unknown_version' : 'malformed',
    };
  }
  const items = parsed.operations as unknown[];
  // exactly the entries the queue itself reads (one per job and owner, one per key), as stored
  const readable = new Set(parseAll(raw).map((op) => op.operation_id));
  const keptRaw: unknown[] = [];
  for (const item of items) {
    const op = operationOf(item);
    if (op === undefined || !readable.has(op.operation_id)) continue;
    readable.delete(op.operation_id);
    keptRaw.push(item);
  }
  const removed = items.length - keptRaw.length;
  if (removed === 0) return { kind: 'compatible' };
  try {
    storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, JSON.stringify({ version: 1, operations: keptRaw }));
  } catch {
    // final-tip review MINOR-2: the device refused the rewrite (a full storage)
    if (keptRaw.length > 0) return { kind: 'rewrite_refused' };
    // nothing in it can be sent: removing the whole record loses nothing and frees the hold
    removeRecord();
  }
  device?.notify();
  return { kind: 'entries_rejected', removed };
}

/**
 * The same check for the entries kept one by one (FIX-TECH-017 section 10): every one this build
 * cannot send is removed and counted, so the caller tells the person. `refused`: the device did not let
 * one go; it is still never read or sent.
 */
export function checkQueueEntries(storage: StorageLike): {
  readonly removed: number;
  readonly refused: boolean;
} {
  let removed = 0;
  let refused = false;
  try {
    for (const { name, value } of entriesIn(storage, OFFLINE_QUEUE_STORAGE_KEY)) {
      if (operationOf(value) !== undefined) continue;
      try {
        storage.removeItem(name);
        removed += 1;
      } catch {
        refused = true;
      }
    }
  } catch {
    // it cannot be read now: nothing is removed
  }
  return { removed, refused };
}
