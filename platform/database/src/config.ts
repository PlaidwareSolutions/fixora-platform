import { ConfigField, type SectionValues, defineSection } from '@fixora/platform-config';

const OWNER = 'FIX-DATA-001';

/** `postgres://...` or `postgresql://...`, in either case; the authority (`//`) is required. */
const POSTGRES_URL = /^postgres(?:ql)?:\/\//i;
const POSTGRES_PROTOCOLS: ReadonlySet<string> = new Set(['postgres:', 'postgresql:']);

/**
 * Parses a PostgreSQL connection URL: structurally valid (WHATWG URL) with the `postgres:` or
 * `postgresql:` scheme and an authority. The value is kept verbatim for the driver. Reasons never
 * contain the value: the URL carries the credential.
 */
function parsePostgresUrl(
  raw: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string } {
  if (raw.trim() === '') return { ok: false, reason: 'is empty or whitespace only' };
  if (!POSTGRES_URL.test(raw)) {
    return { ok: false, reason: 'does not start with postgres:// or postgresql://' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'is not a structurally valid URL' };
  }
  if (!POSTGRES_PROTOCOLS.has(url.protocol)) {
    return { ok: false, reason: 'does not use the postgres: or postgresql: scheme' };
  }
  return { ok: true, value: raw };
}

/**
 * The connection URL field: required, secret, no default. Built on the `ConfigField` contract of
 * `@fixora/platform-config` so a bad value fails the process start-up through the standard
 * `CONFIG_INVALID` path; nothing in that package is modified and no generic URL kind is added.
 */
const databaseUrlField = new ConfigField<string, 'required', false>({
  kind: 'string',
  presence: 'required',
  secret: false,
  defaultValue: undefined,
  description:
    'PostgreSQL connection URL of this environment (Railway-injected; Deployment Manifest section 7)',
  owner: OWNER,
  expected: 'a postgres:// or postgresql:// connection URL',
  parse: parsePostgresUrl,
}).secret();

/**
 * The `database` configuration category of Initial Deployment Specification section 30: exactly
 * `DATABASE_URL` (Deployment Manifest section 7; a secret category, Initial Deployment
 * Specification section 29). Composed by the backend bootstraps (`fixora-api`, `fixora-worker`,
 * `fixora-ai-worker`; Deployment Manifest sections 3 and 8); never by a web client. No pool size,
 * timeout, SSL or decomposed host variable exists: no source defines one (FIX-DATA-001 S-5, S-9).
 */
export const databaseSection = defineSection('database', {
  DATABASE_URL: databaseUrlField,
});

export type DatabaseConfig = SectionValues<typeof databaseSection.fields>;

/**
 * FIX-DEP-008 decision D-2 (OD-W11-23 A, finding M8): the migration login's connection URL, read by
 * `db:migrate` only, never by a running service. Required when `APP_ENV` is `production` and then
 * different from `DATABASE_URL`; optional elsewhere, where the one login stands (OD-DEP-002-02).
 */
export const migrationDatabaseSection = defineSection('migrationDatabase', {
  DATABASE_MIGRATION_URL: new ConfigField<string, 'required', false>({
    kind: 'string',
    presence: 'required',
    secret: false,
    defaultValue: undefined,
    description:
      'PostgreSQL connection URL of the migration login, used only by the release pre-deploy step (FIX-DEP-008)',
    owner: 'FIX-DEP-008',
    expected: 'a postgres:// or postgresql:// connection URL',
    parse: parsePostgresUrl,
  })
    .secret()
    .optional(),
});
