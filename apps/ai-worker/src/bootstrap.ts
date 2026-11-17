import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createDiagnosisApplication,
  governanceWithMediaLimits,
} from '@fixora/domain-diagnosis-ai/application';
import type { DiagnosisGovernance } from '@fixora/domain-diagnosis-ai/application';
import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import { createDatabase, databaseSection } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  type LogSink,
  type Logger,
  createLogExporter,
  createLogger,
  createStdoutSink,
  createTelemetry,
  describeError,
  serviceIdentityFrom,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import {
  type EventJobWorkerSettings,
  type QueueName,
  type RedisStore,
  createLock,
  createQueueConnection,
  createRedisStore,
  redisSection,
} from '@fixora/platform-queues';
import type { ObjectStore } from '@fixora/platform-storage';

import type { OrchestratorSettings } from './analysis/orchestrator.js';
import type { MultimodalReasoningProvider, SendConsentPort } from './analysis/ports.js';
import {
  type AiProviderSelection,
  aiProviderSelectionFrom,
  createRealProvider,
  diagnosisAiSection,
} from './analysis/real-provider/index.js';
import { diagnosisMediaSection, mediaLimitsFromConfig } from './media/limits-config.js';
import type { DerivedObjectWriter, MediaToolkit, TranscriptionProvider } from './media/ports.js';
import type { MediaPipelineSettings } from './media/pipeline.js';
import { type AnalysisJobsOptions, createMediaWorker } from './media/worker.js';

/**
 * What turns the orchestrator on beside the media jobs (FIX-DIAG-007 plan D-13, Part 2 plan P2-1).
 * Absent, no analysis runs. The provider is **chosen by configuration, not by this option**:
 * `DIAGNOSIS_AI_PROVIDER` (default `none`) selects the real adapter, and asking for analysis while it
 * is `none` is refused at start-up. `provider` is the explicit seam for the scripted fake of a test;
 * naming it while a real provider is selected is refused as ambiguous. A real provider needs
 * `consent` (the household's consents, re-read before every send) and gets its per-case lease from
 * the process's Redis.
 */
export interface AnalysisRequestOptions {
  readonly settings: OrchestratorSettings;
  readonly provider?: MultimodalReasoningProvider;
  readonly consent?: SendConsentPort;
  /** Test-only: the HTTP boundary of the real provider, so no test reaches the network. */
  readonly providerFetch?: typeof fetch;
}

/**
 * What turns the media jobs on (FIX-DIAG-006 plan D-14). Absent, the process is the unchanged
 * placeholder. No deployment passes it yet: it needs the `storage` variables on `fixora-ai-worker`,
 * FFmpeg in the image, a transcription vendor (OD-W2-01) and the founder's media limits (OD-W2-02).
 */
export interface MediaJobsOptions {
  readonly store: ObjectStore;
  readonly toolkit: MediaToolkit;
  readonly writer: DerivedObjectWriter;
  readonly transcription?: TranscriptionProvider;
  /** The governed limits and settings of the Diagnosis application; the placeholder refuses every asset. */
  readonly governance?: DiagnosisGovernance;
  readonly pipeline: MediaPipelineSettings;
  /** Turns the orchestrator on (FIX-DIAG-007); absent, only the media jobs run. No deployment passes it. */
  readonly analysis?: AnalysisRequestOptions;
  readonly worker: EventJobWorkerSettings;
  readonly queue?: QueueName;
  /** Test-only: a queue prefix replacing `fixora:{environment}:queue`. */
  readonly queuePrefix?: string;
  /** Test-only: the repository root the event contracts are read from. */
  readonly repositoryRoot?: string;
}

