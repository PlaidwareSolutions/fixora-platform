import {
  ConfigError,
  type ConfigFinding,
  type SectionValues,
  defineSection,
} from '@fixora/platform-config';

import { type StorageSettings, storageSection } from './config.js';

const OWNER = 'FIX-VS-002';
const SECTION = 'storage';

/**
 * The `storage` configuration category for a deployable whose object store is OPTIONAL (FIX-VS-002
 * Part 2, runbook item 9): the same five keys, validators and secrecy as `storageSection`, each
 * optional. All absent means no object store is composed and the feature that needs one keeps its
 * fail-closed refusal; some present means all must be (`optionalStorageSettingsFrom`). It lives in its
 * own file because the Railway rules read one file per section identifier. `fixora-api` composes this
 * one; a deployable that cannot run without storage composes `storageSection`.
 */
export const optionalStorageSection = defineSection('storage', {
  R2_ACCOUNT_ID: storageSection.fields.R2_ACCOUNT_ID.optional(),
  R2_BUCKET: storageSection.fields.R2_BUCKET.optional(),
  R2_ACCESS_KEY: storageSection.fields.R2_ACCESS_KEY.optional(),
  R2_SECRET_KEY: storageSection.fields.R2_SECRET_KEY.optional(),
  STORAGE_SIGNED_URL_TTL_SECONDS: storageSection.fields.STORAGE_SIGNED_URL_TTL_SECONDS.optional(),
});

export type OptionalStorageConfig = SectionValues<typeof optionalStorageSection.fields>;

const KEYS = Object.freeze([
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'R2_ACCESS_KEY',
  'R2_SECRET_KEY',
  'STORAGE_SIGNED_URL_TTL_SECONDS',
] as const);

/**
 * The adapter's settings of a loaded optional `storage` section, or `undefined` when none of the five
 * keys is set. A partial set throws a `ConfigError` with one `CONFIG_MISSING` finding per absent key,
 * named by key and never by value, so the process refuses to start rather than run without the
 * store it was half configured for.
 */
export function optionalStorageSettingsFrom(
  config: OptionalStorageConfig,
): StorageSettings | undefined {
  const accountId = config.R2_ACCOUNT_ID;
  const bucket = config.R2_BUCKET;
  const accessKeyId = config.R2_ACCESS_KEY;
  const secretAccessKey = config.R2_SECRET_KEY;
  const signedUrlTtlSeconds = config.STORAGE_SIGNED_URL_TTL_SECONDS;
  const present: Readonly<Record<(typeof KEYS)[number], boolean>> = {
    R2_ACCOUNT_ID: accountId !== undefined,
    R2_BUCKET: bucket !== undefined,
    R2_ACCESS_KEY: accessKeyId !== undefined,
    R2_SECRET_KEY: secretAccessKey !== undefined,
    STORAGE_SIGNED_URL_TTL_SECONDS: signedUrlTtlSeconds !== undefined,
  };
  if (KEYS.every((key) => !present[key])) return undefined;
  if (
    accountId === undefined ||
    bucket === undefined ||
    accessKeyId === undefined ||
    secretAccessKey === undefined ||
    signedUrlTtlSeconds === undefined
  ) {
    const findings: ConfigFinding[] = KEYS.filter((key) => !present[key]).map((key) => ({
      code: 'CONFIG_MISSING',
      section: SECTION,
      key,
      message: 'is required when any other storage key is set (all five or none)',
      owner: OWNER,
    }));
    throw new ConfigError(findings);
  }
  return Object.freeze({ accountId, bucket, accessKeyId, secretAccessKey, signedUrlTtlSeconds });
}
