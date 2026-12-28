import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';

/**
 * The failure signals that open or link an Operations case (FIX-OPS-004 plan D-2; OD-W8-14 A, founder
 * round 23: every failure that today ends in "a person must act"; one case per subject and kind; no
 * count threshold). One entry per consumed event: the consumer (its name is also its registered
 * system actor's key, D-10), the case kind and a pure function from the validated payload to the
 * subject the case is about, or `undefined` when this signal needs no person (then nothing is
 * written). Everything comes from the event: no other schema is read.
 *
 * Not here, by decision: `HUMAN_REVIEW_REQUESTED` (D-3, OD-W8-15 A: Diagnosis's own review queue,
 * shown as a tile) and `TECHNICIAN_SUSPENDED` (D-4, G-OPS-004-3: the event carries no open-work fact).
 * Part B (plan D-21): Commerce's declined capture and failed payout, and Trust & Risk's opened claim.
 * FIX-GROW-006: Growth's failed campaign run. G-OPS-004-8: Trust & Risk's opened complaint.
 * G-OPS-004-9: Trust & Risk's opened incident (owner answer of 2026-12-26). G-FUL-002-1 step 3: Service
 * Execution's work that stopped unfinished, or was completed in an ended visit.
 */
export interface SignalSubject {
  readonly subjectType: string;
  readonly subjectId: string;
}

export interface SignalDefinition {
  readonly consumer: string;
  readonly eventType: string;
  /** The event versions the consumer reads (NOTIFICATION_FAILED: 1 and 2, FIX-ENG-007 D-6). */
  readonly versions: readonly number[];
  readonly caseKind: string;
  /** The subject of the case, or `undefined` when the signal needs no person. */
  readonly subjectOf: (payload: unknown) => SignalSubject | undefined;
}

const lower = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

function idOf(consumer: string, payload: unknown, field: string): string {
  const value = isRecord(payload) ? lower(payload[field]) : undefined;
  if (!isUuid(value)) throw new TypeError(`${consumer}: ${field} is not a uuid`);
  return value;
}

const subject = (subjectType: string, subjectId: string): SignalSubject =>
  Object.freeze({ subjectType, subjectId });

function define(
  consumer: string,
  eventType: string,
  caseKind: string,
  subjectOf: (consumer: string, payload: unknown) => SignalSubject | undefined,
  versions: readonly number[] = [1],
): SignalDefinition {
  return Object.freeze({
    consumer,
    eventType,
    versions: Object.freeze([...versions]),
    caseKind,
    subjectOf: (payload: unknown) => subjectOf(consumer, payload),
  });
}

/** A credential names its technician, or none when it is the contractor's (D-13). */
function credentialSubject(consumer: string, payload: unknown): SignalSubject {
  const technician = isRecord(payload) ? payload.technician_id : undefined;
  return technician === null
    ? subject('CONTRACTOR', idOf(consumer, payload, 'contractor_id'))
    : subject('TECHNICIAN', idOf(consumer, payload, 'technician_id'));
}

