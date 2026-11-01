import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import { createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type LogSink,
  type Logger,
  createLogger,
  createStdoutSink,
  describeError,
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
  /** Called once the start line is logged; `main.ts` uses it to tell a start-up from a running process. */
  readonly onStarted?: () => void;
  /** Creates the Redis store; `createRedisStore` by default (a test wraps it to observe the close). */
  readonly createStore?: typeof createRedisStore;
  /** Creates the database handle; `createDatabase` by default (a test injects a fake, FIX-DEP-007 D4). */
  readonly createDatabase?: typeof createDatabase;
}

/**
 * The migration gate's wait and interval (FIX-DEP-007 D4, engineering values), as `fixora-worker`'s.
 * This service has no health check, so Railway has already retired the previous AI worker when the
 * gate refuses: the process exits non-zero and the Staging smoke check reports the crash (D5 check 5).
 */
export const MIGRATION_GATE = Object.freeze({ waitMs: 240_000, intervalMs: 5_000 });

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
 * Runs `body`, then `close`, and returns the body's outcome. A close that fails after a failed body
 * is logged and the body's error is kept, so a close error never replaces the original one.
 */
async function closing(
  body: () => Promise<void>,
  close: () => Promise<void>,
  logger: Logger,
  what: string,
): Promise<void> {
  try {
    await body();
  } catch (error) {
    try {
      await close();
    } catch (closeError) {
      logger.error(`fixora-ai-worker ${what} close failed`, describeError(closeError));
    }
    throw error;
  }
  await close();
}

/**
 * The `fixora-ai-worker` placeholder process (FIX-DEP-001, decision D10): load and validate the
 * configuration (runtime, database, redis), create the logger, the database handle (asserting the
 * schema baseline, never creating structure, then waiting at the migration gate of FIX-DEP-007 D4) and the Redis store, ping Redis, log the start line, wait
 * for the signal, then close the store and the database. A close error never replaces a start-up
 * error (it is logged), and `fixora-ai-worker stopped` is logged only after a successful start; a
 * signal before the start line is `main.ts`'s to handle (it exits at once). It consumes no queue and
 * does no AI or media work: that processing and its R2 and AI configuration have no owner yet. A configuration error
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
  const database = (options.createDatabase ?? createDatabase)({ config: config.database, logger });
  const createStore = options.createStore ?? createRedisStore;
  // a property, not a local: it is set inside the start-up closure below
  const progress = { started: false };
  try {
    await closing(
      async () => {
        try {
          await database.assertSchemas();
          // FIX-DEP-007 D4: never start against a ledger missing a migration this build carries
          await database.awaitMigrations({ ...MIGRATION_GATE, signal: options.signal });
        } catch (error) {
          logger.error('fixora-ai-worker failed to start', describeError(error));
          throw error;
        }
        // the store, not the BullMQ connection: nothing here consumes a queue
        const redis = createStore({ config: config.redis, logger });
        await closing(
          async () => {
            await redis.ping();
            logger.info('fixora-ai-worker started (placeholder: no AI or media processing)');
            progress.started = true;
            options.onStarted?.();
            await aborted(options.signal);
          },
          () => redis.close(),
          logger,
          'redis',
        );
      },
      () => database.close(),
      logger,
      'database',
    );
  } finally {
    if (progress.started) logger.info('fixora-ai-worker stopped');
  }
}
