import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import {
  type StorageLike,
  JOB_INTENT_MAX_AGE_MS,
  clearJobIntents,
  deviceStorage,
  isPlainRecord,
} from './job-intents';

/**
 * The offline mutation queue (FIX-TECH-016; Client Experience Standard sections 12 to 14; OD-W5-12
 * option A). A tap on an ALLOWLISTED action made while the device says it is offline is kept here as
 * a pending operation envelope and replayed by the app when the connection is back (`offline-replay.ts`),
 * with its ONE idempotency key (`operation_id`) and the entity version it was written against
 * (`expected_entity_version`), both never changed. The server re-validates everything and is the
 * only authority on the outcome; this store is local and non-authoritative.
 *
 * What it holds and for how long (plan D-4): the technician's own words and ids, nothing else (no
 * photo, link, brief, address, name or answer). The rules of the job intent stores apply:
 * - every entry names its OWNER, the signed-in person as the server names them; an entry of another
 *   person, or with none, is deleted when read and never returned or sent;
 * - it is emptied at every sign-out through the session's own cleanups (OD-W5-12 option A);
 * - an entry is removed once the server committed it, or when the person forgets it;
 * - an entry the server answered with a conflict or a refusal is KEPT, with its text, until the
 *   person forgets it or signs out, so the draft is never lost; it is never sent again;
 * - 30 days is an ENGINEERING upper bound (the server forgets an idempotency key after 30 days,
 *   FD-14 statement 8), not a device retention window, which stays the founder's (FD-14 F-4).
 * One entry per job (subject: the request id of the screen). Storage may be unavailable; every
 * access is guarded and the queue then lives in this tab's memory only.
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

/**
 * `QUEUED`: not sent yet, or sent without a definite answer (sent again with the same key).
 * `CONFLICT`: the server said the entity changed; nothing was saved; kept for the person.
 * `REJECTED`: the server refused it; nothing was saved; kept for the person.
 */
export type OperationStatus = 'QUEUED' | 'CONFLICT' | 'REJECTED';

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
  /** For `CONFLICT` and `REJECTED`: the settled reason (a closed word of `settleFinding`). */
  readonly reason: string | null;
}

export type Enqueued =
  | { readonly kind: 'queued'; readonly operation: OfflineOperation }
  /** This job already holds an unresolved operation: nothing new is kept. */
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
  /** Every entry of the owner, oldest first; anyone else's are deleted. For the Sync Center too. */
  list(ownerId: string): readonly OfflineOperation[];
  /** The owner's entry for a job, if any. */
  get(subjectId: string, ownerId: string): OfflineOperation | undefined;
  enqueue(input: EnqueueInput): Enqueued;
  /** Marks an entry answered with a conflict or a refusal (kept, never sent again). */
  settle(operationId: string, status: 'CONFLICT' | 'REJECTED', reason: string): void;
  /** Removes an entry: the server committed it, or the person forgets it. */
  remove(operationId: string): void;
  /** Whether any entry is stored, whoever's (decides whether the owner must be read at all). */
  hasAny(): boolean;
  /** Called after every change of the queue (this tab's, or another tab's when the device tells). */
  subscribe(listener: () => void): () => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const STATUSES: readonly string[] = ['QUEUED', 'CONFLICT', 'REJECTED'];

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

function operationOf(item: unknown, nowMs: number): OfflineOperation | undefined {
  if (!isPlainRecord(item)) return undefined;
  const type = item.operation_type;
  if (!isQueueable(type)) return undefined; // never an operation outside the allowlist
  const rule = OFFLINE_OPERATION_TYPES[type];
  const payload = parseFindingPayload(item.payload);
  const created = item.created_at;
  if (payload === undefined || !isInstant(created)) return undefined;
  if (nowMs - Date.parse(created) > JOB_INTENT_MAX_AGE_MS) return undefined;
  if (item.operation_version !== rule.operationVersion || item.entity_type !== rule.entityType)
    return undefined;
  if (item.expected_entity_version !== payload.expected_version) return undefined;
  const status = item.status;
  if (typeof status !== 'string' || !STATUSES.includes(status)) return undefined;
  const reason = item.reason;
  if (status === 'QUEUED' ? reason !== null : typeof reason !== 'string') return undefined;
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
    status: status as OperationStatus,
    reason: reason as string | null,
  });
}

function parseAll(raw: string | null, nowMs: number): OfflineOperation[] {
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
    const op = operationOf(item, nowMs);
    // one entry per job and per key: a duplicate is dropped
    if (
      op !== undefined &&
      !kept.some((k) => k.subject_id === op.subject_id || k.operation_id === op.operation_id)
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

  const readRaw = (): string | null => {
    if (memoryOnly || storage === undefined) return null;
    try {
      return storage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
    } catch {
      memoryOnly = true;
      return null;
    }
  };
  const load = (): OfflineOperation[] =>
    memoryOnly
      ? memory.filter((op) => operationOf(op, now()) !== undefined)
      : parseAll(readRaw(), now());
  const save = (operations: readonly OfflineOperation[]): void => {
    memory = [...operations];
    if (!memoryOnly && storage !== undefined) {
      try {
        storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, serialise(operations));
      } catch {
        // storage full or blocked: the queue lives in this tab's memory from now on
        memoryOnly = true;
      }
    }
  };
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  /** The owner's entries; anything else stored (another person, malformed, expired) is deleted. */
  const own = (ownerId: string): OfflineOperation[] => {
    const all = load();
    const mine = all.filter((op) => op.owner_id === ownerId);
    const raw = readRaw();
    if (memoryOnly ? mine.length !== memory.length : raw !== null && raw !== serialise(mine)) {
      save(mine);
    }
    return mine;
  };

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
      const mine = own(input.ownerId);
      const existing = mine.find((op) => op.subject_id === input.subjectId);
      // a queued one blocks; one already answered (conflict, refusal) is replaced by the person's new tap
      if (existing?.status === 'QUEUED') return { kind: 'blocked', operation: existing };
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
        reason: null,
      });
      // read-merge-write against what is stored NOW, so another tab's entry for another job survives
      save([...mine.filter((op) => op.subject_id !== input.subjectId), operation]);
      notify();
      return { kind: 'queued', operation };
    },
    settle(operationId: string, status: 'CONFLICT' | 'REJECTED', reason: string) {
      const all = load();
      if (!all.some((op) => op.operation_id === operationId)) return;
      save(
        all.map((op) =>
          op.operation_id === operationId ? Object.freeze({ ...op, status, reason }) : op,
        ),
      );
      notify();
    },
    remove(operationId: string) {
      const all = load();
      if (!all.some((op) => op.operation_id === operationId)) return;
      save(all.filter((op) => op.operation_id !== operationId));
      notify();
    },
    hasAny() {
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
