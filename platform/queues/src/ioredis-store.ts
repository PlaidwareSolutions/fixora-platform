import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { Redis } from 'ioredis';

import { REDIS_COMMAND_FAILED, REDIS_UNAVAILABLE, normalizeRedisFailure } from './errors.js';
import { assertRedisKey } from './keys.js';
import {
  type IncrementResult,
  type RedisStore,
  type SetOptions,
  assertTtl,
  assertValue,
} from './store.js';

/**
 * The commands the adapter uses, as the client exposes them. Internal: it lets the adapter's
 * mapping be tested over a stand-in; production composes it over `ioredis` through
 * `createRedisStore`.
 */
export interface RedisCommandClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, px: 'PX', ttlMs: number, nx?: 'NX'): Promise<string | null>;
  del(key: string): Promise<number>;
  eval(script: string, numberOfKeys: number, key: string, value: string): Promise<unknown>;
  ping(): Promise<string>;
  /** The client's connection state; `ready` when commands flow. */
  readonly status: string;
  /** Graceful close: waits for replies, then ends the connection. */
  quit(): Promise<unknown>;
  /** Hard close: ends the connection now and stops any reconnection. */
  disconnect(): void;
}

/** How long a graceful QUIT may take before the hard close; an implementation bound, not a setting. */
const QUIT_BOUND_MS = 1_000;

/** Deletes the key only while it holds exactly the given value; atomic on the server. */
export const COMPARE_AND_DELETE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/**
 * The fixed-window counter (FIX-SEC-002, decision D10), atomic on the server: INCR, then PEXPIRE only
 * when the key has no expiry (a new counter, or one written without a TTL, which is repaired), then
 * the count and the remaining lifetime in one reply. Replicas sharing Redis therefore count together
 * and never race a get-then-set.
 */
export const INCREMENT_WITH_TTL_SCRIPT = [
  "local count = redis.call('incr', KEYS[1])",
  "local ttl = redis.call('pttl', KEYS[1])",
  "if ttl < 0 then redis.call('pexpire', KEYS[1], ARGV[1]) ttl = tonumber(ARGV[1]) end",
  'return {count, ttl}',
].join('\n');

/** The script's reply as the port answers it; anything else is a failed command. */
function readIncrementReply(reply: unknown): IncrementResult {
  if (Array.isArray(reply) && reply.length === 2) {
    const [count, ttlMs] = reply as unknown[];
    if (
      typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count >= 1 &&
      typeof ttlMs === 'number' &&
      Number.isSafeInteger(ttlMs) &&
      ttlMs >= 0
    ) {
      return Object.freeze({ count, ttlMs });
    }
  }
  throw new AppError(REDIS_COMMAND_FAILED);
}