export const CASE_SIGNALS: readonly SignalDefinition[] = Object.freeze([
  // Fulfillment: matching could not place the request; a person dispatches it
  define(
    'operations.manual-dispatch-required',
    CONSUMED_EVENT_TYPES.MANUAL_DISPATCH_REQUIRED,
    'DISPATCH',
    (c, p) => subject('SERVICE_REQUEST', idOf(c, p, 'service_request_id')),
  ),
  // Supply: a credential was rejected or expired; a person follows it up
  define(
    'operations.credential-rejected',
    CONSUMED_EVENT_TYPES.CREDENTIAL_REJECTED,
    'CREDENTIAL',
    credentialSubject,
  ),
  define(
    'operations.credential-expired',
    CONSUMED_EVENT_TYPES.CREDENTIAL_EXPIRED,
    'CREDENTIAL',
    credentialSubject,
  ),
  // Engagement: a notice failed for good (`escalate` is true exactly on a final failure, FIX-ENG-004
  // D-5); an attempt failure is still being retried by Engagement and needs no person yet
  define(
    'operations.notification-failed',
    CONSUMED_EVENT_TYPES.NOTIFICATION_FAILED,
    'NOTIFICATION_FAILURE',
    (c, p) => {
      if (!isRecord(p) || typeof p.escalate !== 'boolean') {
        throw new TypeError(`${c}: escalate is not a boolean`);
      }
      return p.escalate ? subject('NOTIFICATION', idOf(c, p, 'notification_id')) : undefined;
    },
    // FIX-ENG-007 D-6: v2 adds the message class and the campaign settlement; `escalate` keeps its
    // meaning (false for a promotional notice refused at the recheck: no person is needed)
    [1, 2],
  ),
  // Diagnosis: a safety escalation was recorded on a diagnostic case
  define('operations.safety-escalated', CONSUMED_EVENT_TYPES.SAFETY_ESCALATED, 'SAFETY', (c, p) =>
    subject('DIAGNOSTIC_CASE', idOf(c, p, 'diagnostic_case_id')),
  ),
  // FIX-OPS-004 Part B (plan D-21). Commerce: the provider declined a capture; the payment stays
  // CAPTURE_PENDING and its reconciliation item needs a person (never published for an unclear call)
  define(
    'operations.payment-capture-failed',
    CONSUMED_EVENT_TYPES.PAYMENT_CAPTURE_FAILED,
    'PAYMENT',
    (c, p) => subject('PAYMENT', idOf(c, p, 'payment_id')),
  ),
  // Commerce: the provider declined a payout release a person asked for; nothing retries it
  define('operations.payout-failed', CONSUMED_EVENT_TYPES.PAYOUT_FAILED, 'PAYMENT', (c, p) =>
    subject('PAYOUT', idOf(c, p, 'payout_id')),
  ),
  // Trust & Risk: a claim was opened on a work order; a person handles it (OD-W6-16 placeholder:
  // staff only, an open claim holds payout, which is Commerce's)
  define('operations.claim-opened', CONSUMED_EVENT_TYPES.CLAIM_OPENED, 'COMPLAINT_CLAIM', (c, p) =>
    subject('CLAIM', idOf(c, p, 'claim_id')),
  ),
  // FIX-GROW-006 (plan D-4). Growth: a job paused a campaign run on a terminal failure; a person
  // looks at why (OD-W9-24 A). The case is about the run, never a recipient or a service record,
  // and resolving it changes nothing in Growth
  define(
    'operations.campaign-run-failed',
    CONSUMED_EVENT_TYPES.CAMPAIGN_RUN_FAILED,
    'CAMPAIGN',
    (c, p) => subject('CAMPAIGN_RUN', idOf(c, p, 'campaign_run_id')),
  ),
  // G-OPS-004-8 (plan D-1). Trust & Risk: staff recorded a complaint; a person handles it in the
  // queue claims use (OD-W8-15 A). The case is about the complaint, never its job, its category or
  // whom it is about, and it decides nothing of the complaint
  define(
    'operations.complaint-opened',
    CONSUMED_EVENT_TYPES.COMPLAINT_OPENED,
    'COMPLAINT_CLAIM',
    (c, p) => subject('COMPLAINT', idOf(c, p, 'complaint_id')),
  ),
  // G-OPS-004-9 (plan D-1 to D-3). Trust & Risk: staff recorded an incident; a person looks at it in
  // the safety queue. The case is about the incident, never its job (two incidents on one job would
  // share one case) or its reason code, and it sets no severity, order or consequence
  define('operations.incident-opened', CONSUMED_EVENT_TYPES.INCIDENT_OPENED, 'SAFETY', (c, p) =>
    subject('INCIDENT', idOf(c, p, 'incident_id')),
  ),
  // G-FUL-002-1 step 3 (D-6). Service Execution: work had started and its assignment ended before it
  // was completed; a person looks at the job and its payment. The case decides nothing of either
  define(
    'operations.work-stopped-unfinished',
    CONSUMED_EVENT_TYPES.WORK_STOPPED_UNFINISHED,
    'SERVICE_RECOVERY',
    (c, p) => subject('WORK_ORDER', idOf(c, p, 'work_order_id')),
  ),
  // G-FUL-002-1 step 3 (D-9). Service Execution: the work was completed in the instant in which its visit
  // was ended. The work is finished: the person sends nobody else, and looks at the request and payment
  define(
    'operations.work-completed-in-ended-visit',
    CONSUMED_EVENT_TYPES.WORK_COMPLETED_IN_ENDED_VISIT,
    'SERVICE_RECOVERY',
    (c, p) => subject('WORK_ORDER', idOf(c, p, 'work_order_id')),
  ),
]);
