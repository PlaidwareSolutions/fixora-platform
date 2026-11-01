import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type LogSink,
  type TelemetryExporter,
  createLogger,
  createLogExporter,
  createStdoutSink,
  createTelemetry,
  serviceIdentityFrom,
  singleFlight,
} from '@fixora/platform-observability';
import {
  type TickResult,
  createOutboxDispatcher,
  dispatchSettingsFrom,
  outboxDispatchSection,
  readOutboxHealth,
} from '@fixora/platform-outbox';
import {
  createBullmqEventPublisher,
  createQueueConnection,
  REDIS_UNAVAILABLE,
  createQueueDepthReader,
  redisSection,
} from '@fixora/platform-queues';

import { workerHealthSection, workerHealthSettingsFrom } from './config.js';
import { tickRecorder, workflowHealthSampler } from './telemetry.js';
import { type WorkerHealthServer, startWorkerHealthServer } from './health.js';

export interface WorkerBootstrapOptions {
  /** The environment the process reads its configuration from; `process.env` in production. */
  readonly source: ConfigSource;
  /** Aborting it stops the dispatch loop; `startWorker` then closes everything and resolves. */
  readonly signal: AbortSignal;
  /** The log destination; standard output by default. */
  readonly sink?: LogSink;
  /** Called after every dispatch tick (a smoke test's hook). */
  readonly onTick?: (result: TickResult) => void;
  /** Called with the private health listener's port once it listens (FIX-OBS-001; tests). */
  readonly onHealthListening?: (port: number) => void;
  /** The telemetry destination; the log at `debug` by default (a smoke test's hook). */
  readonly telemetryExporter?: TelemetryExporter;
}

/**
 * The `fixora-worker` process (FIX-EVT-003, decision D1): load and validate the configuration
 * (runtime, database, redis, outbox), create the logger, the database handle (asserting the schema
 * baseline, never creating structure), the queue connection and the publisher, run the outbox
 * dispatcher until the signal aborts, sampling the workflow health at its poll interval (FIX-OBS-003),
 * then close the publisher, the connection and the database.
 * A configuration error throws before anything is opened; nothing here reads a secret except the
 * two adapters that need it.
 */
export async function startWorker(options: WorkerBootstrapOptions): Promise<void> {
  const { config } = loadServerConfig({
    source: options.source,
    sections: [databaseSection, redisSection, outboxDispatchSection, workerHealthSection],
  });
  const settings = dispatchSettingsFrom(config.outbox);
  const healthSettings = workerHealthSettingsFrom(config.worker_health);
  const identity = serviceIdentityFrom(config.runtime);
  const logger = createLogger({
    identity,
    sink: options.sink ?? createStdoutSink(),
  });
  const database = createDatabase({ config: config.database, logger });
  // FIX-OBS-002: the Day-1 sink is the log at debug until the owner selects a vendor
  const telemetry = createTelemetry({
    identity,
    exporter: options.telemetryExporter ?? createLogExporter(logger),
  });
  const recordTick = tickRecorder(telemetry);
  try {
    await database.assertSchemas();
    const connection = createQueueConnection({ config: config.redis, logger });
    try {
      const publisher = createBullmqEventPublisher({
        connection,
        environment: config.runtime.APP_ENV,
        logger,
      });
      const depth = createQueueDepthReader({
        connection,
        environment: config.runtime.APP_ENV,
        logger,
      });
      // FIX-OBS-003: workflow health gauges, sampled at the dispatch poll interval whether or not a
      // tick succeeds, so a database outage still records the queue depth and logs the failed read
      const sampler = workflowHealthSampler({
        telemetry,
        readOutbox: () => database.transaction((tx) => readOutboxHealth(tx)),
        // while Redis reconnects a read would only wait in the client's offline queue
        readQueues: () =>
          publisher.isAvailable() ? depth.read() : Promise.reject(new AppError(REDIS_UNAVAILABLE)),
        readTimeoutMs: settings.publishTimeoutMs,
        logger,
      });
      try {
        const dispatcher = createOutboxDispatcher({
          database,
          publisher,
          logger,
          settings,
          onTick: (result) => {
            recordTick(result); // FIX-OBS-002
            options.onTick?.(result);
          },
        });
        logger.info('fixora-worker started: outbox dispatcher running', {
          poll_interval_ms: settings.pollIntervalMs,
          batch_size: settings.batchSize,
          max_attempts: settings.maxAttempts,
          backoff_base_ms: settings.backoffBaseMs,
          backoff_max_ms: settings.backoffMaxMs,
          publish_timeout_ms: settings.publishTimeoutMs,
        });
        let running = true;
        let health: WorkerHealthServer | undefined;
        sampler.sample();
        const sampling = setInterval(() => {
          sampler.sample();
        }, settings.pollIntervalMs);
        try {
          if (healthSettings !== undefined) {
            // private only (Deployment Manifest section 11): never published by the platform
            health = await startWorkerHealthServer({
              port: healthSettings.port,
              checkTimeoutMs: healthSettings.checkTimeoutMs,
              alive: () => running,
              // single-flight: neither probe observes its abort, so at most one runs at a time
              checks: [
                singleFlight({ name: 'database', run: () => database.ping() }),
                singleFlight({
                  name: 'redis',
                  run: () => connection.client.ping().then(() => undefined),
                }),
              ],
              logger,
            });
            logger.info('fixora-worker health listener started', { health_port: health.port });
            options.onHealthListening?.(health.port);
          }
          await dispatcher.run(options.signal, settings.pollIntervalMs);
        } finally {
          running = false;
          clearInterval(sampling);
          await health?.close();
        }
      } finally {
        await sampler.drain(); // a sample still reading must finish before its handles close
        await depth.close();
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
