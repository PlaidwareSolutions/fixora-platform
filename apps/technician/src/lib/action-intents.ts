import { type IdGenerator, createIntent, isUuid, randomId } from '@fixora/api-client';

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
  readonly action: ActionKind;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly payload: Payload;
  /**
   * Epoch milliseconds, device clock: the time of the tap. It drops an entry the server has
   * forgotten and is the ORIGINAL time shown for a tap made offline (FIX-TECH-005).
   */
  readonly createdAt: number;
  /** The tap was made while the device was offline (FIX-TECH-005, journey 7). Never cleared. */
  readonly offline: boolean;
  /** False only for an offline tap that has not been sent yet (queued). */
  readonly sent: boolean;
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
}

export type Begun =
  | { readonly kind: 'intent'; readonly intent: ActionIntent }
  /** A DIFFERENT action or payload for this subject is still unresolved: nothing is started. */
  | { readonly kind: 'blocked' };

export interface ActionIntentStore {
  get(subjectId: string): ActionIntent | undefined;
  /** The stored intent when it is the same action and payload; a new one (persisted at once) when none; else blocked. */
  begin(subjectId: string, action: ActionKind, payload: Payload, offline?: boolean): Begun;
  /** An offline tap is now being sent: it stays an "offline" tap but is no longer queued. */
  markSent(subjectId: string): void;
  /** Removes the intent: the server answered definitively. */
  resolve(subjectId: string): void;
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
    if (!isPlain(item)) continue;
    if (
      typeof item.subjectId === 'string' &&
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
        action: item.action as ActionKind,
        idempotencyKey: item.idempotencyKey,
        correlationId: item.correlationId,
        payload: item.payload,
        createdAt: item.createdAt,
        offline: item.offline === true,
        sent: item.sent !== false,
      });
    }
  }
  return kept;
}

function writeAll(storage: StorageLike | undefined, intents: readonly ActionIntent[]): void {
  if (storage === undefined) return;
  try {
    storage.setItem(ACTION_INTENTS_STORAGE_KEY, JSON.stringify({ version: 1, intents }));
  } catch {
    // storage full or blocked: the intent lives in memory only
  }
}

export function createActionIntentStore(
  storage: StorageLike | undefined,
  options: { readonly now?: () => number; readonly generateId?: IdGenerator } = {},
): ActionIntentStore {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? randomId;
  const memory = new Map<string, ActionIntent>();
  const find = (subjectId: string): ActionIntent | undefined => {
    const stored = readAll(storage, now()).find((i) => i.subjectId === subjectId);
    if (stored !== undefined) return stored;
    const kept = memory.get(subjectId);
    if (kept !== undefined && now() - kept.createdAt > ACTION_INTENT_MAX_AGE_MS) {
      memory.delete(subjectId);
      return undefined;
    }
    return kept;
  };
  return Object.freeze({
    get: find,
    begin(subjectId: string, action: ActionKind, payload: Payload, offline = false): Begun {
      const existing = find(subjectId);
      if (existing !== undefined) {
        return existing.action === action && canonical(existing.payload) === canonical(payload)
          ? { kind: 'intent', intent: existing }
          : { kind: 'blocked' };
      }
      const made = createIntent(generateId);
      const intent: ActionIntent = Object.freeze({
        subjectId,
        action,
        idempotencyKey: made.idempotencyKey,
        correlationId: made.correlationId,
        payload: Object.freeze({ ...payload }),
        createdAt: now(),
        offline,
        sent: !offline,
      });
      memory.set(subjectId, intent);
      // read-merge-write against what the store holds NOW, so another tab's entry for a different subject survives
      writeAll(storage, [
        ...readAll(storage, now()).filter((i) => i.subjectId !== subjectId),
        intent,
      ]);
      return { kind: 'intent', intent };
    },
    markSent(subjectId: string) {
      const held = find(subjectId);
      if (held === undefined || held.sent) return;
      const sent: ActionIntent = Object.freeze({ ...held, sent: true });
      memory.set(subjectId, sent);
      writeAll(storage, [
        ...readAll(storage, now()).filter((i) => i.subjectId !== subjectId),
        sent,
      ]);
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
