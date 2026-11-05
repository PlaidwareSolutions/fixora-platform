import type { DiagnosisApplication } from '@fixora/domain-diagnosis-ai/application';
import type { AppEnvironment } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import type { EventContracts } from '@fixora/platform-events';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import {
  type EventJobWorker,
  type EventJobWorkerSettings,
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
  return createEventJobWorker({
    connection: options.connection,
    environment: options.environment,
    logger: options.logger,
    settings: options.worker,
    queue: options.queue ?? AI_MEDIA_QUEUE,
    process: (job) => processor.process(job),
    onExhausted: (job, error) => processor.onExhausted(job, error),
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
  });
}