export interface AiWorkerBootstrapOptions {
  /** Turns the media jobs on; absent, this is the placeholder. */
  readonly media?: MediaJobsOptions;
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

/**
 * The analysis jobs a start-up composes, or `undefined` (none requested). The one place a provider
 * is chosen (Part 2 plan P2-1): fails closed on every combination that is not an explicit,
 * complete choice.
 */
export function resolveAnalysis(
  requested: AnalysisRequestOptions | undefined,
  selection: AiProviderSelection,
  context: {
    readonly redis: RedisStore;
    readonly environment: Parameters<typeof createLock>[1]['environment'];
    readonly jobTimeoutMs: number;
  },
): AnalysisJobsOptions | undefined {
  if (requested === undefined) return undefined;
  if (selection.provider === 'none') {
    if (requested.provider === undefined) {
      throw new TypeError(
        'fixora-ai-worker: analysis was requested but DIAGNOSIS_AI_PROVIDER is none; no provider is composed',
      );
    }
    // review N-3: an injected provider is a test seam and sends whatever it likes; never in production
    if (context.environment === 'production') {
      throw new TypeError('fixora-ai-worker: an injected AI provider is refused in production');
    }
    return {
      provider: requested.provider,
      settings: requested.settings,
      ...(requested.consent === undefined ? {} : { consent: requested.consent }),
    };
  }
  if (requested.provider !== undefined) {
    throw new TypeError(
      'fixora-ai-worker: a provider was passed while DIAGNOSIS_AI_PROVIDER selects one; refused as ambiguous',
    );
  }
  if (requested.consent === undefined) {
    throw new TypeError(
      'fixora-ai-worker: a real AI provider needs the consent port; nothing is sent without it',
    );
  }
  return {
    provider: createRealProvider(
      selection,
      requested.providerFetch === undefined ? {} : { fetch: requested.providerFetch },
    ),
    settings: requested.settings,
    consent: requested.consent,
    // the lease outlives nothing the job bound does not: the job is abandoned at jobTimeoutMs
    lease: createLock(context.redis, {
      environment: context.environment,
      entity: 'ai-analysis',
      leaseMs: context.jobTimeoutMs,
    }),
  };
}

/** The repository root above this module (`pnpm-workspace.yaml`), or a `TypeError`. */
function defaultRepositoryRoot(): string {
  const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
  if (root === undefined) {
    throw new TypeError(
      'fixora-ai-worker: no repository root (pnpm-workspace.yaml) above the worker',
    );
  }
  return root;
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
    sections: [databaseSection, redisSection, diagnosisAiSection, diagnosisMediaSection],
  });
  // fail closed before anything opens: a selected provider with a missing key or version, or in
  // production while the vendor terms are unsigned, is a configuration error (OD-W2-09)
  const aiSelection = aiProviderSelectionFrom(config.diagnosisAi, config.runtime.APP_ENV);
  // FIX-VS-002 F-1 (OD-W2-02): the decided limits; null while the keys are unset (admission refuses)
  const mediaLimits = mediaLimitsFromConfig(config.diagnosisMedia);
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
            const media = options.media;
            if (media === undefined) {
              logger.info('fixora-ai-worker started (placeholder: no AI or media processing)');
              progress.started = true;
              options.onStarted?.();
              await aborted(options.signal);
              return;
            }
            const analysis = resolveAnalysis(media.analysis, aiSelection, {
              redis,
              environment: config.runtime.APP_ENV,
              jobTimeoutMs: media.worker.jobTimeoutMs,
            });
            logger.info('fixora-ai-worker analysis', {
              ai_provider: aiSelection.provider,
              analysis: analysis === undefined ? 'off' : 'on',
            });
            const identity = serviceIdentityFrom(config.runtime);
            const telemetry = createTelemetry({ identity, exporter: createLogExporter(logger) });
            const contracts = loadEventContracts({
              repositoryRoot: media.repositoryRoot ?? defaultRepositoryRoot(),
            });
            const diagnosis = createDiagnosisApplication({
              database,
              logger,
              telemetry,
              outbox: createOutbox({ contracts }),
              objectStore: media.store,
              // an explicit governance (a test composition) wins; otherwise the configured limits
              governance: media.governance ?? governanceWithMediaLimits(mediaLimits),
              release: config.runtime.APP_ENV === 'production',
            });
            const connection = createQueueConnection({ config: config.redis, logger });
            try {
              const worker = createMediaWorker({
                database,
                logger,
                telemetry,
                connection,
                environment: config.runtime.APP_ENV,
                contracts,
                diagnosis,
                store: media.store,
                toolkit: media.toolkit,
                writer: media.writer,
                ...(media.transcription === undefined
                  ? {}
                  : { transcription: media.transcription }),
                pipeline: media.pipeline,
                ...(analysis === undefined ? {} : { analysis }),
                worker: media.worker,
                ...(media.queue === undefined ? {} : { queue: media.queue }),
                ...(media.queuePrefix === undefined ? {} : { prefix: media.queuePrefix }),
              });
              logger.info('fixora-ai-worker started (media processing)');
              progress.started = true;
              options.onStarted?.();
              await worker.run(options.signal);
            } finally {
              await connection.close();
            }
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
