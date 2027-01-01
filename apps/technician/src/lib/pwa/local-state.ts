import { ACTION_INTENTS_STORAGE_KEY } from '../action-intents';
import { FINDING_INTENTS_STORAGE_KEY } from '../finding-intents';
import { deviceStorage } from '../job-intents';
import { type StorageLike, storeOfEntry } from '../kept-sends';
import { OFFLINE_QUEUE_STORAGE_KEY, checkQueueEntries, checkStoredQueue } from '../offline-queue';
import { PART_INTENTS_STORAGE_KEY } from '../part-intents';
import { TASK_INTENTS_STORAGE_KEY } from '../task-intents';
import { INTENTS_STORAGE_KEY } from '../pending-intents';
import { SCOPE_CHANGE_INTENTS_STORAGE_KEY } from '../scope-change-intents';
import { SCOPE_INTENTS_STORAGE_KEY } from '../scope-intents';

/**
 * Pending local state across builds (FIX-TECH-015 D8; Client Experience Standard section 11 item
 * 6, "migrate or safely reject incompatible pending local state"). Run once per page load, before
 * any screen or the replayer reads the device's stores.
 *
 * The technician app keeps exactly seven records on the device, each `{version: 1, ...}` under a
 * `.v1` key: six stores of ONE unresolved send per job (resent only by the person's tap) and the
 * offline queue (sent by the app, FIX-TECH-016). Each store reads a record it does not know as empty
 * and overwrites it silently on its next write; this check makes every such loss visible instead:
 *
 * - a known key whose record this build reads: kept, untouched;
 * - a known key whose record is not readable (not JSON, not an object, another `version`, no list):
 *   removed and reported (`unknown_version`, `malformed`);
 * - the offline queue, readable, with entries this build cannot send (a type outside the allowlist,
 *   another operation version, a broken field, a duplicate): those entries removed, every other one
 *   kept exactly, and counted (`unreadable_operation`);
 * - any other key under `fixora.technician.` (a store of another build, or of a FIX-TECH-016 part
 *   this build does not have, such as photos held on the device): removed (`unknown_key`). It is
 *   never read, so nothing of it is ever sent.
 *
 * - a send kept as an entry of its own (FIX-TECH-017 section 10; `kept-sends.ts`, names outside that
 *   prefix): kept when this build can read it, otherwise removed and reported in the same way.
 *
 * The person is told (`LocalStateNotice`): the work was not sent to Fixora and is no longer kept.
 * Nothing names the words, the job or a person: an unknown record may be another person's, and its
 * owner is not known before a server read. The seven records are the earlier builds' form: nothing new
 * is written into them, and what they hold is read from there until it is answered or forgotten
 * (FIX-TECH-017 section 10; plan hand-off H-1).
 */

export const DEVICE_KEY_PREFIX = 'fixora.technician.';

/** Every device key this build reads, with the list field of its `{version: 1}` record. */
export const KNOWN_DEVICE_KEYS: Readonly<Record<string, 'intents' | 'operations'>> = Object.freeze({
  [INTENTS_STORAGE_KEY]: 'intents',
  [ACTION_INTENTS_STORAGE_KEY]: 'intents',
  [FINDING_INTENTS_STORAGE_KEY]: 'intents',
  [SCOPE_INTENTS_STORAGE_KEY]: 'intents',
  [SCOPE_CHANGE_INTENTS_STORAGE_KEY]: 'intents',
  [PART_INTENTS_STORAGE_KEY]: 'intents',
  [TASK_INTENTS_STORAGE_KEY]: 'intents',
  [OFFLINE_QUEUE_STORAGE_KEY]: 'operations',
});

/** The record version every known store reads. */
export const READABLE_VERSION = 1;

export type LocalStateRejection =
  'unknown_version' | 'malformed' | 'unreadable_operation' | 'unknown_key' | 'storage_refused';

export interface LocalStateOutcome {
  /** Whole records removed (an unreadable known record, or an unknown key). */
  readonly recordsRemoved: number;
  /** Queued changes removed from a readable queue (counted for the person). */
  readonly changesRemoved: number;
}

export const NOTHING_REJECTED: LocalStateOutcome = Object.freeze({
  recordsRemoved: 0,
  changesRemoved: 0,
});

export type EnumerableStorage = StorageLike;

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Why a known store's record cannot be read, or undefined when it can (or is empty). */
function envelopeProblem(
  raw: string,
  list: 'intents' | 'operations',
): LocalStateRejection | undefined {
  if (raw === '') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 'malformed';
  }
  if (!isPlain(parsed)) return 'malformed';
  if (typeof parsed.version === 'number' && parsed.version !== READABLE_VERSION) {
    return 'unknown_version';
  }
  return parsed.version === READABLE_VERSION && Array.isArray(parsed[list])
    ? undefined
    : 'malformed';
}

