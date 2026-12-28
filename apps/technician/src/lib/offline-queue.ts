import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { type StorageLike, clearJobIntents, deviceStorage, isPlainRecord } from './job-intents';
import { storageHolds } from './shown-send';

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
 * unavailable; every access is guarded and the queue then lives in this tab's memory only.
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
  | { readonly kind: 'queued'; readonly operation: OfflineOperation }
  /** This job already holds an unresolved operation of this person (this tab or another): nothing new is kept. */
  | { readonly kind: 'blocked'; readonly operation: OfflineOperation }
  /** Not an allowlisted type, or not a well-formed payload: nothing is kept. */
  | { readonly kind: 'refused' };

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
  enqueue(input: EnqueueInput): Enqueued;
  /** Removes an entry the server answered definitively (never sent again by this tab, whatever the device does). */
  remove(operationId: string): void;
  /**
   * The person forgets an entry. False when the device did not let the app remove it: then nothing
   * was changed, it is still kept and would still be sent.
   */
  forget(operationId: string): boolean;
  /** Whether any entry is stored, whoever's (decides whether the owner must be read at all). */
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

const serialise = (operations: readonly OfflineOperation[]): string =>
  JSON.stringify({ version: 1, operations });

export function createOfflineQueue(
  storage: StorageLike | undefined,
  options: { readonly now?: () => number; readonly generateId?: IdGenerator } = {},
): OfflineQueue & { readonly notify: () => void; readonly forgetMemory: () => void } {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const listeners = new Set<() => void>();
  /** The queue when storage is missing or refused a write. */
  let memory: OfflineOperation[] = [];
  let memoryOnly = storage === undefined;
  /** The entries this tab saw in the storage: once gone from there, they were sent or forgotten. */
  const seen = new Set<string>();

  const readRaw = (): string | null => {
    if (memoryOnly || storage === undefined) return null;
    try {
      return storage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
    } catch {
      memoryOnly = true;
      return null;
    }
  };
  const load = (): OfflineOperation[] => {
    const stored = memoryOnly ? undefined : parseAll(readRaw());
    // asked again: a storage that refused the read just now leaves only the memory
    if (stored !== undefined && !memoryOnly) {
      for (const op of stored) seen.add(op.operation_id);
      return stored;
    }
    return memory.filter(
      (op) =>
        operationOf(op) !== undefined &&
        // another tab sent or forgot it: this tab's memory does not bring it back
        !(
          seen.has(op.operation_id) &&
          storageHolds(storage, OFFLINE_QUEUE_STORAGE_KEY, op.operation_id) === false
        ),
    );
  };
  const save = (operations: readonly OfflineOperation[]): void => {
    memory = [...operations];
    if (!memoryOnly && storage !== undefined) {
      try {
        storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, serialise(operations));
        for (const op of operations) seen.add(op.operation_id);
      } catch {
        // storage full or blocked: the queue lives in this tab's memory from now on
        memoryOnly = true;
      }
    }
  };
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  /** The owner's entries (review MINOR-4: a filter on read; nothing of anyone else is deleted here). */
  const own = (ownerId: string): OfflineOperation[] =>
    load().filter((op) => op.owner_id === ownerId);

  return Object.freeze({
    list(ownerId: string) {
      return Object.freeze(
        own(ownerId).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)),
      );
    },
    get(subjectId: string, ownerId: string) {
      return own(ownerId).find((op) => op.subject_id === subjectId);
    },
    enqueue(input: EnqueueInput): Enqueued {
      if (!isQueueable(input.type)) return { kind: 'refused' };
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
      const all = load();
      const existing = all.find(
        (op) => op.subject_id === input.subjectId && op.owner_id === input.ownerId,
      );
      if (existing !== undefined) return { kind: 'blocked', operation: existing };
      const rule = OFFLINE_OPERATION_TYPES[input.type];
      const made = createIntent(generateId);
      const operation: OfflineOperation = Object.freeze({
        operation_id: made.idempotencyKey,
        operation_type: input.type,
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
      // read-merge-write against what is stored NOW, so every other entry survives
      save([...all, operation]);
      notify();
      return { kind: 'queued', operation };
    },
    remove(operationId: string) {
      const all = load();
      if (!all.some((op) => op.operation_id === operationId)) return;
      save(all.filter((op) => op.operation_id !== operationId));
      notify();
    },
    forget(operationId: string) {
      const keeps = (): boolean | undefined =>
        storageHolds(storage, OFFLINE_QUEUE_STORAGE_KEY, operationId);
      if (storage !== undefined && keeps() !== false) {
        try {
          const rest = parseAll(storage.getItem(OFFLINE_QUEUE_STORAGE_KEY)).filter(
            (op) => op.operation_id !== operationId,
          );
          storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, serialise(rest));
        } catch {
          // refused: asked below whether it is still there
        }
        const still = keeps();
        // a storage that cannot be read may still hold what this tab once saw there
        if (still === true || (still === undefined && seen.has(operationId))) return false;
      }
      memory = memory.filter((op) => op.operation_id !== operationId);
      notify();
      return true;
    },
    hasAny() {
      // FIX-TECH-015 lead ruling (session A): kind-agnostic by construction. ANY stored entry counts,
      // also one of an operation type this build does not read (a later part of FIX-TECH-016 written
      // by a newer build in another tab), and a record that does not parse: the update hold must not
      // miss pending work because this build's parser cannot read it. Nothing here sends or reads it
      if (memoryOnly) return load().length > 0;
      const raw = readRaw();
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
    hasReadable() {
      return load().length > 0;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify,
    /** Sign-out: the memory copy goes too (the storage is cleared by the caller). */
    forgetMemory() {
      memory = [];
    },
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
  const queue = createOfflineQueue(deviceStorage());
  device = queue;
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key === OFFLINE_QUEUE_STORAGE_KEY || event.key === null) queue.notify();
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
  device?.forgetMemory();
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
export function checkStoredQueue(storage: StorageLike | undefined): StoredQueueCheck {
  if (storage === undefined) return { kind: 'compatible' };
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
    clearJobIntents(OFFLINE_QUEUE_STORAGE_KEY, storage);
    return { kind: 'envelope_rejected', reason: 'malformed' };
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed.operations) || parsed.version !== 1) {
    clearJobIntents(OFFLINE_QUEUE_STORAGE_KEY, storage);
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
    clearJobIntents(OFFLINE_QUEUE_STORAGE_KEY, storage);
  }
  device?.notify();
  return { kind: 'entries_rejected', removed };
}
