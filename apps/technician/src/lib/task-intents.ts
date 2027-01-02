import { isUuid } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import {
  type JobBegun,
  type JobIntent,
  type JobIntentKind,
  type JobIntentStore,
  type StorageLike,
  clearJobIntents,
  clearJobIntentsOnSignOut,
  createJobIntentStore,
  deviceStorage,
  isPlainRecord,
  storedVersion,
} from './job-intents';
import { thisPage } from './shown-send';

/**
 * The unresolved send of recording a work task (FIX-TECH-022 D-6): a fifth kind of the job intent
 * store (`lib/job-intents.ts`, which holds the rules: owner-bound, cleared at every sign-out, removed
 * on a definitive answer, the 30-day engineering upper bound). Its own store, so no other screen can
 * send a task body. It is NOT a queue (OD-W5-12 option A): written only at the person's tap while the
 * device says it is online, sent at once, never resent by itself. It holds the technician's own words
 * of the task (OD-W5-04: nothing of money is a field here).
 */
export const TASK_INTENTS_STORAGE_KEY = 'fixora.technician.task-intents.v1';

/** The one action: recording a task. */
export type TaskAction = 'record';

/** The request body of `recordWorkTask`, exactly as sent. */
export interface TaskBody {
  readonly expected_version: number;
  /** The scope version the server named in the read the tap was made from (plan D-4). */
  readonly scope_version_id: string;
  readonly description: string;
  readonly completed_at: string;
}

export type TaskIntent = JobIntent<TaskAction, TaskBody>;
export type TaskBegun = JobBegun<TaskAction, TaskBody>;
export type TaskIntentStore = JobIntentStore<TaskAction, TaskBody>;

function bodyOf(value: unknown, action: unknown): TaskBody | undefined {
  if (action !== 'record' || !isPlainRecord(value)) return undefined;
  const version = storedVersion(value.expected_version);
  if (version === undefined) return undefined;
  const { scope_version_id, description, completed_at } = value;
  if (!isUuid(scope_version_id)) return undefined;
  if (typeof description !== 'string' || typeof completed_at !== 'string') return undefined;
  return Object.freeze({
    expected_version: version,
    scope_version_id,
    description,
    completed_at,
  });
}

const TASK_KIND: JobIntentKind<TaskBody> = Object.freeze({
  storageKey: TASK_INTENTS_STORAGE_KEY,
  parseBody: bodyOf,
});

export function createTaskIntentStore(
  storage: StorageLike | undefined,
  options: Parameters<typeof createJobIntentStore>[2] = {},
): TaskIntentStore {
  return createJobIntentStore(TASK_KIND, storage, options);
}

/** The store over this device's storage, or over nothing when the browser refuses access. */
export function deviceTaskIntentStore(): TaskIntentStore {
  return createTaskIntentStore(deviceStorage(), thisPage());
}

/** OD-W5-12 option A: every unresolved task send on this device is removed. It undoes nothing on the server. */
export function clearTaskIntents(storage: StorageLike | undefined = deviceStorage()): void {
  clearJobIntents(TASK_INTENTS_STORAGE_KEY, storage);
}

/** The clear runs at every sign-out the session performs (FIX-TECH-007 review M1's pattern). */
export function clearTaskIntentsOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return clearJobIntentsOnSignOut(TASK_INTENTS_STORAGE_KEY, session, storage);
}