/** Why a send kept as its own entry cannot be read; what it holds is judged by its store. */
function entryProblem(storage: EnumerableStorage, key: string): LocalStateRejection | undefined {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return undefined; // not readable now: nothing is known of it
  }
  if (raw === null) return undefined;
  try {
    return isPlain(JSON.parse(raw)) ? undefined : 'malformed';
  } catch {
    return 'malformed';
  }
}

function removeQuietly(storage: EnumerableStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // storage refused: the record is still never read as one of ours
  }
}

/** The check itself, over any storage (the unit tests pass a fake). */
export function checkLocalState(
  storage: EnumerableStorage | undefined,
  report: (reason: LocalStateRejection) => void,
): LocalStateOutcome {
  if (storage === undefined) return NOTHING_REJECTED;
  let keys: string[];
  try {
    keys = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null) continue;
      if (key.startsWith(DEVICE_KEY_PREFIX) || storeOfEntry(key) !== undefined) keys.push(key);
    }
  } catch {
    return NOTHING_REJECTED;
  }
  let recordsRemoved = 0;
  let changesRemoved = 0;
  const tell = (reason: LocalStateRejection): void => {
    try {
      report(reason);
    } catch {
      // reporting never breaks the check
    }
  };
  const entries = checkQueueEntries(storage);
  if (entries.removed > 0) {
    changesRemoved += entries.removed;
    tell('unreadable_operation');
  }
  if (entries.refused) tell('storage_refused');
  for (const key of keys) {
    const store = storeOfEntry(key);
    if (store === OFFLINE_QUEUE_STORAGE_KEY) continue; // checked above
    if (store !== undefined) {
      const reason = Object.hasOwn(KNOWN_DEVICE_KEYS, store)
        ? entryProblem(storage, key)
        : 'unknown_key';
      if (reason !== undefined) {
        removeQuietly(storage, key);
        recordsRemoved += 1;
        tell(reason);
      }
      continue;
    }
    const list = Object.hasOwn(KNOWN_DEVICE_KEYS, key) ? KNOWN_DEVICE_KEYS[key] : undefined;
    if (list === undefined) {
      removeQuietly(storage, key);
      recordsRemoved += 1;
      tell('unknown_key');
      continue;
    }
    if (key === OFFLINE_QUEUE_STORAGE_KEY) {
      const queue = checkStoredQueue(storage);
      if (queue.kind === 'envelope_rejected') {
        recordsRemoved += 1;
        tell(queue.reason);
      } else if (queue.kind === 'entries_rejected') {
        changesRemoved += queue.removed;
        tell('unreadable_operation');
      } else if (queue.kind === 'rewrite_refused') {
        // final-tip review MINOR-2: nothing was removed, so nothing is announced as removed
        tell('storage_refused');
      }
      continue;
    }
    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      continue;
    }
    const problem = raw === null ? undefined : envelopeProblem(raw, list);
    if (problem !== undefined) {
      removeQuietly(storage, key);
      recordsRemoved += 1;
      tell(problem);
    }
  }
  return Object.freeze({ recordsRemoved, changesRemoved });
}

let once: LocalStateOutcome | undefined;

/**
 * The check over this device's storage, run at most once per page load (the services may be built
 * twice in development's strict mode; the second build gets the first outcome). On the server, or
 * when the browser refuses storage, nothing is checked.
 */
export function checkDeviceLocalStateOnce(
  report: (reason: LocalStateRejection) => void,
): LocalStateOutcome {
  if (typeof window === 'undefined') return NOTHING_REJECTED;
  once ??= checkLocalState(deviceStorage(), report);
  return once;
}

/** What the person is shown about a rejection, until they acknowledge it (memory only). */
export interface LocalStateNotice {
  getSnapshot(): LocalStateOutcome;
  subscribe(listener: () => void): () => void;
  acknowledge(): void;
}

export function createLocalStateNotice(outcome: LocalStateOutcome): LocalStateNotice {
  let current = outcome;
  const listeners = new Set<() => void>();
  return Object.freeze({
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    acknowledge() {
      if (current === NOTHING_REJECTED) return;
      current = NOTHING_REJECTED;
      for (const listener of [...listeners]) listener();
    },
  });
}

/** Whether the notice is shown. */
export function hasRejection(outcome: LocalStateOutcome): boolean {
  return outcome.recordsRemoved > 0 || outcome.changesRemoved > 0;
}
