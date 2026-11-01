import { createHash } from 'node:crypto';

import type { AppEnvironment } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  type RedisStore,
  assertEnvironment,
  assertKeySegment,
  isRedisStore,
  redisKey,
} from '@fixora/platform-queues';
import { isRecord } from '@fixora/shared-types';

import { RATE_LIMIT_UNAVAILABLE } from './errors.js';

/**
 * One bucket's allowance: at most `limit` requests per fixed window of `windowMs` milliseconds. The
 * values are the caller's: no source fixes a number, so this package holds no default (OD-SEC-002-01,
 * OD-10).
 */
export interface RateLimitRule {
  readonly limit: number;
  readonly windowMs: number;
}

/**
 * Who is counted: the verified identity of an authenticated request, as the authentication port
 * gives it (`AuthIdentity` of `@fixora/platform-auth` has this shape). Only its digest reaches Redis.
 */
export interface RateLimitIdentity {
  readonly provider: string;
  readonly subject: string;
}

/** The answer for one request: counted and allowed, or over the limit with the whole seconds to wait. */
export type RateLimitDecision =
  | { readonly outcome: 'allowed' }
  | { readonly outcome: 'limited'; readonly retryAfterSeconds: number };

export interface RateLimiterOptions {
  /** The Redis port; counters are written under the `rate-limit` purpose with the window as TTL. */
  readonly store: RedisStore;
  /** The runtime `APP_ENV`, the key's environment segment. */
  readonly environment: AppEnvironment;
  /** One rule per bucket name; a bucket is a lower-case key segment. At least one. */
  readonly rules: Readonly<Record<string, RateLimitRule>>;
}

export interface RateLimiter {
  /** The buckets this limiter has a rule for, so a composition can refuse a route bound to another. */
  readonly buckets: readonly string[];
  /**
   * Counts one request of `identity` in `bucket`. Resolves `allowed` while the window's count is
   * within the limit and `limited` beyond it. Rejects with a `TypeError` for an unknown bucket or a
   * malformed identity (programming errors), and with `RATE_LIMIT_UNAVAILABLE` when the store fails:
   * never `allowed` on a failure (decision D13).
   */
  hit(bucket: string, identity: RateLimitIdentity): Promise<RateLimitDecision>;
}

const ALLOWED: RateLimitDecision = Object.freeze({ outcome: 'allowed' });

/** The identity's key segment: SHA-256 of provider, NUL, subject, in lower-case hex (decision D11). */
function identityDigest(identity: RateLimitIdentity): string {
  return createHash('sha256')
    .update(identity.provider, 'utf8')
    .update('\0', 'utf8')
    .update(identity.subject, 'utf8')
    .digest('hex');
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isIdentity(value: unknown): value is RateLimitIdentity {
  // The provider may not contain the separator, so two identities never share a digest input.
  return (
    isRecord(value) &&
    typeof value.provider === 'string' &&
    value.provider !== '' &&
    !value.provider.includes('\0') &&
    typeof value.subject === 'string' &&
    value.subject !== ''
  );
}

function isIncrementResult(value: unknown): value is { count: number; ttlMs: number } {
  return (
    isRecord(value) &&
    isPositiveInteger(value.count) &&
    typeof value.ttlMs === 'number' &&
    Number.isSafeInteger(value.ttlMs) &&
    value.ttlMs >= 0
  );
}

/**
 * The fixed-window rate limiter (FIX-SEC-002, decisions D10, D11 and D13). Each request increments
 * `fixora:{environment}:rate-limit:{bucket}:{digest}` atomically through `incrementWithTtl`; the
 * first increment of a window sets its expiry, so replicas sharing Redis count together. A fixed
 * window lets up to twice the limit through across a window boundary (documented, risk 4). An
 * idempotent replay is a request like any other and counts. Misconfiguration throws a `TypeError`
 * that never repeats a value.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  if (!isRecord(options)) throw new TypeError('createRateLimiter: options must be an object');
  if (!isRedisStore(options.store)) {
    throw new TypeError('createRateLimiter: store must be a RedisStore with incrementWithTtl');
  }
  assertEnvironment(options.environment, 'createRateLimiter');
  if (!isRecord(options.rules) || Object.keys(options.rules).length === 0) {
    throw new TypeError('createRateLimiter: rules must name at least one bucket');
  }
  const { store, environment } = options;
  const rules = new Map<string, RateLimitRule>();
  for (const [bucket, rule] of Object.entries(options.rules)) {
    assertKeySegment(bucket, 'a bucket name', 'createRateLimiter');
    if (!isRecord(rule) || !isPositiveInteger(rule.limit) || !isPositiveInteger(rule.windowMs)) {
      throw new TypeError(
        `createRateLimiter: the rule of bucket ${bucket} must be { limit, windowMs } with positive integers`,
      );
    }
    rules.set(bucket, Object.freeze({ limit: rule.limit, windowMs: rule.windowMs }));
  }

  const limiter: RateLimiter = {
    buckets: Object.freeze([...rules.keys()]),
    async hit(bucket, identity) {
      const rule = typeof bucket === 'string' ? rules.get(bucket) : undefined;
      if (rule === undefined) {
        throw new TypeError('rateLimiter.hit: the bucket has no rule in this limiter');
      }
      if (!isIdentity(identity)) {
        throw new TypeError(
          'rateLimiter.hit: identity must be { provider, subject } with non-empty strings',
        );
      }
      const key = redisKey(environment, {
        purpose: 'rate-limit',
        entity: bucket,
        id: identityDigest(identity),
      });
      let counted: unknown;
      try {
        counted = await store.incrementWithTtl(key, rule.windowMs);
      } catch (cause) {
        if (cause instanceof TypeError) throw cause; // a closed store or a bad key: a composition fault
        throw new AppError(RATE_LIMIT_UNAVAILABLE, { cause });
      }
      if (!isIncrementResult(counted)) throw new AppError(RATE_LIMIT_UNAVAILABLE);
      if (counted.count <= rule.limit) return ALLOWED;
      return Object.freeze({
        outcome: 'limited',
        retryAfterSeconds: Math.max(1, Math.ceil(counted.ttlMs / 1000)),
      });
    },
  };
  return Object.freeze(limiter);
}
