import { readFileSync } from 'node:fs';

/**
 * The gate of the Staging browser proofs (FIX-VS-002 Part 2, Primary Flow step 2). A Staging proof
 * never runs by accident: it needs the explicit opt-in below, a synthetic homeowner's credentials
 * from the environment (never from code or fixtures), and it refuses any origin but the homeowner
 * host that the committed Staging edge file (`deploy/cloudflare/staging.json`) names. Without the
 * opt-in every Staging spec skips cleanly, which is the state in CI and on every laptop.
 */
export const STAGING_OPT_IN_VARIABLE = 'FIXORA_STAGING_E2E';
export const STAGING_OPT_IN_VALUE = 'RUN_AGAINST_STAGING_SYNTHETIC_DATA_ONLY';
export const STAGING_EMAIL_VARIABLE = 'FIXORA_STAGING_HOMEOWNER_EMAIL';
export const STAGING_PASSWORD_VARIABLE = 'FIXORA_STAGING_HOMEOWNER_PASSWORD';
export const STAGING_ORIGIN_VARIABLE = 'FIXORA_STAGING_HOMEOWNER_ORIGIN';

export interface StagingGate {
  readonly origin: string;
  readonly email: string;
  readonly password: string;
}

/** The Staging homeowner host from the committed edge file; the only origin a Staging proof may drive. */
export function stagingHomeownerOrigin(): string {
  const file = new URL('../../../../deploy/cloudflare/staging.json', import.meta.url);
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
    hosts?: Record<string, string | null>;
  };
  const host = parsed.hosts?.['homeowner-web'];
  if (typeof host !== 'string' || host === '') {
    throw new Error('deploy/cloudflare/staging.json binds no homeowner-web host');
  }
  return `https://${host}`;
}

/**
 * `undefined` while the opt-in is absent (the spec skips). With the opt-in set, anything missing or
 * pointing elsewhere is a thrown error naming the variable, never a value.
 */
export function readStagingGate(env: NodeJS.ProcessEnv = process.env): StagingGate | undefined {
  if (env[STAGING_OPT_IN_VARIABLE] !== STAGING_OPT_IN_VALUE) return undefined;
  const origin = stagingHomeownerOrigin();
  const requested = env[STAGING_ORIGIN_VARIABLE];
  if (requested !== undefined && requested !== '' && requested !== origin) {
    throw new Error(`${STAGING_ORIGIN_VARIABLE} is not the Staging homeowner origin`);
  }
  const email = env[STAGING_EMAIL_VARIABLE];
  const password = env[STAGING_PASSWORD_VARIABLE];
  if (email === undefined || email === '') throw new Error(`${STAGING_EMAIL_VARIABLE} is not set`);
  if (password === undefined || password === '') {
    throw new Error(`${STAGING_PASSWORD_VARIABLE} is not set`);
  }
  return { origin, email, password };
}

/**
 * The host suffix of Staging's private object store, read from the committed R2 file
 * (`deploy/cloudflare/r2/staging.json`): the S3-compatible endpoint is
 * `<account id>.r2.cloudflarestorage.com` (the bucket is a path or a sub-domain of it). The browser
 * proof pins its storage assertions to this host, not to "any third-party origin".
 */
export function stagingStorageHostSuffix(): string {
  const file = new URL('../../../../deploy/cloudflare/r2/staging.json', import.meta.url);
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { account?: { id?: string } };
  const id = parsed.account?.id;
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) {
    throw new Error('deploy/cloudflare/r2/staging.json names no account id');
  }
  return `${id}.r2.cloudflarestorage.com`;
}
