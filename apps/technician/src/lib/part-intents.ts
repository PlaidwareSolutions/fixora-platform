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
 * The unresolved send of recording an installed part (FIX-TECH-011 D-6): a fourth kind of the job
 * intent store (`lib/job-intents.ts`, which holds the rules: owner-bound, cleared at every sign-out,
 * removed on a definitive answer, the 30-day engineering upper bound). Its own store, so no other
 * screen can send a part body. It is NOT a queue (OD-W5-12 option A): written only at the person's
 * tap while the device says it is online, sent at once, never resent by itself. It holds the
 * technician's own words of the part (OD-W5-04: nothing of money is a field here).
 */
export const PART_INTENTS_STORAGE_KEY = 'fixora.technician.part-intents.v1';

/** The one action: recording a part (a first entry or a correction). */
export type PartAction = 'record';

/** The request body of `recordInstalledPart`, exactly as sent; an empty optional field is null. */
export interface PartBody {
  readonly expected_version: number;
  readonly description: string;
  readonly quantity: number;
  readonly installed_at: string;
  readonly manufacturer: string | null;
  readonly model_number: string | null;
  readonly serial_number: string | null;
  readonly supersedes_installed_part_id: string | null;
  /**
   * FIX-SVC-008 Part B D-6: the home equipment item the part was fitted to, or null for none. Sent
   * only when it names an item; an entry stored before Part B has no such field and reads as null.
   */
  readonly equipment_id: string | null;
}

export type PartIntent = JobIntent<PartAction, PartBody>;
export type PartBegun = JobBegun<PartAction, PartBody>;
export type PartIntentStore = JobIntentStore<PartAction, PartBody>;

const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

function bodyOf(value: unknown, action: unknown): PartBody | undefined {
  if (action !== 'record' || !isPlainRecord(value)) return undefined;
  const version = storedVersion(value.expected_version);
  if (version === undefined) return undefined;
  const { description, quantity, installed_at, manufacturer, model_number, serial_number } = value;
  const supersedes = value.supersedes_installed_part_id;
  if (typeof description !== 'string' || typeof installed_at !== 'string') return undefined;
  if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) {
    return undefined;
  }
  if (!textOrNull(manufacturer) || !textOrNull(model_number) || !textOrNull(serial_number)) {
    return undefined;
  }
  if (supersedes !== null && !isUuid(supersedes)) return undefined;
  // missing (an entry stored before Part B) is none; anything but none or an id drops the entry
  const equipment = Object.hasOwn(value, 'equipment_id') ? value.equipment_id : null;
  if (equipment !== null && !isUuid(equipment)) return undefined;
  return Object.freeze({
    expected_version: version,
    description,
    quantity,
    installed_at,
    manufacturer,
    model_number,
    serial_number,
    supersedes_installed_part_id: supersedes,
    equipment_id: equipment,
  });
}

const PART_KIND: JobIntentKind<PartBody> = Object.freeze({
  storageKey: PART_INTENTS_STORAGE_KEY,
  parseBody: bodyOf,
});

export function createPartIntentStore(
  storage: StorageLike | undefined,
  options: Parameters<typeof createJobIntentStore>[2] = {},
): PartIntentStore {
  return createJobIntentStore(PART_KIND, storage, options);
}

/** The store over this device's storage, or over nothing when the browser refuses access. */
export function devicePartIntentStore(): PartIntentStore {
  return createPartIntentStore(deviceStorage(), thisPage());
}

/** OD-W5-12 option A: every unresolved part send on this device is removed. It undoes nothing on the server. */
export function clearPartIntents(storage: StorageLike | undefined = deviceStorage()): void {
  clearJobIntents(PART_INTENTS_STORAGE_KEY, storage);
}

/** The clear runs at every sign-out the session performs (FIX-TECH-007 review M1's pattern). */
export function clearPartIntentsOnSignOut(
  session: Pick<SessionController, 'onSignOut'>,
  storage?: StorageLike,
): () => void {
  return clearJobIntentsOnSignOut(PART_INTENTS_STORAGE_KEY, session, storage);
}
