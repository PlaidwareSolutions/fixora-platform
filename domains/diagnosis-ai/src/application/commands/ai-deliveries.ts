import { MEDIA_JOB_STEPS } from '../../domain/value-objects/vocabulary.js';

/**
 * The two deliveries the AI worker takes from its own queue (G-OPS-004-7), named once for the two
 * deployables that need them: the AI worker records that it **finished** a delivery, and the main
 * worker's redispatch sweep reads that record to know the delivery is not owed any more.
 *
 * - `name` is the finished marker's consumer name in `platform.idempotency_records`. It is written
 *   when the work of the delivery has ended, never before; it is not the admission marker
 *   `diagnosis.media-uploaded`, which only says the upload was accepted for processing.
 * - `failureJobTypes` are the job types under which the AI worker records a delivery that ended in a
 *   failure (`platform.job_failures`, the event id as the job id). An open record owns the delivery:
 *   a person or a later success closes it, and the sweep does not send it again.
 */
export interface AiWorkerDelivery {
  readonly name: string;
  readonly eventType: string;
  readonly failureJobTypes: readonly string[];
}

/** The `job_type` of a job failure of one media step: `ai-media:ValidateMedia` and so on. */
export const mediaJobType = (step: string): string => `ai-media:${step}`;
/** The `job_type` of a terminal failure of the orchestrator job. */
export const ORCHESTRATOR_JOB_TYPE = 'ai-media:RunOrchestrator';
/** The `job_type` of a job that is not a valid `MEDIA_UPLOADED` dispatch. */
export const MEDIA_ROUTER_JOB_TYPE = 'ai-media-router';
/** The `job_type` of a job that is not a valid `DIAGNOSTIC_CASE_SUBMITTED` dispatch. */
export const ORCHESTRATOR_ROUTER_JOB_TYPE = 'ai-orchestrator-router';

export const MEDIA_DELIVERY: AiWorkerDelivery = Object.freeze({
  name: 'diagnosis.ai-media-finished',
  eventType: 'fixora.diagnosis_ai.media_uploaded',
  failureJobTypes: Object.freeze([...MEDIA_JOB_STEPS.map(mediaJobType), MEDIA_ROUTER_JOB_TYPE]),
});

export const CASE_DELIVERY: AiWorkerDelivery = Object.freeze({
  name: 'diagnosis.ai-case-finished',
  eventType: 'fixora.diagnosis_ai.diagnostic_case_submitted',
  // a worker composed without the orchestrator refuses the event through the media reader
  failureJobTypes: Object.freeze([
    ORCHESTRATOR_JOB_TYPE,
    ORCHESTRATOR_ROUTER_JOB_TYPE,
    MEDIA_ROUTER_JOB_TYPE,
  ]),
});

export const AI_WORKER_DELIVERIES: readonly AiWorkerDelivery[] = Object.freeze([
  MEDIA_DELIVERY,
  CASE_DELIVERY,
]);
