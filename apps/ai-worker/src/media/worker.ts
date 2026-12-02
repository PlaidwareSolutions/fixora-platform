import { AI_WORKER_KEY, type DiagnosisApplication } from '@fixora/domain-diagnosis-ai/application';
import type { AppEnvironment } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import { type EventContracts, systemActorId } from '@fixora/platform-events';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import {
  type EventJobWorker,
  type EventJobWorkerSettings,
  type Lock,
  type QueueConnection,
  type QueueName,
  createEventJobWorker,
} from '@fixora/platform-queues';
import type { ObjectStore } from '@fixora/platform-storage';

import type { DerivedObjectWriter, MediaToolkit, TranscriptionProvider } from './ports.js';
import {
  type MediaPipelineSettings,
  assertJobTimeoutCoversSteps,
  createMediaPipeline,
} from './pipeline.js';
import {
  type OrchestratorSettings,
  assertJobTimeoutCoversAnalysis,
  createOrchestrator,
  createRouteOnlyOrchestrator,
} from '../analysis/orchestrator.js';
import type {
  AnalysisVersionSource,
  MultimodalReasoningProvider,
  SendConsentPort,
} from '../analysis/ports.js';
import { createRealProviderRolloutSource } from '../analysis/real-provider/index.js';
import { createCaseJobProcessor, isCaseSubmittedJob } from '../analysis/processor.js';
import { createMediaJobProcessor } from './processor.js';

/** The queue the media jobs run on (Initial Deployment Specification section 22). */
export const AI_MEDIA_QUEUE: QueueName = 'ai-media';

/**
 * What a composition supplies to turn the media jobs on (FIX-DIAG-006 plan D-14). Everything here is
 * a decision of the deployment, not of the code: the object store needs the `storage` variables on
 * `fixora-ai-worker`, the toolkit needs FFmpeg in the image, the transcription provider needs a
 * vendor (OD-W2-01), and the limits behind `diagnosis` are the founder's (OD-W2-02). Every operating
 * value is stated here and none has a default.
 */
/**
 * What turns the orchestrator on beside the media jobs (FIX-DIAG-007 plan D-13): the AI provider
 * port (a fake, or the real adapter of Part 2 that `startAiWorker` composes from `DIAGNOSIS_AI_PROVIDER`) and the engineering settings, none
 * of which has a default. Absent, `DIAGNOSTIC_CASE_SUBMITTED` is not handled here.
 */
export interface AnalysisJobsOptions {
  readonly provider: MultimodalReasoningProvider;
  readonly settings: OrchestratorSettings;
  /** The household's consents, re-read before every send (Part 2, AC-P2-05); required for a real provider. */
  readonly consent?: SendConsentPort;
  /** The per-case lease around the provider call (Part 2, AC-P2-04); composed for a real provider. */
  readonly lease?: Lock;
  /**
   * FIX-DIAG-011 (plan D-17): where each send reads its versions. `'active-rollout'` (what
   * `resolveAnalysis` composes for the real provider) reads this environment's active AI rollout
   * through the Diagnosis application; a source is a test seam; absent, none is read (a fake).
   */
  readonly versions?: AnalysisVersionSource | 'active-rollout';
}

/**
 * FIX-DIAG-009 (plan D-2): the route-only orchestration, composed while `DIAGNOSIS_AI_PROVIDER` is
 * `none`. It holds no provider and no provider settings; every case is driven to a person.
 */
export interface RouteOnlyJobsOptions {
  readonly mode: 'route-only';
}

export const isRouteOnly = (
  analysis: AnalysisJobsOptions | RouteOnlyJobsOptions,
): analysis is RouteOnlyJobsOptions => 'mode' in analysis;

