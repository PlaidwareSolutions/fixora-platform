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
 * The unresolved send of requesting a scope change, or of recording the path after a rejected one
 * (FIX-TECH-009 D-8): a third kind of the job intent store (`lib/job-intents.ts`, which holds the
 * rules: owner-bound, cleared at every sign-out, removed on a definitive answer, the 30-day
 * engineering upper bound). Its own store, so neither scope screen can send the other's body. It is
 * NOT a queue (Technician App Specification section 11; OD-W5-12 option A): written only at the
 * person's tap while the device says it is online, sent at once, never resent by itself. It holds
 * free text (the technician's words of the proposed scope) and, since FIX-TECH-021 D-8, the
 * proposal's price as wire objects (ADR-0018 M-17).
 */
export const SCOPE_CHANGE_INTENTS_STORAGE_KEY = 'fixora.technician.scope-change-intents.v1';

/** What the intent sends: a change request, or the path after a rejection. One per job. */
export type ScopeChangeAction = 'request' | 'path';

/** The path words the server takes (`RejectionPathRequest.choice`). */
export type PathChoice = 'RESUME' | 'CANCEL';
export const PATH_CHOICES: readonly PathChoice[] = Object.freeze(['RESUME', 'CANCEL']);
export const isPathChoice = (value: unknown): value is PathChoice =>
  value === 'RESUME' || value === 'CANCEL';

/**
 * The request body of `requestScopeChangeV2`, exactly as sent (FIX-TECH-021 D-8): the words and the price, always
 * (never `null`; ADR-0018 M-17: the parsed amounts' wire objects, so a resend carries the same
 * integers). A stored body without a valid price is unreadable and is never sent.
 */
export interface RequestBody {
  readonly expected_version: number;
  readonly work_description: string;
  readonly price: PriceWire;
}

/** The request body of `recordRejectionPathChoice`, exactly as sent. */
export interface PathBody {
  readonly expected_version: number;
  readonly choice: PathChoice;
}

export type ScopeChangeIntent = JobIntent<ScopeChangeAction, RequestBody | PathBody>;
export type ScopeChangeBegun = JobBegun<ScopeChangeAction, RequestBody | PathBody>;
export type ScopeChangeIntentStore = JobIntentStore<ScopeChangeAction, RequestBody | PathBody>;

function bodyOf(value: unknown, action: unknown): RequestBody | PathBody | undefined {
  if (!isPlainRecord(value)) return undefined;
  const version = storedVersion(value.expected_version);
  if (version === undefined) return undefined;
  if (action === 'path') {
    return isPathChoice(value.choice)
      ? Object.freeze({ expected_version: version, choice: value.choice })
      : undefined;
  }
  if (action !== 'request') return undefined;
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

const SCOPE_CHANGE_KIND: JobIntentKind<RequestBody | PathBody> = Object.freeze({
  storageKey: SCOPE_CHANGE_INTENTS_STORAGE_KEY,
  parseBody: bodyOf,
});

export function createScopeChangeIntentStore(
  storage: StorageLike | undefined,
  options: { readonly now?: () => number; readonly generateId?: IdGenerator } = {},
): ScopeChangeIntentStore {
  return createJobIntentStore(SCOPE_CHANGE_KIND, storage, options);
}

/** The store over this device's storage, or over nothing when the browser refuses access. */
export function deviceScopeChangeIntentStore(): ScopeChangeIntentStore {
  return createScopeChangeIntentStore(deviceStorage());
}

/** OD-W5-12 option A: every unresolved scope-change send on this device is removed. It undoes nothing on the server. */
export function clearScopeChangeIntents(storage: StorageLike | undefined = deviceStorage()): void {
  clearJobIntents(SCOPE_CHANGE_INTENTS_STORAGE_KEY, storage);
}

/** The clear runs at every sign-out the session performs (FIX-TECH-007 review M1's pattern). */
export function clearScopeChangeIntentsOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return clearJobIntentsOnSignOut(SCOPE_CHANGE_INTENTS_STORAGE_KEY, session, storage);
}