export function createRedisStoreOverClient(client: RedisCommandClient): RedisStore {
  const run = async <T>(command: () => Promise<T>): Promise<T> => {
    try {
      return await command();
    } catch (error) {
      throw normalizeRedisFailure(error);
    }
  };
  let closed = false;
  const assertOpen = (where: string): void => {
    if (closed) throw new TypeError(`${where}: the store is closed; create a new one`);
  };
  const store: RedisStore = {
    async get(key) {
      assertOpen('store.get');
      assertRedisKey(key, 'store.get');
      return run(() => client.get(key));
    },
    async setWithTtl(key, value, ttlMs, options?: SetOptions) {
      assertOpen('store.setWithTtl');
      assertRedisKey(key, 'store.setWithTtl');
      assertValue(value, 'store.setWithTtl');
      assertTtl(ttlMs, 'store.setWithTtl');
      const reply = await run(() =>
        options?.onlyIfAbsent === true
          ? client.set(key, value, 'PX', ttlMs, 'NX')
          : client.set(key, value, 'PX', ttlMs),
      );
      return reply === 'OK';
    },
    async delete(key) {
      assertOpen('store.delete');
      assertRedisKey(key, 'store.delete');
      return (await run(() => client.del(key))) === 1;
    },
    async deleteIfValue(key, value) {
      assertOpen('store.deleteIfValue');
      assertRedisKey(key, 'store.deleteIfValue');
      assertValue(value, 'store.deleteIfValue');
      return (await run(() => client.eval(COMPARE_AND_DELETE_SCRIPT, 1, key, value))) === 1;
    },
    async incrementWithTtl(key, ttlMs) {
      assertOpen('store.incrementWithTtl');
      assertRedisKey(key, 'store.incrementWithTtl');
      assertTtl(ttlMs, 'store.incrementWithTtl');
      return readIncrementReply(
        await run(() => client.eval(INCREMENT_WITH_TTL_SCRIPT, 1, key, String(ttlMs))),
      );
    },
    async ping() {
      assertOpen('store.ping');
      await run(() => client.ping());
    },
    async close() {
      if (closed) return;
      closed = true;
      // A graceful QUIT only on a ready connection, and only for a bounded time: on a connecting or
      // reconnecting client it would wait in the offline queue indefinitely. The hard close always
      // follows and stops the reconnection timer, so a closed store holds nothing open.
      if (client.status === 'ready') {
        await Promise.race([
          client.quit().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, QUIT_BOUND_MS)),
        ]);
      }
      client.disconnect();
    },
  };
  return Object.freeze(store);
}

export interface CreateRedisStoreOptions {
  /** The `redis` configuration section values; `REDIS_URL` is revealed exactly here. */
  readonly config: { readonly REDIS_URL: SecretValue };
  /** Connection-level failures are reported here as `REDIS_UNAVAILABLE`, never with the URL. */
  readonly logger: Logger;
  /**
   * Upper bound on any single command, in milliseconds, after which it fails as
   * `REDIS_UNAVAILABLE`; without it a command on a half-open connection waits for the reply. There
   * is no default: the bootstrap that wires a readiness probe states it.
   */
  readonly commandTimeoutMs?: number;
}

function isLogger(value: unknown): value is Logger {
  return isRecord(value) && typeof value.warn === 'function' && typeof value.error === 'function';
}

/**
 * The ioredis adapter (decision D5): the only module that imports the client. Lazy connection on
 * the first command; a command waits through one reconnection attempt and then fails as
 * `REDIS_UNAVAILABLE`; reconnection continues in the background with the client's default
 * back-off, and each connection-level failure is logged once through the given `Logger` (the
 * failure's code and description only; never the URL). TLS is selected by a `rediss://` URL.
 * This connection is for the store's commands; BullMQ opens its own from `REDIS_URL` with the
 * options it requires (`maxRetriesPerRequest: null`), which is the dispatcher's concern.
 */
export function createRedisStore(options: CreateRedisStoreOptions): RedisStore {
  if (
    !isRecord(options) ||
    !isRecord(options.config) ||
    !(options.config.REDIS_URL instanceof SecretValue)
  ) {
    throw new TypeError('createRedisStore: config.REDIS_URL must be a SecretValue');
  }
  if (!isLogger(options.logger)) {
    throw new TypeError('createRedisStore: logger must be a Logger');
  }
  if (
    options.commandTimeoutMs !== undefined &&
    (!Number.isSafeInteger(options.commandTimeoutMs) || options.commandTimeoutMs <= 0)
  ) {
    throw new TypeError(
      'createRedisStore: commandTimeoutMs must be a positive integer number of milliseconds',
    );
  }
  const { logger } = options;
  const client = new Redis(options.config.REDIS_URL.reveal(), {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    ...(options.commandTimeoutMs === undefined ? {} : { commandTimeout: options.commandTimeoutMs }),
  });
  client.on('error', (error: unknown) => {
    // Observed and reported here, so a connection failure is diagnosable even when no command is
    // in flight; the failure reaches callers through the commands it fails.
    logger.warn(
      'redis connection error',
      describeError(new AppError(REDIS_UNAVAILABLE, { cause: error })),
    );
  });
  return createRedisStoreOverClient(client);
}
