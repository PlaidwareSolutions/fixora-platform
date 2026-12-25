import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { Redis } from 'ioredis';

import { REDIS_UNAVAILABLE } from './errors.js';

export interface QueueConnection {
  /** The client BullMQ is given; never used for the store's commands. */
  readonly client: Redis;
  /**
   * From the abort of `signal` on, nothing waits for a Redis that is away (G-PROD-004-6): when Redis
   * has left `STOP_CHECKS` checks in a row without an answer (about 2 seconds), this connection and
   * the copies BullMQ made of it are ended, so whatever waits on them fails and the process can close.
   * Until then a lost connection is tried again, and while Redis answers nothing changes: jobs in
   * flight finish and are acknowledged. A job that could not be acknowledged is delivered again after
   * the next start.
   */
  endOnStop(signal: AbortSignal): void;
  close(): Promise<void>;
}

export interface CreateQueueConnectionOptions {
  readonly config: { readonly REDIS_URL: SecretValue };
  readonly logger: Logger;
}

/** How long a graceful QUIT may take before the hard close; an implementation bound, not a setting. */
const QUIT_BOUND_MS = 1_000;
/**
 * How many checks in a row Redis may leave a stopping process without an answer; an implementation
 * bound too. Checks and not clock time: a process that was busy itself has not read the answer yet.
 */
const STOP_CHECKS = 8;
const STOP_CHECK_MS = 250;
const STOP_RETRY_MS = 100;

function isLogger(value: unknown): value is Logger {
  return isRecord(value) && typeof value.warn === 'function' && typeof value.error === 'function';
}

/**
 * The connection BullMQ requires (FIX-EVT-003, decision D5): its own `ioredis` instance from
 * `REDIS_URL` with `maxRetriesPerRequest: null`, which BullMQ demands and which the store's
 * connection deliberately does not have. Connection-level failures are logged once each through the
 * given `Logger`, never with the URL; `close()` ends the connection and stops reconnection.
 */
export function createQueueConnection(options: CreateQueueConnectionOptions): QueueConnection {
  if (
    !isRecord(options) ||
    !isRecord(options.config) ||
    !(options.config.REDIS_URL instanceof SecretValue)
  ) {
    throw new TypeError('createQueueConnection: config.REDIS_URL must be a SecretValue');
  }
  if (!isLogger(options.logger))
    throw new TypeError('createQueueConnection: logger must be a Logger');
  const { logger } = options;
  const client = new Redis(options.config.REDIS_URL.reveal(), {
    maxRetriesPerRequest: null,
    lazyConnect: true,
  });
  client.on('error', (error: unknown) => {
    logger.warn(
      'redis queue connection error',
      describeError(new AppError(REDIS_UNAVAILABLE, { cause: error })),
    );
  });
  let checking: ReturnType<typeof setInterval> | undefined;
  // Between two attempts there is no socket to end: a `disconnect` there (BullMQ makes one) only
  // cancels the next attempt, and the client never ends. During a stop it ends at once: an attempt
  // that is given up before it opens a socket.
  const endable = (each: Redis): Redis => {
    const disconnect = each.disconnect.bind(each);
    each.disconnect = (reconnect) => {
      const between =
        checking !== undefined && reconnect !== true && each.status === 'reconnecting';
      disconnect(reconnect);
      if (!between) return;
      each.connect().catch(() => undefined);
      disconnect();
    };
    return each;
  };
  // BullMQ gives each worker a copy for its blocking reads, and hands it to nobody else
  const clients = new Set<Redis>([endable(client)]);
  const duplicate = client.duplicate.bind(client);
  client.duplicate = (override) => {
    const copy = endable(duplicate(override));
    clients.add(copy);
    copy.once('end', () => clients.delete(copy));
    return copy;
  };
  let closed = false;
  const endWhenSilent = (): void => {
    if (closed || checking !== undefined) return;
    let missed = 0;
    let asking = false;
    let ending = false;
    const check = (): void => {
      // tried again soon: the usual pause between two attempts grows to the whole time of these checks
      for (const each of clients) each.options.retryStrategy = () => STOP_RETRY_MS;
      if (client.status === 'ready' && !asking) {
        asking = true;
        client
          .ping()
          .then(() => {
            missed = 0;
          })
          .catch(() => undefined)
          .finally(() => {
            asking = false;
          });
      }
      if (missed < STOP_CHECKS) {
        missed += 1;
        return;
      }
      if (!ending) {
        ending = true;
        logger.warn(
          'redis did not answer during the stop; its connections are ended',
          describeError(new AppError(REDIS_UNAVAILABLE)),
        );
      }
      for (const each of clients) {
        if (each.status !== 'end') each.disconnect();
      }
    };
    check();
    checking = setInterval(check, STOP_CHECK_MS);
  };
  return Object.freeze({
    client,
    endOnStop(signal: AbortSignal) {
      if (signal.aborted) endWhenSilent();
      else signal.addEventListener('abort', endWhenSilent, { once: true });
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(checking);
      // A graceful QUIT only on a ready connection, and only for a bounded time: on a connecting or
      // reconnecting client it would wait in the offline queue indefinitely. The hard close always follows.
      if (client.status === 'ready') {
        await Promise.race([
          client.quit().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, QUIT_BOUND_MS)),
        ]);
      }
      client.disconnect();
    },
  });
}
