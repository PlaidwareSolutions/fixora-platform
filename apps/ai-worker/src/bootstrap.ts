import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDiagnosisApplication } from '@fixora/domain-diagnosis-ai/application';
import type { DiagnosisGovernance } from '@fixora/domain-diagnosis-ai/application';
import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import { LOCK_WAIT_MS, createDatabase, databaseSection } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  type LogSink,
  type Logger,
  createLogExporter,
  createLogger,
  createStdoutSink,
  type Telemetry,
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
import { type ObjectStore, optionalStorageSection } from '@fixora/platform-storage';

import type { OrchestratorSettings } from './analysis/orchestrator.js';
import type { MultimodalReasoningProvider, SendConsentPort } from './analysis/ports.js';
import {
  type AiProviderSelection,
  aiProviderSelectionFrom,
  createRealProvider,
  diagnosisAiSection,
} from './analysis/real-provider/index.js';
import {
  diagnosisMediaSection,
  governanceFor,
  mediaLimitsFromConfig,
} from './media/limits-config.js';
import type { DerivedObjectWriter, MediaToolkit, TranscriptionProvider } from './media/ports.js';
import type { MediaPipelineSettings } from './media/pipeline.js';
import {
  type MediaProcessingConfiguration,
  diagnosisProcessingSection,
  diagnosisProcessingSwitchSection,
  mediaProcessingFrom,
} from './media/processing-config.js';
import {
  type AnalysisJobsOptions,
  type RouteOnlyJobsOptions,
  createMediaWorker,
  isRouteOnly,
} from './media/worker.js';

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
 * placeholder. A test passes it directly; a deployment gets it only from `composeMedia` with
 * `DIAGNOSIS_PROCESSING=on` (FIX-DIAG-009): the `storage` variables, FFmpeg in the image and the
 * decided media limits (OD-W2-02). No transcription vendor is chosen (OD-W2-01), so none is passed.
 */
export interface MediaJobsOptions {
  readonly store: ObjectStore;
  readonly toolkit: MediaToolkit;
  readonly writer: DerivedObjectWriter;
  readonly transcription?: TranscriptionProvider;
  /** The governed limits and settings of the Diagnosis application; the placeholder refuses every asset. */
  readonly governance?: DiagnosisGovernance;
  readonly pipeline: MediaPipelineSettings;
  /**
   * Turns the orchestrator on (FIX-DIAG-007); absent, only the media jobs run. A deployment passes
   * only the route-only mode (FIX-DIAG-009), through `composeMedia`; a provider is a test's fake.
   */
  readonly analysis?: AnalysisRequestOptions | RouteOnlyJobsOptions;
  readonly worker: EventJobWorkerSettings;
  readonly queue?: QueueName;
  /** Test-only: a queue prefix replacing `fixora:{environment}:queue`. */
  readonly queuePrefix?: string;
  /** Test-only: the repository root the event contracts are read from. */
  readonly repositoryRoot?: string;
}

/**
 * Builds the media jobs of a switched-on start-up from its validated configuration (FIX-DIAG-009
 * plan D-4): the real store, toolkit and writer, and the route-only orchestration. `main.ts` passes
 * `composeMediaFromConfiguration`; a refusal (FFmpeg absent) is a `ConfigError`.
 */
export type MediaComposer = (
  processing: MediaProcessingConfiguration,
  context: { readonly logger: Logger },
) => Promise<MediaJobsOptions>;

