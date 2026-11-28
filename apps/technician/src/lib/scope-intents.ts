import type { IdGenerator } from '@fixora/api-client';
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
import { type PriceWire, priceToWire, readPrice } from './price-entry';

/**
 * The unresolved send of confirming a job's scope, or of starting work (FIX-TECH-008 D-6): one kind
 * of the job intent store (`lib/job-intents.ts`, which holds the rules: owner-bound, cleared at every
 * sign-out, removed on a definitive answer, the 30-day engineering upper bound). It is NOT a queue
 * (Technician App Specification section 11, OD-W5-12 option A: final scope confirmation needs live
 * server validation): the intent is written only at the person's tap while the device says it is
 * online, sent at once, and never resent by itself; it exists so a retry, a reload or a second tab
 * reuses the one key and body and nothing is confirmed or started twice. It holds free text (the
 * technician's words of the scope), so it is its own store with its own sign-out clear. Since
 * FIX-TECH-021 D-8 a confirmation also holds its price as wire objects (ADR-0018 M-17).
 */
export const SCOPE_INTENTS_STORAGE_KEY = 'fixora.technician.scope-intents.v1';

/** What the intent sends: confirming the scope, or starting work. One unresolved intent per job. */
export type ScopeAction = 'confirm' | 'start';

/**
 * The request body of `confirmScopeV2`, exactly as sent (FIX-TECH-021 D-8): the words and the price, always
 * (never `null`; ADR-0018 M-17: the parsed amounts' wire objects, so a resend carries the same
 * integers). A stored body without a valid price is unreadable and is never sent.
 */
export interface ConfirmBody {
  readonly expected_version: number;
  readonly work_description: string;
  readonly price: PriceWire;
}

/** The request body of `startWork`, exactly as sent. */
export interface StartBody {
  readonly expected_version: number;
}

export type ScopeIntent = JobIntent<ScopeAction, ConfirmBody | StartBody>;
export type ScopeBegun = JobBegun<ScopeAction, ConfirmBody | StartBody>;
export type ScopeIntentStore = JobIntentStore<ScopeAction, ConfirmBody | StartBody>;

function bodyOf(value: unknown, action: unknown): ConfirmBody | StartBody | undefined {
  if (!isPlainRecord(value)) return undefined;
  const version = storedVersion(value.expected_version);
  if (version === undefined) return undefined;
  if (action === 'start') return Object.freeze({ expected_version: version });
  if (action !== 'confirm') return undefined;
  const words = value.work_description;
  if (typeof words !== 'string') return undefined;
  const price = readPrice(value.price);
  if (price === undefined) return undefined;
  return Object.freeze({
    expected_version: version,
    work_description: words,
    price: priceToWire(price),
  });
}

const SCOPE_KIND: JobIntentKind<ConfirmBody | StartBody> = Object.freeze({
  storageKey: SCOPE_INTENTS_STORAGE_KEY,
  parseBody: bodyOf,
});

export function createScopeIntentStore(
  storage: StorageLike | undefined,
  options: { readonly now?: () => number; readonly generateId?: IdGenerator } = {},
): ScopeIntentStore {
  return createJobIntentStore(SCOPE_KIND, storage, options);
}

/** The store over this device's storage, or over nothing when the browser refuses access. */
export function deviceScopeIntentStore(): ScopeIntentStore {
  return createScopeIntentStore(deviceStorage());
}

/** OD-W5-12 option A: every unresolved scope send on this device is removed. It undoes nothing on the server. */
export function clearScopeIntents(storage: StorageLike | undefined = deviceStorage()): void {
  clearJobIntents(SCOPE_INTENTS_STORAGE_KEY, storage);
}

/** The clear runs at every sign-out the session performs (FIX-TECH-007 review M1's pattern). */
export function clearScopeIntentsOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return clearJobIntentsOnSignOut(SCOPE_INTENTS_STORAGE_KEY, session, storage);
}
