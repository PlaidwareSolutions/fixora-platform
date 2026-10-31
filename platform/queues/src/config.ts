import { ConfigField, type SectionValues, defineSection } from '@fixora/platform-config';

const OWNER = 'FIX-DATA-005';

/** Lower-case only: the client selects TLS on `rediss://` by a case-sensitive prefix. */
const REDIS_URL_PATTERN = /^rediss?:\/\//;
const REDIS_PROTOCOLS: ReadonlySet<string> = new Set(['redis:', 'rediss:']);

/**
 * Parses a Redis connection URL: structurally valid (WHATWG URL) with the lower-case `redis:` or
 * `rediss:` (TLS) scheme and a host. The scheme is case-sensitive on purpose: the client enables TLS
 * only for a URL that starts with exactly `rediss://`, so an upper-case variant would connect in
 * plain text while looking secure. The value is kept verbatim for the client. Reasons never contain
 * the value: the URL carries the credential.
 */
function parseRedisUrl(
  raw: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string } {
  if (raw.trim() === '') return { ok: false, reason: 'is empty or whitespace only' };
  if (!REDIS_URL_PATTERN.test(raw)) {
    return { ok: false, reason: 'does not start with redis:// or rediss:// (lower case)' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'is not a structurally valid URL' };
  }
  if (!REDIS_PROTOCOLS.has(url.protocol)) {
    return { ok: false, reason: 'does not use the redis: or rediss: scheme' };
  }
  if (url.hostname === '') return { ok: false, reason: 'has no host' };
  return { ok: true, value: raw };
}

/** The connection URL field: required, secret, no default (Initial Deployment Specification section 29). */
const redisUrlField = new ConfigField<string, 'required', false>({
  kind: 'string',
  presence: 'required',
  secret: false,
  defaultValue: undefined,
  description:
    'Redis connection URL of this environment (Railway-injected; Deployment Manifest section 7)',
  owner: OWNER,
  expected: 'a redis:// or rediss:// connection URL',
  parse: parseRedisUrl,
}).secret();

/**
 * The `redis` configuration category: exactly `REDIS_URL`. Composed by the backend bootstraps
 * (`fixora-api`, `fixora-worker`, `fixora-ai-worker`); never by a web client. No pool, timeout, TLS
 * or database-index variable exists: no source defines one.
 */
export const redisSection = defineSection('redis', {
  REDIS_URL: redisUrlField,
});

export type RedisConfig = SectionValues<typeof redisSection.fields>;
