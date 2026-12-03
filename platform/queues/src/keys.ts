import { APP_ENVIRONMENTS, type AppEnvironment } from '@fixora/platform-config';

/** The first segment of every Fixora key (Data Architecture Specification section 20). */
export const REDIS_KEY_PREFIX = 'fixora';

export type TtlRule = 'required' | 'managed-by-bullmq';

export interface RedisPurposeSpec {
  /** Who may write under this purpose. */
  readonly owner: string;
  /** `required`: every write carries an explicit finite TTL; `managed-by-bullmq`: BullMQ owns the keys' lifetime. */
  readonly ttl: TtlRule;
  /** What the keys hold; always derived or operational, never business truth. */
  readonly description: string;
  readonly authoritative: false;
}

/**
 * The closed set of purposes (Initial Deployment Specification section 15; Data Architecture
 * section 19) with their owners and TTL rules. Every purpose is non-authoritative: loss of Redis is
 * recoverable from PostgreSQL, R2 and provider state. A purpose outside this set is refused.
 */
export const REDIS_PURPOSES = Object.freeze({
  queue: Object.freeze({
    owner:
      'the outbox dispatcher and worker requirements (FIX-EVT-003 and the BullMQ topology of Initial Deployment Specification section 16)',
    ttl: 'managed-by-bullmq',
    description:
      'BullMQ queue state under the prefix fixora:{environment}:queue; operational delivery state, recoverable from the outbox and domain state',
    authoritative: false,
  }),
  cache: Object.freeze({
    owner: 'the capability that caches a derived value; never a business record of another domain',
    ttl: 'required',
    description: 'short-lived derived data with an explicit TTL and invalidation',
    authoritative: false,
  }),
  lock: Object.freeze({
    owner:
      'the capability that coordinates a step; coordination only, never a correctness mechanism',
    ttl: 'required',
    description: 'single-instance lease locks that expire by themselves',
    authoritative: false,
  }),
  'rate-limit': Object.freeze({
    owner: 'FIX-SEC-002 (the rate limiter of @fixora/platform-security)',
    ttl: 'required',
    description:
      'request counters per fixed window, keyed by a digest of the caller identity, never the identity itself',
    authoritative: false,
  }),
  presence: Object.freeze({
    owner: 'service execution (temporary technician presence and status)',
    ttl: 'required',
    description: 'temporary presence and location that expire by themselves',
    authoritative: false,
  }),
  session: Object.freeze({
    owner:
      'FIX-SEC-005 Part 3c (the staff backend-for-frontend of the Operations and Management applications; ADR-0022)',
    ttl: 'required',
    description:
      'staff sign-in sessions, each sealed (AES-256-GCM) under a key derived from the cookie value and expiring with the session; the identity provider and the API stay authoritative',
    authoritative: false,
  }),
  fanout: Object.freeze({
    owner: 'the realtime capability (SSE fan-out assistance)',
    ttl: 'required',
    description: 'transient fan-out coordination; the authoritative state is refetched',
    authoritative: false,
  }),
} as const satisfies Record<string, RedisPurposeSpec>);

export type RedisPurpose = keyof typeof REDIS_PURPOSES;

/** A key segment: lower-case letters, digits, `_`, `.` and `-`; never `:`; at most 128 characters. */
export const KEY_SEGMENT = /^[a-z0-9][a-z0-9_.-]*$/;
export const MAX_SEGMENT_LENGTH = 128;

export function isKeySegment(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_SEGMENT_LENGTH && KEY_SEGMENT.test(value);
}

export function isRedisPurpose(value: unknown): value is RedisPurpose {
  return typeof value === 'string' && Object.hasOwn(REDIS_PURPOSES, value);
}

export function isEnvironment(value: unknown): value is AppEnvironment {
  return typeof value === 'string' && (APP_ENVIRONMENTS as readonly string[]).includes(value);
}

/** Refuses anything but an `APP_ENV` value before any command. */
export function assertEnvironment(value: unknown, where: string): asserts value is AppEnvironment {
  if (!isEnvironment(value)) {
    throw new TypeError(`${where}: environment must be one of the APP_ENV values`);
  }
}

/** Refuses anything but a lower-case key segment before any command. */
export function assertKeySegment(
  value: unknown,
  name: string,
  where: string,
): asserts value is string {
  if (!isKeySegment(value)) {
    throw new TypeError(
      `${where}: ${name} must be a lower-case segment of letters, digits, "_", "." and "-" (at most ${String(MAX_SEGMENT_LENGTH)} characters, never ":")`,
    );
  }
}

export interface RedisKeyParts {
  readonly purpose: RedisPurpose;
  readonly entity: string;
  readonly id: string;
  readonly version?: string;
}

/** `fixora:{environment}:{purpose}`: the prefix BullMQ is given and the pattern a scan may use. */
export function redisKeyPrefix(environment: AppEnvironment, purpose: RedisPurpose): string {
  if (!isEnvironment(environment)) {
    throw new TypeError('redisKeyPrefix: environment must be one of the APP_ENV values');
  }
  if (!isRedisPurpose(purpose)) {
    throw new TypeError(
      `redisKeyPrefix: purpose must be one of ${Object.keys(REDIS_PURPOSES).join(', ')}`,
    );
  }
  return `${REDIS_KEY_PREFIX}:${environment}:${purpose}`;
}

/** `fixora:{environment}:{purpose}:{entity}:{id}[:{version}]`, exactly as Data Architecture section 20 prescribes. */
export function redisKey(environment: AppEnvironment, parts: RedisKeyParts): string {
  const prefix = redisKeyPrefix(environment, parts.purpose);
  for (const [name, segment] of [
    ['entity', parts.entity],
    ['id', parts.id],
  ] as const) {
    if (!isKeySegment(segment)) {
      throw new TypeError(
        `redisKey: ${name} must be a lower-case segment of letters, digits, "_", "." and "-" (at most ${String(MAX_SEGMENT_LENGTH)} characters, never ":")`,
      );
    }
  }
  if (parts.version !== undefined && !isKeySegment(parts.version)) {
    throw new TypeError('redisKey: version, when given, must be a lower-case segment');
  }
  const base = `${prefix}:${parts.entity}:${parts.id}`;
  return parts.version === undefined ? base : `${base}:${parts.version}`;
}

export interface ParsedRedisKey extends RedisKeyParts {
  readonly environment: AppEnvironment;
}

/** The parts of a key in the namespace, or `null` for anything outside it. */
export function parseRedisKey(key: string): ParsedRedisKey | null {
  if (typeof key !== 'string') return null;
  const segments = key.split(':');
  if (segments.length < 5 || segments.length > 6) return null;
  const [prefix, environment, purpose, entity, id, version] = segments;
  if (prefix !== REDIS_KEY_PREFIX || !isEnvironment(environment) || !isRedisPurpose(purpose)) {
    return null;
  }
  if (!isKeySegment(entity) || !isKeySegment(id)) return null;
  if (version !== undefined && !isKeySegment(version)) return null;
  return version === undefined
    ? { environment, purpose, entity, id }
    : { environment, purpose, entity, id, version };
}

/** Refuses a key outside the namespace before any command (AC-01: no unnamespaced key exists). */
export function assertRedisKey(key: unknown, where: string): asserts key is string {
  if (typeof key !== 'string' || parseRedisKey(key) === null) {
    throw new TypeError(
      `${where}: key must be in the Fixora namespace fixora:{environment}:{purpose}:{entity}:{id}[:{version}]`,
    );
  }
}
