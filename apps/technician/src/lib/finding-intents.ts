import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';

import { canonical } from './action-intents';

/**
 * The unresolved send of a technician finding, or of accepting the work order (the lead ruling on
 * G-TECH-007-1, `acceptWorkOrder`, same discipline) (FIX-TECH-007 D-6; Client Experience Standard sections
 * 14 and 20): the one `Idempotency-Key` of `recordTechnicianFinding` and the EXACT body it was made
 * for, written BEFORE the request is sent and reused on every retry, after a reload and in a second
 * tab (the server replays a key only for the same body, so the finding cannot be recorded twice).
 * Local and non-authoritative: the server's findings are the record.
 *
 * Unlike the other intent stores this one holds free text (the technician's own words about a
 * property), so it is its own store with its own clear: it is emptied at sign-out (OD-W5-12 option
 * A: local job data clears on sign-out), an entry is dropped once the server has answered
 * definitively, after 30 days (FD-14 statement 8: the server forgets the key), or when the person
 * forgets it on this device. Nothing else is kept: no draft before the tap (D-7), never the brief.
 * One entry per job (subject: the request id of the screen). Storage may be unavailable; every
 * access is guarded and the screen works from memory then.
 */
export const FINDING_INTENTS_STORAGE_KEY = 'fixora.technician.finding-intents.v1';

/** FD-14 statement 8: after 30 days the server forgets an idempotency key, so a stored one is useless. */
export const FINDING_INTENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * What the intent sends: recording a finding, or accepting the work order (FIX-TECH-007 lead ruling,
 * G-TECH-007-1). One unresolved intent per job, whichever it is.
 */
export type FindingAction = 'record' | 'accept';

/** The request body of `acceptWorkOrder`, exactly as sent. */
export interface AcceptBody {
  readonly expected_version: number;
}

/** The request body of `recordTechnicianFinding`, exactly as sent. */
export interface FindingBody {
  readonly expected_version: number;
  readonly description: string;
  readonly observed_at: string;
  readonly supersedes_finding_id: string | null;
}

