/**
 * Versioned local state (FIX-HO-018 D7; Client Experience Standard sections 11 item 6 and 14): a
 * record this build kept on the device carries its schema version. A record of a version this
 * build does not know, or one that does not parse, is removed and reported, never guessed at: the
 * record is non-authoritative, so dropping it loses nothing the server holds.
 *
 * The homeowner app's local state today (the inventory the plan keeps, D7):
 * - `fixora.homeowner.pwa` (this module, `localStorage`): the install offer's two flags. No person,
 *   address, case or token; it survives sign-out on purpose (it describes the device, not a person).
 * - `fixora.destination` and `fixora.fixture-session` (`@fixora/auth-client`, `sessionStorage`):
 *   compatible across builds by construction (a path checked by `isSafePath` on every read; a
 *   development-only test session).
 * - `fixora.homeowner.theme` (`lib/appearance.ts`, a cookie of this origin): the appearance chosen on
 *   this device, `light` or `dark`; absent for `system`. A cookie, not `localStorage`, because the
 *   server draws the first frame with it, so the page never flashes. No person; it survives sign-out.
 * - `fixora.homeowner.tour` (`lib/tour/tour-offer.ts`, `localStorage`): the short tour was opened or
 *   refused on this device. No person; it survives sign-out, as the install offer's flags do.
 * - `fixora.homeowner.unanswered-homes` (`lib/onboarding-property/unanswered-homes.ts`,
 *   `sessionStorage`): the request code, household, person and time of a home whose answer was lost. No
 *   address and no fingerprint of one; removed once answered, at sign-out and when the person changes.
 * - Every draft (diagnosis answers, capture items, forms) lives in component memory: an update can
 *   only lose one by reloading, which happens only when the person chooses it outside a critical
 *   workflow (D5, D6).
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type Rejection = 'unknown_version' | 'malformed';

export interface VersionedRecord<T> {
  readonly key: string;
  readonly version: number;
  /** Returns the value of a record of `version`, or undefined when its fields are wrong. */
  readonly parse: (raw: Readonly<Record<string, unknown>>) => T | undefined;
}

export function readVersioned<T>(
  storage: StorageLike | undefined,
  record: VersionedRecord<T>,
  onReject: (reason: Rejection) => void,
): T | undefined {
  if (storage === undefined) return undefined;
  let raw: string | null;
  try {
    raw = storage.getItem(record.key);
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  const reject = (reason: Rejection): void => {
    try {
      storage.removeItem(record.key);
    } catch {
      // storage refused: the record is ignored all the same
    }
    onReject(reason);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    reject('malformed');
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    reject('malformed');
    return undefined;
  }
  const fields = parsed as Readonly<Record<string, unknown>>;
  if (fields.v !== record.version) {
    reject('unknown_version');
    return undefined;
  }
  const value = record.parse(fields);
  if (value === undefined) reject('malformed');
  return value;
}

export function writeVersioned<T extends object>(
  storage: StorageLike | undefined,
  record: VersionedRecord<T>,
  value: T,
): void {
  if (storage === undefined) return;
  try {
    storage.setItem(record.key, JSON.stringify({ ...value, v: record.version }));
  } catch {
    // a full or refused storage only means the offer may be shown again
  }
}

/** The install offer's device flags (OD-W7-20 A; OD-HO-018-01 placeholder). */
export interface InstallFlags {
  /** A first task was confirmed by the server on this device (property created, diagnosis sent, request sent). */
  readonly firstTask: boolean;
  /** The person dismissed the offer on this device; it is not offered again (OD-HO-018-01). */
  readonly dismissed: boolean;
}

export const INSTALL_FLAGS: VersionedRecord<InstallFlags> = Object.freeze({
  key: 'fixora.homeowner.pwa',
  version: 1,
  parse: (raw: Readonly<Record<string, unknown>>) =>
    typeof raw.firstTask === 'boolean' && typeof raw.dismissed === 'boolean'
      ? { firstTask: raw.firstTask, dismissed: raw.dismissed }
      : undefined,
});
