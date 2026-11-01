import { isRecord } from '@fixora/shared-types';

export interface SetOptions {
  /** Write only when the key does not exist (the lease-lock primitive). */
  readonly onlyIfAbsent?: boolean;
}

/** What `incrementWithTtl` answers: the counter after the increment and its remaining lifetime. */
export interface IncrementResult {
  /** The counter's value after this increment; 1 for the first increment of a window. */
  readonly count: number;
  /** The counter's remaining lifetime in milliseconds (0 when it expires within the millisecond). */
  readonly ttlMs: number;
}

/**
 * The port every Redis use goes through (FIX-DATA-005, decision D4; adapter conventions of
 * FIX-PLAT-008). Capability-named commands over namespaced keys; every write carries a TTL, so no
 * durable value can exist in Redis through this port. Implementations: the ioredis adapter
 * (`createRedisStore`) and the in-memory store on `./testing`.
 */
export interface RedisStore {
  /** The value, or `null` when the key is absent or expired. */
  get(key: string): Promise<string | null>;
  /** Writes with an explicit TTL; `false` when `onlyIfAbsent` was set and the key existed. */
  setWithTtl(key: string, value: string, ttlMs: number, options?: SetOptions): Promise<boolean>;
  /** `true` when a key was removed. */
  delete(key: string): Promise<boolean>;
  /** Atomically removes the key only while it holds exactly `value`; `true` when removed. */
  deleteIfValue(key: string, value: string): Promise<boolean>;
  /**
   * Atomically adds one to the integer counter at `key` (FIX-SEC-002, decision D10): an absent key
   * starts at 1 with `ttlMs`; an existing counter keeps its expiry, so the window is fixed from the
   * first increment; a counter found without an expiry gets `ttlMs`, so no counter lives forever.
   * Answers the new count and the remaining lifetime from the same atomic step. Through the ioredis
   * adapter a call in flight when the connection drops is resent on reconnect, so one call may count
   * twice: a counter can over-state, never under-state (a limiter errs strict).
   */
  incrementWithTtl(key: string, ttlMs: number): Promise<IncrementResult>;
  /** Round trip to the server; rejects with `REDIS_UNAVAILABLE` when it cannot be reached. */
  ping(): Promise<void>;
  /** Releases the connection; idempotent. Every later command rejects with a `TypeError`: a closed store serves nothing. */
  close(): Promise<void>;
}

export function isRedisStore(value: unknown): value is RedisStore {
  return (
    isRecord(value) &&
    typeof value.get === 'function' &&
    typeof value.setWithTtl === 'function' &&
    typeof value.delete === 'function' &&
    typeof value.deleteIfValue === 'function' &&
    typeof value.incrementWithTtl === 'function' &&
    typeof value.ping === 'function' &&
    typeof value.close === 'function'
  );
}

/** A TTL is a positive, finite integer of milliseconds; nothing lives in Redis without one. */
export function assertTtl(ttlMs: unknown, where: string): asserts ttlMs is number {
  if (typeof ttlMs !== 'number' || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new TypeError(`${where}: ttlMs must be a positive integer number of milliseconds`);
  }
}

export function assertValue(value: unknown, where: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new TypeError(`${where}: value must be a string (serialisation is the caller's)`);
  }
}
