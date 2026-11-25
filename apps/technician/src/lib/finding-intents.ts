import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { canonical } from './action-intents';

/**
 * The unresolved send of a technician finding, or of accepting the work order (FIX-TECH-007 D-6 and
 * the lead ruling on G-TECH-007-1; Client Experience Standard sections 14 and 20): the one
 * `Idempotency-Key` of `recordTechnicianFinding` or `acceptWorkOrder` and the EXACT body it was made
 * for, written BEFORE the request is sent and reused on every retry, after a reload and in a second
 * tab (the server replays a key only for the same body, so nothing is done twice). Local and
 * non-authoritative: the server's records are the truth.
 *
 * This store holds free text (the technician's own words about a property), so it is its own store
 * with its own rules:
 * - every entry names its OWNER, the signed-in person as the server names them (review M1); an entry
 *   of another person, or with no owner, is never returned and is deleted when read, so a person
 *   signing in on a device someone else used sees and sends nothing of theirs;
 * - it is emptied at every sign-out through the session's own cleanups (`onSignOut`, review M1;
 *   OD-W5-12 option A: local job data clears on sign-out);
 * - an entry is removed once the server has answered definitively, or when the person forgets it,
 *   and only when its key is the one that was answered (review m1: another tab's newer send survives);
 * - 30 days is an ENGINEERING upper bound, not a device retention window (review m6): the server
 *   forgets an idempotency key after 30 days (FD-14 statement 8), so an older entry is useless and is
 *   dropped. The device retention window itself stays the founder's (OD-W5-12, FD-14 F-4).
 * Nothing else is kept: no draft before the tap (D-7), never the brief. One entry per job (subject:
 * the request id of the screen). Storage may be unavailable; every access is guarded.
 */
export const FINDING_INTENTS_STORAGE_KEY = 'fixora.technician.finding-intents.v1';

/** The server's idempotency-key lifetime (FD-14 statement 8): an engineering upper bound, see above. */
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
  /** The signed-in person who made it, as the server names them (review M1). */
  readonly ownerId: string;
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
  /** A DIFFERENT send for this job is still unresolved: nothing is started. */
  | { readonly kind: 'blocked' };

export interface FindingIntentStore {
  /** The owner's unresolved send for the job; entries of anyone else are deleted, never returned. */
  get(subjectId: string, ownerId: string): FindingIntent | undefined;
  /** The stored intent when it is the same work order, action and body; a new one (persisted at once) when none; else blocked. */
  begin(
    subjectId: string,
    ownerId: string,
    workOrderId: string,
    action: FindingAction,
    body: FindingBody | AcceptBody,
  ): FindingBegun;
  /** Removes the job's intent only if its key is `idempotencyKey` (the one answered or forgotten). */
  resolve(subjectId: string, idempotencyKey: string): void;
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

/** Every well-formed, unexpired entry as stored (any owner); the owner filter is the caller's. */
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
      typeof item.ownerId === 'string' &&
      item.ownerId !== '' &&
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
          ownerId: item.ownerId,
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
  /** The owner's entries; anything else of the storage (another person, no owner, malformed) is deleted. */
  const ownEntries = (ownerId: string): FindingIntent[] => {
    const all = readAll(storage, now());
    const own = all.filter((i) => i.ownerId === ownerId);
    if (storage !== undefined) {
      let raw: string | null;
      try {
        raw = storage.getItem(FINDING_INTENTS_STORAGE_KEY);
      } catch {
        raw = null;
      }
      // rewrite when anything else was there (another person's text never stays readable here)
      if (raw !== null && raw !== JSON.stringify({ version: 1, intents: own })) {
        writeAll(storage, own);
      }
    }
    for (const [key, held] of memory) if (held.ownerId !== ownerId) memory.delete(key);
    return own;
  };
  const find = (subjectId: string, ownerId: string): FindingIntent | undefined => {
    const stored = ownEntries(ownerId).find((i) => i.subjectId === subjectId);
    if (stored !== undefined) return stored;
    const kept = memory.get(subjectId);
    if (kept !== undefined && now() - kept.createdAt > FINDING_INTENT_MAX_AGE_MS) {
      memory.delete(subjectId);
      return undefined;
    }
    return kept?.ownerId === ownerId ? kept : undefined;
  };
  return Object.freeze({
    get: find,
    begin(
      subjectId: string,
      ownerId: string,
      workOrderId: string,
      action: FindingAction,
      body: FindingBody | AcceptBody,
    ): FindingBegun {
      const existing = find(subjectId, ownerId);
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
        ownerId,
        workOrderId,
        action,
        idempotencyKey: made.idempotencyKey,
        correlationId: made.correlationId,
        body: Object.freeze({ ...body }),
        createdAt: now(),
      });
      memory.set(subjectId, intent);
      // read-merge-write against what the store holds NOW, so another tab's entry for another job survives
      writeAll(storage, [...ownEntries(ownerId).filter((i) => i.subjectId !== subjectId), intent]);
      return { kind: 'intent', intent };
    },
    resolve(subjectId: string, idempotencyKey: string) {
      if (memory.get(subjectId)?.idempotencyKey === idempotencyKey) memory.delete(subjectId);
      const all = readAll(storage, now());
      if (all.some((i) => i.subjectId === subjectId && i.idempotencyKey === idempotencyKey)) {
        writeAll(
          storage,
          all.filter((i) => !(i.subjectId === subjectId && i.idempotencyKey === idempotencyKey)),
        );
      }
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
 * OD-W5-12 option A: every unresolved send on this device is removed (its text included). It undoes
 * nothing on the server: what Fixora already recorded stays recorded.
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

/**
 * Review M1: the clear runs through the session's own sign-out cleanups, so it runs at every
 * sign-out the session performs (the button, and a different person signing in over an expired
 * session), not only from one button. Returns the unregister function.
 */
export function clearFindingIntentsOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return session.onSignOut(() => {
    clearFindingIntents(storage ?? deviceStorage());
  });
}
