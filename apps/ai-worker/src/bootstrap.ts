import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import { createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type LogSink,
  createLogger,
  createStdoutSink,
  serviceIdentityFrom,
} from '@fixora/platform-observability';
import { createRedisStore, redisSection } from '@fixora/platform-queues';

export interface AiWorkerBootstrapOptions {
  /** The environment the process reads its configuration from; `process.env` in production. */
  readonly source: ConfigSource;
  /** Aborting it stops the placeholder; `startAiWorker` then closes everything and resolves. */
  readonly signal: AbortSignal;
  /** The log destination; standard output by default. */
  readonly sink?: LogSink;
}

/** Resolves once the signal has aborted; at once when it already has. */
function aborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * The `fixora-ai-worker` placeholder process (FIX-DEP-001, decision D10): load and validate the
 * configuration (runtime, database, redis), create the logger, the database handle (asserting the
 * schema baseline, never creating structure) and the Redis store, ping Redis, log the start line, wait
 * for the signal, then close the store and the database. It consumes no queue and does no AI or media
 * work: that processing and its R2 and AI configuration have no owner yet. A configuration error
 * throws before anything is opened; nothing here reads a secret except the two adapters that need it.
 */
export async function startAiWorker(options: AiWorkerBootstrapOptions): Promise<void> {
  const { config } = loadServerConfig({
    source: options.source,
    sections: [databaseSection, redisSection],
  });
  const logger = createLogger({
    identity: serviceIdentityFrom(config.runtime),
    sink: options.sink ?? createStdoutSink(),
  });
  const database = createDatabase({ config: config.database, logger });
  try {
    await database.assertSchemas();
    // the store, not the BullMQ connection: nothing here consumes a queue
    const redis = createRedisStore({ config: config.redis, logger });
    try {
      await redis.ping();
      logger.info('fixora-ai-worker started (placeholder: no AI or media processing)');
      await aborted(options.signal);
    } finally {
      await redis.close();
    }
  } finally {
    await database.close();
    logger.info('fixora-ai-worker stopped');
  }
}
