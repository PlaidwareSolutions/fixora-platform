import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import { createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type LogSink,
  createLogger,
  createStdoutSink,
  serviceIdentityFrom,
} from '@fixora/platform-observability';
import {
  type TickResult,
  createOutboxDispatcher,
  dispatchSettingsFrom,
  outboxDispatchSection,
} from '@fixora/platform-outbox';
import {
  createBullmqEventPublisher,
  createQueueConnection,
  redisSection,
} from '@fixora/platform-queues';

export interface WorkerBootstrapOptions {
  /** The environment the process reads its configuration from; `process.env` in production. */
  readonly source: ConfigSource;
  /** Aborting it stops the dispatch loop; `startWorker` then closes everything and resolves. */
  readonly signal: AbortSignal;
  /** The log destination; standard output by default. */
  readonly sink?: LogSink;
  /** Called after every dispatch tick (a smoke test's hook). */
  readonly onTick?: (result: TickResult) => void;
}

/**
 * The `fixora-worker` process (FIX-EVT-003, decision D1): load and validate the configuration
 * (runtime, database, redis, outbox), create the logger, the database handle (asserting the schema
 * baseline, never creating structure), the queue connection and the publisher, run the outbox
 * dispatcher until the signal aborts, then close the publisher, the connection and the database.
 * A configuration error throws before anything is opened; nothing here reads a secret except the
 * two adapters that need it.
 */
export async function startWorker(options: WorkerBootstrapOptions): Promise<void> {
  const { config } = loadServerConfig({
    source: options.source,
    sections: [databaseSection, redisSection, outboxDispatchSection],
  });
  const settings = dispatchSettingsFrom(config.outbox);
  const logger = createLogger({
    identity: serviceIdentityFrom(config.runtime),
    sink: options.sink ?? createStdoutSink(),
  });
  const database = createDatabase({ config: config.database, logger });
  try {
    await database.assertSchemas();
    const connection = createQueueConnection({ config: config.redis, logger });
    try {
      const publisher = createBullmqEventPublisher({
        connection,
        environment: config.runtime.APP_ENV,
        logger,
      });
      try {
        const dispatcher = createOutboxDispatcher({
          database,
          publisher,
          logger,
          settings,
          ...(options.onTick === undefined ? {} : { onTick: options.onTick }),
        });
        logger.info('fixora-worker started: outbox dispatcher running', {
          poll_interval_ms: settings.pollIntervalMs,
          batch_size: settings.batchSize,
          max_attempts: settings.maxAttempts,
          backoff_base_ms: settings.backoffBaseMs,
          backoff_max_ms: settings.backoffMaxMs,
          publish_timeout_ms: settings.publishTimeoutMs,
        });
        await dispatcher.run(options.signal, settings.pollIntervalMs);
      } finally {
        await publisher.close();
      }
    } finally {
      await connection.close();
    }
  } finally {
    await database.close();
    logger.info('fixora-worker stopped');
  }
}