export interface MediaWorkerOptions {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly connection: QueueConnection;
  readonly environment: AppEnvironment;
  readonly contracts: EventContracts;
  /** `createDiagnosisApplication(...)` with the process outbox, the database and the governed limits. */
  readonly diagnosis: DiagnosisApplication;
  readonly store: Pick<ObjectStore, 'signRead'>;
  readonly toolkit: MediaToolkit;
  readonly writer: DerivedObjectWriter;
  readonly transcription?: TranscriptionProvider;
  readonly pipeline: MediaPipelineSettings;
  /** Turns the orchestrator on (with a provider, or route-only); absent, nothing but the media jobs runs. */
  readonly analysis?: AnalysisJobsOptions | RouteOnlyJobsOptions;
  /** Concurrency, attempts, back-off, the job bound and retention of the event-job worker. */
  readonly worker: EventJobWorkerSettings;
  /** `ai-media` unless a test names another. */
  readonly queue?: QueueName;
  /** Test-only: a queue prefix replacing `fixora:{environment}:queue`. */
  readonly prefix?: string;
}

/**
 * The event-job worker of the media jobs: BullMQ's attempts, back-off and per-job timeout around
 * `createMediaJobProcessor`. The retry, back-off, timeout and terminal-failure behaviour of every
 * job is the platform worker's; the processor adds the admission consumer, the resumable steps and
 * the terminal failure record.
 */
export function createMediaWorker(options: MediaWorkerOptions): EventJobWorker {
  // a job bound inside the step bounds would abandon healthy runs (review m2); no default exists
  assertJobTimeoutCoversSteps(options.pipeline.stepTimeoutMs, options.worker.jobTimeoutMs);
  const pipeline = createMediaPipeline({
    database: options.database,
    diagnosis: options.diagnosis,
    store: options.store,
    toolkit: options.toolkit,
    writer: options.writer,
    ...(options.transcription === undefined ? {} : { transcription: options.transcription }),
    settings: options.pipeline,
    logger: options.logger,
    telemetry: options.telemetry,
  });
  const processor = createMediaJobProcessor({
    database: options.database,
    contracts: options.contracts,
    diagnosis: options.diagnosis,
    pipeline,
    logger: options.logger,
    telemetry: options.telemetry,
    statementTimeoutMs: options.worker.jobTimeoutMs,
  });
  const analysis = options.analysis;
  let orchestrator;
  if (analysis === undefined) orchestrator = undefined;
  else if (isRouteOnly(analysis)) {
    orchestrator = createRouteOnlyOrchestrator({
      database: options.database,
      diagnosis: options.diagnosis,
      logger: options.logger,
      telemetry: options.telemetry,
    });
  } else {
    orchestrator = createOrchestrator({
      database: options.database,
      diagnosis: options.diagnosis,
      store: options.store,
      provider: analysis.provider,
      settings: analysis.settings,
      ...(analysis.consent === undefined ? {} : { consent: analysis.consent }),
      ...(analysis.lease === undefined ? {} : { lease: analysis.lease }),
      ...(analysis.versions === undefined
        ? {}
        : {
            versions:
              analysis.versions === 'active-rollout'
                ? createRealProviderRolloutSource(() =>
                    options.diagnosis.queries.getActiveAiRollout({
                      actor: { type: 'system', id: systemActorId(AI_WORKER_KEY) },
                    }),
                  )
                : analysis.versions,
          }),
      logger: options.logger,
      telemetry: options.telemetry,
    });
    assertJobTimeoutCoversAnalysis(analysis.settings, options.worker.jobTimeoutMs);
  }
  const caseJobs =
    orchestrator === undefined
      ? undefined
      : createCaseJobProcessor({
          database: options.database,
          contracts: options.contracts,
          orchestrator,
          logger: options.logger,
          telemetry: options.telemetry,
        });
  return createEventJobWorker({
    connection: options.connection,
    environment: options.environment,
    logger: options.logger,
    settings: options.worker,
    queue: options.queue ?? AI_MEDIA_QUEUE,
    // one queue, two events: the case-submitted dispatch goes to the orchestrator when it is composed,
    // every other job to the media processor exactly as before
    process: (job) =>
      caseJobs !== undefined && isCaseSubmittedJob(job)
        ? caseJobs.process(job)
        : processor.process(job),
    onExhausted: (job, error) =>
      caseJobs !== undefined && isCaseSubmittedJob(job)
        ? caseJobs.onExhausted(job, error)
        : processor.onExhausted(job, error),
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
  });
}
