import type { Database } from '@fixora/platform-database';

import { type SettingChangeDto, changeDto } from './commands.js';
import { type SettingVersion, settingStore } from './repository.js';
import { BUSINESS_SETTINGS, SUPPORT_CONTACT, type SettingValue } from './settings.js';
import { type SupportContact, readSupportContact } from './support-contact.js';

/** A value that is or was in use. */
export interface SettingVersionDto {
  readonly version: number;
  readonly value: SettingValue;
  readonly in_use_since: string;
}

/** One setting as staff see it. */
export interface BusinessSettingDto {
  readonly setting_key: string;
  readonly description: string;
  /** Null when no value was ever in use. */
  readonly current: SettingVersionDto | null;
  /** What going back would bring back, if anything. */
  readonly previous: SettingVersionDto | null;
  /** The change that is not in use yet: one at most. */
  readonly open_changes: readonly SettingChangeDto[];
  /** Whether a placeholder may be approved and activated in this environment. */
  readonly placeholders_permitted: boolean;
}

export interface BusinessSettingListDto {
  readonly business_settings: readonly BusinessSettingDto[];
}

function versionDto(stored: SettingVersion | undefined): SettingVersionDto | null {
  return stored === undefined
    ? null
    : Object.freeze({
        version: stored.version,
        value: stored.value,
        in_use_since: stored.createdAt.toISOString(),
      });
}

/** The staff list: every declared setting, its value in use and its open change. SELECTs only. */
export function createSettingReads(options: {
  readonly database: Database;
  readonly placeholdersPermitted: boolean;
}): { readonly list: () => Promise<BusinessSettingListDto> } {
  return Object.freeze({
    list: () =>
      options.database.transaction(async (tx) => {
        const settings: BusinessSettingDto[] = [];
        for (const { key, description } of BUSINESS_SETTINGS) {
          const [current, previous] = await settingStore.latest(tx, key);
          const open = await settingStore.open(tx, key);
          settings.push(
            Object.freeze({
              setting_key: key,
              description,
              current: versionDto(current),
              previous: versionDto(previous),
              open_changes: Object.freeze(open === undefined ? [] : [changeDto(open)]),
              placeholders_permitted: options.placeholdersPermitted,
            }),
          );
        }
        return Object.freeze({ business_settings: Object.freeze(settings) });
      }),
  });
}

/**
 * How long one process answers from its last read: a bound on work, not a product value. Anybody may
 * ask for the contact, so however many ask, the database is asked once in this time; a contact that
 * was just activated reaches the support pages within it.
 */
export const SUPPORT_CONTACT_TTL_MS = 30_000;

/**
 * The support contact in use, for everybody: the four parts and nothing about who wrote or approved
 * it. `null` when there is none, and for a placeholder where placeholders are not permitted. A stored
 * value the rules no longer accept is a failed read, not "none": the support pages would say that the
 * line is not open. A failed read is thrown, never kept.
 */
export function createSupportContactSource(options: {
  readonly database: Database;
  readonly placeholdersPermitted: boolean;
  readonly ttlMs?: number;
  readonly now?: () => number;
}): { readonly read: () => Promise<SupportContact | null> } {
  const { database } = options;
  const placeholdersPermitted: boolean = (options.placeholdersPermitted as unknown) === true;
  const ttl = options.ttlMs ?? SUPPORT_CONTACT_TTL_MS;
  const now = options.now ?? Date.now;
  let kept: { readonly contact: SupportContact | null; readonly until: number } | undefined;
  let pending: Promise<SupportContact | null> | undefined;

  async function load(): Promise<SupportContact | null> {
    const [current] = await database.transaction((tx) => settingStore.latest(tx, SUPPORT_CONTACT));
    if (current === undefined) return null;
    const reading = readSupportContact(current.value);
    if (!reading.ok) {
      throw new Error(
        `version ${String(current.version)} of the support contact is not valid: ${reading.fields.join(', ')}`,
      );
    }
    return reading.value.placeholder && !placeholdersPermitted ? null : reading.value;
  }

  return Object.freeze({
    read: () => {
      if (kept !== undefined && now() < kept.until) return Promise.resolve(kept.contact);
      pending ??= load()
        .then((contact) => {
          kept = { contact, until: now() + ttl };
          return contact;
        })
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
  });
}
