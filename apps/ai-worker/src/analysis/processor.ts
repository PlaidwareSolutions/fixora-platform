import type { EventEnvelope } from '@fixora/event-types';
import {
  CASE_DELIVERY,
  ORCHESTRATOR_JOB_TYPE,
  ORCHESTRATOR_ROUTER_JOB_TYPE,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { EventContracts } from '@fixora/platform-events';
import { type Logger, continueCorrelation, runWithContext } from '@fixora/platform-observability';
import type { Telemetry } from '@fixora/platform-observability';
import { recordJobFailure, resolveJobFailure } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { isRecord } from '@fixora/shared-types';

import { createEventJobReader } from '../event-job.js';
import { isFinished, markFinished } from '../finished.js';
import { AI_ORCHESTRATOR_NO_PROVIDER } from './errors.js';
import {
  type Orchestrator,
  ORCHESTRATOR_EXHAUSTED_COUNTER,
  type OrchestratorStep,
} from './orchestrator.js';

/** The consumed event (specification section 10, amendment A-19): its machine type. */
export const CASE_SUBMITTED_EVENT_TYPE = CASE_DELIVERY.eventType;
export { ORCHESTRATOR_JOB_TYPE, ORCHESTRATOR_ROUTER_JOB_TYPE };

/** True for a dispatch of the event the orchestrator consumes: the router of the queue worker uses it. */
export function isCaseSubmittedJob(job: EventJob): boolean {
  return (
    job.name === EVENT_DISPATCH_JOB &&
    isRecord(job.data) &&
    job.data.event_type === CASE_SUBMITTED_EVENT_TYPE
  );
}

export interface CaseJobProcessorOptions {
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly contracts: EventContracts;
  readonly orchestrator: Orchestrator;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
}

export interface CaseJobProcessor {
  process(job: EventJob): Promise<void>;
  onExhausted(job: EventJob, error: unknown): Promise<void>;
}

const codeOf = (error: unknown): string => (isAppError(error) ? error.code : 'INTERNAL_UNEXPECTED');

/**
 * The handlers an event-job worker on the `ai-media` queue runs for a delivered
 * `DIAGNOSTIC_CASE_SUBMITTED` (FIX-DIAG-007 plan D-1, D-5). The envelope is validated against the
 * registered contract and must match the outbox row; anything else is recorded once and never
 * applied or retried. The orchestrator then drives the case from its stored state, in a context
 * continued from the event's correlation. A failure rethrows, so the event-job worker retries with
 * its back-off and timeout (including the retryable wait for unfinished media). The last attempt's
 * failure, or the stall limit, reaches `onExhausted`: it records one job failure (`ai-media:
 * RunOrchestrator`, the event id, the case, the cause's stable code) and, if the case is still
 * `ANALYZING`, sends it to review with a recorded failure. A later success resolves the row and
 * writes the finished marker of the delivery (G-OPS-004-7); a delivery that has it runs nothing. One
 * log line per outcome carries closed values only, never a payload, key, link or text.
 */
export function createCaseJobProcessor(options: CaseJobProcessorOptions): CaseJobProcessor {
  const { database, orchestrator } = options;
  const logger = options.logger.child({ component: 'orchestrator-job-processor' });
  const clock = options.clock ?? (() => new Date());
  const exhausted = options.telemetry.counter(ORCHESTRATOR_EXHAUSTED_COUNTER);
  const read = createEventJobReader({
    database,
    contracts: options.contracts,
    logger,
    clock,
    eventType: CASE_SUBMITTED_EVENT_TYPE,
    routerJobType: ORCHESTRATOR_ROUTER_JOB_TYPE,
    refusedMessage: 'orchestrator job refused',
    wrongEventIssue: 'not a diagnostic_case_submitted event',
  });
  /** Where the latest attempt of each job is, for the exhaustion record (one object per attempt). */
  interface Attempt {
    step?: OrchestratorStep;
    code?: string;
  }
  const inflight = new Map<string, Attempt>();

  const ids = (event: EventEnvelope): { readonly caseId: string; readonly eventId: string } => {
    const payload = event.payload as { diagnostic_case_id: string };
    return {
      caseId: payload.diagnostic_case_id.toLowerCase(),
      eventId: event.event_id.toLowerCase(),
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
      const event = await read(job);
      if (event === undefined) return;
      if (await isFinished(database, CASE_DELIVERY, event)) {
        logger.info('orchestrator job already finished', {
          event_id: event.event_id,
          outcome: 'duplicate',
        });
        return;
      }
      const { caseId, eventId } = ids(event);
      const attempt: Attempt = {};
      inflight.set(job.id, attempt);
      let outcome: string;
      try {
        outcome = await within(event, () =>
          orchestrator.run({
            eventId,
            caseId,
            onStep: (step) => {
              attempt.step = step;
            },
          }),
        );
      } catch (error) {
        attempt.code = codeOf(error);
        // FIX-DIAG-009 m9: a case a route-only worker cannot move without a provider is recorded at
        // once for an engineer; no attempt can change it, so it is not retried
        if (attempt.code === AI_ORCHESTRATOR_NO_PROVIDER.code) {
          if (inflight.get(job.id) === attempt) inflight.delete(job.id);
          await within(event, () =>
            database.transaction((tx) =>
              recordJobFailure(tx, {
                jobType: ORCHESTRATOR_JOB_TYPE,
                jobId: eventId,
                entityType: 'DiagnosticCase',
                entityId: caseId,
                code: attempt.code ?? AI_ORCHESTRATOR_NO_PROVIDER.code,
                attemptCount: job.attempt,
                failedAt: clock(),
                correlationId: event.correlation_id,
              }),
            ),
          );
          logger.warn('orchestrator job recorded: no provider for a case that may be analysed', {
            event_id: event.event_id,
            step: attempt.step ?? 'StartAnalysis',
            outcome: 'failed',
            error_code: attempt.code,
          });
          return;
        }
        logger.warn('orchestrator job failed', {
          event_id: event.event_id,
          step: attempt.step ?? 'StartMediaProcessing',
          outcome: 'failed',
          error_code: attempt.code,
          attempt: job.attempt,
        });
        throw error;
      }
      if (inflight.get(job.id) === attempt) inflight.delete(job.id);
      logger.info('orchestrator job processed', { event_id: event.event_id, outcome });
      // a success resolves the failure row of an earlier, parked run of the same delivery, and records
      // in the same transaction that the delivery is finished
      await database.transaction(async (tx) => {
        await resolveJobFailure(tx, ORCHESTRATOR_JOB_TYPE, eventId);
        await markFinished(tx, CASE_DELIVERY, event);
      });
    },

    async onExhausted(job: EventJob, error: unknown): Promise<void> {
      const known = inflight.get(job.id);
      inflight.delete(job.id);
      const event = await read(job);
      if (event === undefined) return;
      const { caseId, eventId } = ids(event);
      const step: OrchestratorStep = known?.step ?? 'StartMediaProcessing';
      const code = known?.code ?? codeOf(error);
      await within(event, async () => {
        exhausted.add(1, { step });
        // the failure row first and alone: a case that cannot be failed must still leave its record
        await database.transaction((tx) =>
          recordJobFailure(tx, {
            jobType: ORCHESTRATOR_JOB_TYPE,
            jobId: eventId,
            entityType: 'DiagnosticCase',
            entityId: caseId,
            code,
            attemptCount: job.attempt,
            failedAt: clock(),
            correlationId: event.correlation_id,
          }),
        );
        try {
          await orchestrator.failAnalysis({ eventId, caseId });
        } catch (failError) {
          if (!isAppError(failError) || failError.retryable) throw failError;
          logger.warn('orchestrator job exhausted, the case could not be failed', {
            event_id: event.event_id,
            outcome: 'failed',
            error_code: failError.code,
          });
        }
      });
      logger.warn('orchestrator job exhausted', {
        event_id: event.event_id,
        step,
        outcome: 'failed',
        error_code: code,
        attempt: job.attempt,
      });
    },
  });
}
