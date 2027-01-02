import { isUuid } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import {
  type JobBegun,
  type JobIntent,
  type JobIntentKind,
  type JobIntentStore,
  type StorageLike,
  JOB_INTENT_MAX_AGE_MS,
  clearJobIntents,
  clearJobIntentsOnSignOut,
  createJobIntentStore,
  deviceStorage,
  isPlainRecord,
  storedVersion,
} from './job-intents';
import { thisPage } from './shown-send';

/**
 * The unresolved send of a technician finding, or of accepting the work order (FIX-TECH-007 D-6 and
 * the lead ruling on G-TECH-007-1): one kind of the job intent store (`lib/job-intents.ts`, which
 * holds the rules: owner-bound, cleared at every sign-out, removed on a definitive answer, the 30-day
 * engineering upper bound, never a queue). This store holds free text (the technician's own words
 * about a property). Nothing else is kept: no draft before the tap (D-7), never the brief.
 */
export const FINDING_INTENTS_STORAGE_KEY = 'fixora.technician.finding-intents.v1';

/** The server's idempotency-key lifetime (FD-14 statement 8): an engineering upper bound. */
export const FINDING_INTENT_MAX_AGE_MS = JOB_INTENT_MAX_AGE_MS;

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

/** A `FindingBody` for `record`; an `AcceptBody` for `accept`. */
export type FindingIntent = JobIntent<FindingAction, FindingBody | AcceptBody>;
export type FindingBegun = JobBegun<FindingAction, FindingBody | AcceptBody>;
export type FindingIntentStore = JobIntentStore<FindingAction, FindingBody | AcceptBody>;

function bodyOf(value: unknown, action: unknown): FindingBody | AcceptBody | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (action === 'accept') {
    const version = storedVersion(value.expected_version);
    return version === undefined ? undefined : Object.freeze({ expected_version: version });
  }
  if (action !== 'record') return undefined;
  const { expected_version, description, observed_at, supersedes_finding_id } = value;
  if (typeof expected_version !== 'number' || !Number.isSafeInteger(expected_version))
    return undefined;
  if (typeof description !== 'string' || typeof observed_at !== 'string') return undefined;
  if (supersedes_finding_id !== null && !isUuid(supersedes_finding_id)) return undefined;
  return Object.freeze({ expected_version, description, observed_at, supersedes_finding_id });
}

const FINDING_KIND: JobIntentKind<FindingBody | AcceptBody> = Object.freeze({
  storageKey: FINDING_INTENTS_STORAGE_KEY,
  parseBody: bodyOf,
});

export function createFindingIntentStore(
  storage: StorageLike | undefined,
  options: Parameters<typeof createJobIntentStore>[2] = {},
): FindingIntentStore {
  return createJobIntentStore(FINDING_KIND, storage, options);
}

/** The store over this device's storage, or over nothing when the browser refuses access. */
export function deviceFindingIntentStore(): FindingIntentStore {
  return createFindingIntentStore(deviceStorage(), thisPage());
}

/**
 * OD-W5-12 option A: every unresolved send on this device is removed (its text included). It undoes
 * nothing on the server: what Fixora already recorded stays recorded.
 */
export function clearFindingIntents(storage: StorageLike | undefined = deviceStorage()): void {
  clearJobIntents(FINDING_INTENTS_STORAGE_KEY, storage);
}

/**
 * Review M1: the clear runs through the session's own sign-out cleanups, so it runs at every
 * sign-out the session performs. Returns the unregister function.
 */
export function clearFindingIntentsOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return clearJobIntentsOnSignOut(FINDING_INTENTS_STORAGE_KEY, session, storage);
}
