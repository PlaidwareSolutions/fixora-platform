import type { EventEnvelope } from '@fixora/event-types';
import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  MEDIA_UPLOADED_CONSUMER,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { type EventContracts, systemActorId, validateEvent } from '@fixora/platform-events';
import { consumeOnce, consumerOperation } from '@fixora/platform-idempotency';
import {
  type Logger,
  type Telemetry,
  continueCorrelation,
  defineCounter,
  defineHistogram,
  runWithContext,
} from '@fixora/platform-observability';
import { recordJobFailure, resolveJobFailure } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { isRecord } from '@fixora/shared-types';

import type { MediaJobStep } from '@fixora/domain-diagnosis-ai/application';
import { MEDIA_JOB_STEPS } from '@fixora/domain-diagnosis-ai/application';
import { type MediaPipeline, type PipelineOutcome, isMediaStepError } from './pipeline.js';

/** The consumed event (FIX-DIAG-004): its machine type. */
export const MEDIA_UPLOADED_EVENT_TYPE = 'fixora.diagnosis_ai.media_uploaded';

/**
 * Terminal failures and queue wait (FIX-DIAG-006 review, Observability). The alert on the terminal
 * counter is the operator's to set: no threshold lives here (it is an open decision, plan section 6).
 */
export const MEDIA_JOBS_EXHAUSTED_COUNTER = defineCounter({
  name: 'diagnosis.media_jobs_exhausted',
  unit: '1',
  description: 'Media jobs that ran out of attempts or time (a terminal failure)',
  labels: ['step'],
});
export const MEDIA_JOB_WAIT = defineHistogram({
  name: 'diagnosis.media_job_wait',
  unit: 'ms',
  description:
    'Time from the event being recorded to the first attempt of its media job starting (queue wait)',
  labels: [],
});

/** The `job_type` of a job failure of one step: `ai-media:ValidateMedia` and so on. */
export const mediaJobType = (step: MediaJobStep): string => `ai-media:${step}`;
/** The `job_type` of a job that is not a valid `MEDIA_UPLOADED` dispatch. */
export const MEDIA_ROUTER_JOB_TYPE = 'ai-media-router';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTRACT_VIOLATION = 'EVENT_CONTRACT_VIOLATION';
const OUTBOX_MATCH_SQL =
  'SELECT 1 FROM platform.outbox_events WHERE id = $1 AND event_type = $2 AND event_version = $3 AND aggregate_type = $4 AND aggregate_id = $5 AND payload_json = $6::jsonb';

export interface MediaJobProcessorOptions {
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly contracts: EventContracts;
  readonly diagnosis: DiagnosisApplication;
  readonly pipeline: MediaPipeline;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The consumer transaction's statement and lock timeout, in milliseconds (the job bound). */
  readonly statementTimeoutMs: number;
  readonly clock?: () => Date;
}

export interface MediaJobProcessor {
  process(job: EventJob): Promise<void>;
  onExhausted(job: EventJob, error: unknown): Promise<void>;
}

const codeOf = (error: unknown): string => (isAppError(error) ? error.code : 'UNKNOWN');

/**
 * The handlers an event-job worker on the `ai-media` queue runs (FIX-DIAG-006 plan D-2, D-11). For a
 * delivered `MEDIA_UPLOADED`:
 *
 * 1. the envelope is validated against the registered contract and must match the outbox row
 *    (Redis is non-authoritative); anything else is recorded once in `platform.job_failures`
 *    (`ai-media-router`, `EVENT_CONTRACT_VIOLATION`) and never applied or retried;
 * 2. the admission consumer `diagnosis.media-uploaded` runs under `consumeOnce` in a transaction of
 *    its own, continued from the event's correlation: a duplicate delivery admits nothing twice;
 * 3. the pipeline runs the jobs, outside any held transaction, resuming from what is recorded.
 *
 * A failure rethrows, so the event-job worker retries with its back-off and timeout. The last
 * attempt's failure, or the stall limit, reaches `onExhausted`, which in one transaction records the
 * failure of the step that failed (`ai-media:<Step>`, the event id, the asset, the cause's stable
 * code) and fails the asset through `CompleteMediaProcessing`, which appends the event: an asset is
 * never left `PROCESSING` after a terminal outcome. A later success resolves the failure row.
 * One log line per outcome carries closed values only, never a payload, key or link.
 */