export interface FindingIntent {
  /** The request id of the job (the screen's key). */
  readonly subjectId: string;
  /** The work order the body is for. */
  readonly workOrderId: string;
  readonly action: FindingAction;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  /** A `FindingBody` for `record`; an `AcceptBody` for `accept`. */
  readonly body: FindingBody | AcceptBody;
  /** Epoch milliseconds, device clock: only to drop an entry the server has forgotten. */
  readonly createdAt: number;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type FindingBegun =
  | { readonly kind: 'intent'; readonly intent: FindingIntent }
  /** A DIFFERENT finding for this job is still unresolved: nothing is started. */
  | { readonly kind: 'blocked' };

export interface FindingIntentStore {
  get(subjectId: string): FindingIntent | undefined;
  /** The stored intent when it is the same work order and body; a new one (persisted at once) when none; else blocked. */
  begin(
    subjectId: string,
    workOrderId: string,
    action: FindingAction,
    body: FindingBody | AcceptBody,
  ): FindingBegun;
  /** Removes the intent: the server answered definitively, or the person forgot it on this device. */
  resolve(subjectId: string): void;
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function bodyOf(value: unknown, action: unknown): FindingBody | AcceptBody | undefined {
  if (!isPlain(value)) return undefined;
  if (action === 'accept') {
    const version = value.expected_version;
    return typeof version === 'number' && Number.isSafeInteger(version)
      ? Object.freeze({ expected_version: version })
      : undefined;
  }
  if (action !== 'record') return undefined;
  const { expected_version, description, observed_at, supersedes_finding_id } = value;
  if (typeof expected_version !== 'number' || !Number.isSafeInteger(expected_version))
    return undefined;
  if (typeof description !== 'string' || typeof observed_at !== 'string') return undefined;
  if (supersedes_finding_id !== null && !isUuid(supersedes_finding_id)) return undefined;
  return Object.freeze({ expected_version, description, observed_at, supersedes_finding_id });
}

function readAll(storage: StorageLike | undefined, nowMs: number): FindingIntent[] {
  if (storage === undefined) return [];
  let parsed: unknown;
  try {
    const raw = storage.getItem(FINDING_INTENTS_STORAGE_KEY);
    if (raw === null) return [];
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isPlain(parsed) || parsed.version !== 1 || !Array.isArray(parsed.intents)) return [];
  const kept: FindingIntent[] = [];
  for (const item of parsed.intents as unknown[]) {
    if (!isPlain(item)) continue;
    const body = bodyOf(item.body, item.action);
    if (
      body !== undefined &&
      isUuid(item.subjectId) &&
      isUuid(item.workOrderId) &&
      isUuid(item.idempotencyKey) &&
      isUuid(item.correlationId) &&
      typeof item.createdAt === 'number' &&
      nowMs - item.createdAt <= FINDING_INTENT_MAX_AGE_MS &&
      !kept.some((k) => k.subjectId === item.subjectId)
    ) {
      kept.push(
        Object.freeze({
          subjectId: item.subjectId,
          workOrderId: item.workOrderId,
          action: item.action as FindingAction,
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

function writeAll(storage: StorageLike | undefined, intents: readonly FindingIntent[]): void {
  if (storage === undefined) return;
  try {
    storage.setItem(FINDING_INTENTS_STORAGE_KEY, JSON.stringify({ version: 1, intents }));
  } catch {
    // storage full or blocked: the intent lives in memory only
  }
}

export function createFindingIntentStore(
  storage: StorageLike | undefined,
  options: { readonly now?: () => number; readonly generateId?: IdGenerator } = {},
): FindingIntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const memory = new Map<string, FindingIntent>();
  const find = (subjectId: string): FindingIntent | undefined => {
    const stored = readAll(storage, now()).find((i) => i.subjectId === subjectId);
    if (stored !== undefined) return stored;
    const kept = memory.get(subjectId);
    if (kept !== undefined && now() - kept.createdAt > FINDING_INTENT_MAX_AGE_MS) {
      memory.delete(subjectId);
      return undefined;
    }
    return kept;
  };
  return Object.freeze({
    get: find,
    begin(
      subjectId: string,
      workOrderId: string,
      action: FindingAction,
      body: FindingBody | AcceptBody,
    ): FindingBegun {
      const existing = find(subjectId);
      if (existing !== undefined) {
        return existing.workOrderId === workOrderId &&
          existing.action === action &&
          canonical(existing.body) === canonical(body)
          ? { kind: 'intent', intent: existing }
          : { kind: 'blocked' };
      }
      const made = createIntent(generateId);
      const intent: FindingIntent = Object.freeze({
        subjectId,
        workOrderId,
        action,
        idempotencyKey: made.idempotencyKey,
        correlationId: made.correlationId,
        body: Object.freeze({ ...body }),
        createdAt: now(),
      });
      memory.set(subjectId, intent);
      // read-merge-write against what the store holds NOW, so another tab's entry for another job survives
      writeAll(storage, [
        ...readAll(storage, now()).filter((i) => i.subjectId !== subjectId),
        intent,
      ]);
      return { kind: 'intent', intent };
    },
    resolve(subjectId: string) {
      memory.delete(subjectId);
      writeAll(
        storage,
        readAll(storage, now()).filter((i) => i.subjectId !== subjectId),
      );
    },
  });
}

function deviceStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** The store over this device's `localStorage`, or over nothing when the browser refuses access. */
export function deviceFindingIntentStore(): FindingIntentStore {
  return createFindingIntentStore(deviceStorage());
}

/**
 * OD-W5-12 option A: at sign-out every unresolved finding on this device is removed (its text
 * included). It undoes nothing on the server: a finding Fixora already recorded stays recorded.
 */
export function clearFindingIntents(storage: StorageLike | undefined = deviceStorage()): void {
  if (storage === undefined) return;
  try {
    if (storage.removeItem === undefined) storage.setItem(FINDING_INTENTS_STORAGE_KEY, '');
    else storage.removeItem(FINDING_INTENTS_STORAGE_KEY);
  } catch {
    // storage blocked: nothing could have been written either
  }
}