export interface AiWorkerBootstrapOptions {
  /** Turns the media jobs on as a test composes them; absent, the configuration decides. */
  readonly media?: MediaJobsOptions;
  /**
   * Composes the media jobs when `DIAGNOSIS_PROCESSING` is `on`; never called otherwise, so with the
   * switch unset or `off` the process is the unchanged placeholder.
   */
  readonly composeMedia?: MediaComposer;
  /** The environment the process reads its configuration from; `process.env` in production. */
  readonly source: ConfigSource;
  /** Aborting it stops the placeholder; `startAiWorker` then closes everything and resolves. */
  readonly signal: AbortSignal;
  /** The log destination; standard output by default. */
  readonly sink?: LogSink;
  /** Called once with the process's telemetry; `main.ts` gives its error reporter to the last-resort handler. */
  readonly onTelemetry?: (telemetry: Telemetry) => void;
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
interface ResolveContext {
  readonly redis: RedisStore;
  readonly environment: Parameters<typeof createLock>[1]['environment'];
  readonly jobTimeoutMs: number;
}
export function resolveAnalysis(
  requested: AnalysisRequestOptions | undefined,
  selection: AiProviderSelection,
  context: ResolveContext,
): AnalysisJobsOptions | undefined;
export function resolveAnalysis(
  requested: AnalysisRequestOptions | RouteOnlyJobsOptions | undefined,
  selection: AiProviderSelection,
  context: ResolveContext,
): AnalysisJobsOptions | RouteOnlyJobsOptions | undefined;
export function resolveAnalysis(
  requested: AnalysisRequestOptions | RouteOnlyJobsOptions | undefined,
  selection: AiProviderSelection,
  context: ResolveContext,
): AnalysisJobsOptions | RouteOnlyJobsOptions | undefined {
  if (requested === undefined) return undefined;
  // FIX-DIAG-009 D-5: the route-only mode holds no provider and is composed only while none is
  // selected; it sends nothing anywhere, so it is not refused in production
  if ('mode' in requested) {
    if (selection.provider !== 'none') {
      throw new TypeError(
        'fixora-ai-worker: route-only orchestration composes no provider, and DIAGNOSIS_AI_PROVIDER selects one; refused',
      );
    }
    return { mode: 'route-only' };
  }
  const asked: AnalysisRequestOptions = requested;
  if (selection.provider === 'none') {
    if (asked.provider === undefined) {
      throw new TypeError(
        'fixora-ai-worker: analysis was requested but DIAGNOSIS_AI_PROVIDER is none; no provider is composed',
      );
    }
    // review N-3: an injected provider is a test seam and sends whatever it likes; never in production
    if (context.environment === 'production') {
      throw new TypeError('fixora-ai-worker: an injected AI provider is refused in production');
    }
    return {
      provider: asked.provider,
      settings: asked.settings,
      ...(asked.consent === undefined ? {} : { consent: asked.consent }),
    };
  }
  if (asked.provider !== undefined) {
    throw new TypeError(
      'fixora-ai-worker: a provider was passed while DIAGNOSIS_AI_PROVIDER selects one; refused as ambiguous',
    );
  }
  if (asked.consent === undefined) {
    throw new TypeError(
      'fixora-ai-worker: a real AI provider needs the consent port; nothing is sent without it',
    );
  }
  return {
    provider: createRealProvider(
      selection,
      asked.providerFetch === undefined ? {} : { fetch: asked.providerFetch },
    ),
    settings: asked.settings,
    consent: asked.consent,
    // FIX-DIAG-011 D-17: every send runs as this environment's active AI rollout; none, a set this
    // adapter does not run, or an unreadable record sends nothing and a person reviews the case
    versions: 'active-rollout',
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
 * signal before the start line is `main.ts`'s to handle (it exits at once). Unless
 * `DIAGNOSIS_PROCESSING` is `on` (FIX-DIAG-009), it consumes no queue and does no AI or media work.
 * A configuration error throws before anything is opened, and so does an unusable FFmpeg when the
 * switch is on; nothing here reads a secret except the adapters that need it.
 */
export async function startAiWorker(options: AiWorkerBootstrapOptions): Promise<void> {
  const { config } = loadServerConfig({
    source: options.source,
    sections: [
      databaseSection,
      redisSection,
      diagnosisAiSection,
      diagnosisMediaSection,
      diagnosisProcessingSwitchSection,
    ],
  });
  // fail closed before anything opens: a selected provider with a missing key or version, or in
  // production while the vendor terms are unsigned, is a configuration error (OD-W2-09)
  const aiSelection = aiProviderSelectionFrom(config.diagnosisAi, config.runtime.APP_ENV);
  // FIX-VS-002 F-1 (OD-W2-02): the decided limits; null while the keys are unset (admission refuses)
  const mediaLimits = mediaLimitsFromConfig(config.diagnosisMedia);
  // FIX-DIAG-009 D-4 (security review M5): with the switch unset or off nothing else is read, so the
  // placeholder ignores every storage and processing key. Only with the switch on are they loaded
  // and validated, and then a missing key, the limits, a provider or production refuse here by key
  let processing: MediaProcessingConfiguration | undefined;
  if (config.diagnosisProcessingSwitch.DIAGNOSIS_PROCESSING === 'on') {
    const switched = loadServerConfig({
      source: options.source,
      sections: [optionalStorageSection, diagnosisProcessingSection],
    }).config;
    processing = mediaProcessingFrom({
      environment: config.runtime.APP_ENV,
      processing: switched.diagnosisProcessing,
      storage: switched.storage,
      limits: mediaLimits,
      aiProvider: aiSelection.provider,
    });
  }
  if (processing !== undefined) {
    if (options.media !== undefined) {
      throw new TypeError(
        'fixora-ai-worker: DIAGNOSIS_PROCESSING is on and a media composition was passed; refused as ambiguous',
      );
    }
    if (options.composeMedia === undefined) {
      throw new TypeError(
        'fixora-ai-worker: DIAGNOSIS_PROCESSING is on but this start-up has no media composer',
      );
    }
  }
  const logger = createLogger({
    identity: serviceIdentityFrom(config.runtime),
    sink: options.sink ?? createStdoutSink(),
  });
  // the real store, toolkit and writer, before anything opens: an unusable FFmpeg refuses here
  const configured =
    processing === undefined ? undefined : await options.composeMedia?.(processing, { logger });
  const database = (options.createDatabase ?? createDatabase)({
    lockWaitMs: LOCK_WAIT_MS.JOB,
    config: config.database,
    logger,
  });
  const createStore = options.createStore ?? createRedisStore;
  // a property, not a local: it is set inside the start-up closure below
  const progress = { started: false };
  try {
    await closing(
      async () => {
        try {
          await database.assertSchemas();
          // FIX-DEP-007 D4: never start against a ledger missing a migration this build carries;
          // FIX-DEP-008 D-3: in Production never against a ledger ahead of it either
          await database.awaitMigrations({
            ...MIGRATION_GATE,
            signal: options.signal,
            refuseAhead: config.runtime.APP_ENV === 'production',
          });
        } catch (error) {
          logger.error('fixora-ai-worker failed to start', describeError(error));
          throw error;
        }
        // the store, not the BullMQ connection: nothing here consumes a queue
        const redis = createStore({ config: config.redis, logger });
        await closing(
          async () => {
            await redis.ping();
            const media = options.media ?? configured;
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
              analysis:
                analysis === undefined ? 'off' : isRouteOnly(analysis) ? 'route-only' : 'on',
            });
            const identity = serviceIdentityFrom(config.runtime);
            const telemetry = createTelemetry({ identity, exporter: createLogExporter(logger) });
            options.onTelemetry?.(telemetry);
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
              governance: governanceFor(media.governance, mediaLimits),
              release: config.runtime.APP_ENV === 'production',
              // FIX-DIAG-011 D-17: the worker reads the rollout record of its own environment
              environment: config.runtime.APP_ENV,
            });
            const connection = createQueueConnection({ config: config.redis, logger });
            connection.endOnStop(options.signal); // G-PROD-004-6: a stop never waits for Redis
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
