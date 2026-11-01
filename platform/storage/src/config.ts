import {
  ConfigField,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-DATA-004';

type Parsed =
  { readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string };

/** A field checked against a pattern; reasons never contain the value. */
function patterned(pattern: RegExp, expected: string, description: string): ConfigField<string> {
  return new ConfigField<string, 'required', false>({
    kind: 'string',
    presence: 'required',
    secret: false,
    defaultValue: undefined,
    description,
    owner: OWNER,
    expected,
    parse: (raw): Parsed =>
      pattern.test(raw) ? { ok: true, value: raw } : { ok: false, reason: `is not ${expected}` },
  });
}

/** Signature Version 4's own cap on a presigned link's lifetime: seven days. */
export const MAX_SIGNED_URL_TTL_SECONDS = 604_800;

/**
 * The `storage` configuration category (FIX-DATA-004, decision D8; Initial Deployment Specification
 * sections 29 and 30): the R2 account and bucket of this environment, its access key pair (secrets),
 * and the longest a signed link lives. All required, no defaults: each environment states its own
 * values, one bucket per environment (Deployment Manifest section 12). None is a founder, legal or
 * commercial threshold. Composed by the first deployable requirement that stores an object.
 */
export const storageSection = defineSection('storage', {
  R2_ACCOUNT_ID: patterned(
    /^[0-9a-f]{32}$/,
    'a 32-character lower-case hexadecimal Cloudflare account id',
    'Cloudflare account that owns the R2 bucket of this environment',
  ),
  R2_BUCKET: patterned(
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/,
    'an R2 bucket name (3 to 63 lower-case letters, digits or hyphens)',
    'The private R2 bucket of this environment; never shared with another environment',
  ),
  R2_ACCESS_KEY: field
    .string({
      description:
        "Access key id of this environment's R2 API token (least privilege: this bucket only)",
      owner: OWNER,
    })
    .secret(),
  R2_SECRET_KEY: field
    .string({ description: "Secret access key of this environment's R2 API token", owner: OWNER })
    .secret(),
  STORAGE_SIGNED_URL_TTL_SECONDS: field.integer({
    min: 1,
    max: MAX_SIGNED_URL_TTL_SECONDS,
    description:
      'Longest a signed upload or read link lives, in seconds; a caller may ask for less, never more',
    owner: OWNER,
  }),
});

export type StorageConfig = SectionValues<typeof storageSection.fields>;

/** The adapter's settings in the vocabulary of the code. */
export interface StorageSettings {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: SecretValue;
  readonly secretAccessKey: SecretValue;
  readonly signedUrlTtlSeconds: number;
}

export function storageSettingsFrom(config: StorageConfig): StorageSettings {
  return Object.freeze({
    accountId: config.R2_ACCOUNT_ID,
    bucket: config.R2_BUCKET,
    accessKeyId: config.R2_ACCESS_KEY,
    secretAccessKey: config.R2_SECRET_KEY,
    signedUrlTtlSeconds: config.STORAGE_SIGNED_URL_TTL_SECONDS,
  });
}
