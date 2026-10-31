import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { Redis } from 'ioredis';

import { REDIS_UNAVAILABLE } from './errors.js';

export interface QueueConnection {
  /** The client BullMQ is given; never used for the store's commands. */
  readonly client: Redis;
  close(): Promise<void>;
}

export interface CreateQueueConnectionOptions {
  readonly config: { readonly REDIS_URL: SecretValue };
  readonly logger: Logger;
}

/** How long a graceful QUIT may take before the hard close; an implementation bound, not a setting. */
const QUIT_BOUND_MS = 1_000;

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
  let closed = false;
  return Object.freeze({
    client,
    async close() {
      if (closed) return;
      closed = true;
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