export function createMediaJobProcessor(options: MediaJobProcessorOptions): MediaJobProcessor {
  const { database, contracts, diagnosis, pipeline, statementTimeoutMs } = options;
  const logger = options.logger.child({ component: 'media-job-processor' });
  const clock = options.clock ?? (() => new Date());
  const consumer = diagnosis.consumers.find((c) => c.name === MEDIA_UPLOADED_CONSUMER);
  if (consumer === undefined) {
    throw new TypeError('createMediaJobProcessor: the diagnosis application has no media consumer');
  }
  const actor = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
  const exhausted = options.telemetry.counter(MEDIA_JOBS_EXHAUSTED_COUNTER);
  const waited = options.telemetry.histogram(MEDIA_JOB_WAIT);
  /**
   * Where the latest attempt of each job is, for the exhaustion record. An attempt writes only to
   * its own object, so an attempt the worker abandoned (job timeout) and that ends later cannot
   * re-add an entry `onExhausted` removed; the entry is also removed when the attempt succeeds.
   */
  interface Attempt {
    step?: MediaJobStep;
    code?: string;
  }
  const inflight = new Map<string, Attempt>();

  /** The stored state the processor looks at; `undefined` when the case or the asset is gone. */
  async function peek(caseId: string, assetId: string) {
    try {
      return await diagnosis.queries.getMediaProcessingPlan({ actor, caseId, assetId });
    } catch (error) {
      if (isAppError(error) && !error.retryable) return undefined;
      throw error;
    }
  }
  const isFinal = (status: string): boolean =>
    status === 'PROCESSED' || status === 'REJECTED' || status === 'FAILED';
  const isWithdrawn = (caseStatus: string): boolean =>
    caseStatus === 'CANCELLED' || caseStatus === 'CLOSED';

  async function envelopeOf(job: EventJob): Promise<EventEnvelope | undefined> {
    const validated =
      job.name === EVENT_DISPATCH_JOB ? validateEvent(contracts, job.data) : undefined;
    let reason: string | undefined;
    if (validated?.ok === true && validated.event.event_type === MEDIA_UPLOADED_EVENT_TYPE) {
      const event = validated.event;
      const found = await database.transaction((tx) =>
        tx.query(OUTBOX_MATCH_SQL, [
          event.event_id,
          event.event_type,
          event.event_version,
          event.aggregate_type,
          event.aggregate_id,
          JSON.stringify(event.payload),
        ]),
      );
      if (found.rows.length > 0) return event;
      reason = 'no matching outbox row';
    }
    const data = isRecord(job.data) ? job.data : {};
    const correlation =
      typeof data.correlation_id === 'string' && UUID.test(data.correlation_id)
        ? data.correlation_id
        : crypto.randomUUID();
    logger.warn('media job refused', {
      job_id: job.id,
      outcome: 'failed',
      error_code: CONTRACT_VIOLATION,
      issues:
        reason ??
        (validated === undefined
          ? 'not an event.dispatch job'
          : validated.ok
            ? 'not a media_uploaded event'
            : validated.issues.map((i) => i.code).join(',')),
    });
    await database.transaction((tx) =>
      recordJobFailure(tx, {
        jobType: MEDIA_ROUTER_JOB_TYPE,
        jobId: job.id === '' ? crypto.randomUUID() : job.id,
        entityType: null,
        entityId: null,
        code: CONTRACT_VIOLATION,
        attemptCount: job.attempt,
        failedAt: clock(),
        correlationId: correlation,
      }),
    );
    return undefined;
  }

  const ids = (event: EventEnvelope): { readonly caseId: string; readonly assetId: string } => {
    const payload = event.payload as { diagnostic_case_id: string; media_asset_id: string };
    return {
      caseId: payload.diagnostic_case_id.toLowerCase(),
      assetId: payload.media_asset_id.toLowerCase(),
    };
  };

  const within = <T>(event: EventEnvelope, work: () => Promise<T>): Promise<T> =>
    runWithContext(
      continueCorrelation(
        { correlation_id: event.correlation_id },
        { causation_id: event.event_id },
      ),
      work,
    );

  return Object.freeze({
    async process(job: EventJob): Promise<void> {
      const event = await envelopeOf(job);
      if (event === undefined) return;
      const { caseId, assetId } = ids(event);
      const attempt: Attempt = {};
      inflight.set(job.id, attempt);
      if (job.attempt === 1) {
        try {
          waited.record(Math.max(0, clock().getTime() - Date.parse(event.recorded_at)));
        } catch {
          // telemetry never fails the work it observes
        }
      }
      let result: PipelineOutcome | undefined;
      try {
        await within(event, async () => {
          const admitted = await database.transaction(async (tx) => {
            // an abandoned attempt's transaction ends on its own instead of holding its marker row
            await tx.query(
              "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)",
              [`${String(statementTimeoutMs)}ms`],
            );
            return consumeOnce(tx, { consumer: consumer.name, event }, (handlerTx) =>
              consumer.handle(handlerTx, event),
            );
          });
          result = await pipeline.run({
            caseId,
            assetId,
            onStep: (step) => {
              attempt.step = step;
            },
          });
          logger.info('media job processed', {
            consumer: consumer.name,
            event_id: event.event_id,
            admission: admitted.outcome === 'duplicate' ? 'duplicate' : admitted.result,
            outcome: result,
          });
        });
      } catch (error) {
        const step = isMediaStepError(error) ? error.step : (attempt.step ?? 'ValidateMedia');
        const code = isMediaStepError(error) ? error.code : codeOf(error);
        attempt.step = step;
        attempt.code = code;
        logger.warn('media job failed', {
          event_id: event.event_id,
          step,
          outcome: 'failed',
          error_code: code,
          attempt: job.attempt,
        });
        throw error;
      }
      if (inflight.get(job.id) === attempt) inflight.delete(job.id);
      // a cancelled or closed case ran nothing: there is no success to record
      if (result === 'skipped') return;
      // a run that outlived its job timeout can end after `onExhausted` failed the asset: that
      // failure row must stay open, so rows are resolved only when the asset did not fail
      const stored = await peek(caseId, assetId);
      if (stored === undefined || stored.status === 'FAILED') return;
      // a replayed parked job resolves its rows on the first success
      await database.transaction(async (tx) => {
        for (const step of MEDIA_JOB_STEPS) {
          await resolveJobFailure(tx, mediaJobType(step), event.event_id);
        }
        await resolveJobFailure(tx, consumerOperation(consumer.name), event.event_id);
      });
    },

    async onExhausted(job: EventJob, error: unknown): Promise<void> {
      const known = inflight.get(job.id);
      inflight.delete(job.id);
      const event = await envelopeOf(job);
      if (event === undefined) return;
      const { caseId, assetId } = ids(event);
      // a job timeout carries no step of its own: the step the run was in is the one that failed
      const step: MediaJobStep =
        known?.step ?? (isMediaStepError(error) ? error.step : 'ValidateMedia');
      const code = known?.code ?? (isMediaStepError(error) ? error.code : codeOf(error));
      await within(event, async () => {
        const stored = await peek(caseId, assetId);
        // an asset already final has its outcome; a case nobody wants gets no Ops failure
        if (stored !== undefined && (isFinal(stored.status) || isWithdrawn(stored.case_status))) {
          logger.info('media job exhausted, nothing to fail', {
            event_id: event.event_id,
            step,
            outcome: 'skipped',
          });
          return;
        }
        exhausted.add(1, { step });
        // the failure row is written alone first: a case or asset that is gone, or a command that
        // refuses for good, must not roll the row back and leave the job re-delaying with no record
        await database.transaction((tx) =>
          recordJobFailure(tx, {
            jobType: mediaJobType(step),
            jobId: event.event_id,
            entityType: 'MediaAsset',
            entityId: assetId,
            code,
            attemptCount: job.attempt,
            failedAt: clock(),
            correlationId: event.correlation_id,
          }),
        );
        if (stored !== undefined) {
          try {
            await database.transaction((tx) =>
              diagnosis.commands.completeMediaProcessing(tx, {
                actor,
                operationId: event.event_id,
                caseId,
                assetId,
                result: { kind: 'failed', step },
              }),
            );
          } catch (completeError) {
            if (!isAppError(completeError) || completeError.retryable) throw completeError;
            logger.warn('media job exhausted, the asset could not be failed', {
              event_id: event.event_id,
              step,
              outcome: 'failed',
              error_code: completeError.code,
            });
          }
        }
      });
      logger.warn('media job exhausted', {
        event_id: event.event_id,
        step,
        outcome: 'failed',
        error_code: code,
        attempt: job.attempt,
      });
    },
  });
}
