/**
 * The sources of the unified timeline (FIX-OPS-004 Part A2, plan D-14; OD-W8-18 C): every registered
 * event version of another domain whose payload names a case subject, with the payload fields that
 * name one. Computed from `contracts/events/registry.json`; `timeline-projection.test.ts`
 * holds this table equal to that computation, so a new event or version that names a subject fails
 * the suite until it is listed here. Identifiers only: no other payload field is read.
 */

/** The payload field that names each case subject type (`catalogue.ts` `SUBJECT_TYPES`). */
export const SUBJECT_FIELDS = Object.freeze({
  service_request_id: 'SERVICE_REQUEST',
  work_order_id: 'WORK_ORDER',
  technician_id: 'TECHNICIAN',
  contractor_id: 'CONTRACTOR',
  notification_id: 'NOTIFICATION',
  diagnostic_case_id: 'DIAGNOSTIC_CASE',
  complaint_id: 'COMPLAINT',
  claim_id: 'CLAIM',
  // G-OPS-004-9 (plan D-6): the subject of an incident's SAFETY case
  incident_id: 'INCIDENT',
  // FIX-OPS-004 Part B (plan D-24): the subjects of a PAYMENT case, Commerce's records by reference
  payment_id: 'PAYMENT',
  payout_id: 'PAYOUT',
} as const);

export type SubjectField = keyof typeof SUBJECT_FIELDS;

export interface TimelineSource {
  /** The owning domain of the event (the registry's `owner`). */
  readonly producer: string;
  readonly eventType: string;
  readonly versions: readonly number[];
  /** The payload fields that name a subject, in `SUBJECT_FIELDS` order. */
  readonly fields: readonly SubjectField[];
}

const source = (
  producer: string,
  eventType: string,
  versions: readonly number[],
  fields: readonly SubjectField[],
): TimelineSource =>
  Object.freeze({
    producer,
    eventType,
    versions: Object.freeze([...versions]),
    fields: Object.freeze([...fields]),
  });

export const TIMELINE_SOURCES: readonly TimelineSource[] = Object.freeze([
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.diagnostic_case_created',
    [1],
    ['diagnostic_case_id'],
  ),
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.diagnostic_case_submitted',
    [1],
    ['diagnostic_case_id'],
  ),
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.media_upload_authorized',
    [1],
    ['diagnostic_case_id'],
  ),
  source('diagnosis-ai', 'fixora.diagnosis_ai.media_uploaded', [1], ['diagnostic_case_id']),
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.media_processing_completed',
    [1],
    ['diagnostic_case_id'],
  ),
  source('diagnosis-ai', 'fixora.diagnosis_ai.ai_analysis_started', [1], ['diagnostic_case_id']),
  source('diagnosis-ai', 'fixora.diagnosis_ai.ai_analysis_completed', [1], ['diagnostic_case_id']),
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.more_evidence_requested',
    [1],
    ['diagnostic_case_id'],
  ),
  source('diagnosis-ai', 'fixora.diagnosis_ai.safety_escalated', [1], ['diagnostic_case_id']),
  source('diagnosis-ai', 'fixora.diagnosis_ai.human_review_requested', [1], ['diagnostic_case_id']),
  source('diagnosis-ai', 'fixora.diagnosis_ai.human_review_completed', [1], ['diagnostic_case_id']),
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.diagnostic_result_ready',
    [1],
    ['diagnostic_case_id'],
  ),
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.preliminary_scope_created',
    [1],
    ['diagnostic_case_id'],
  ),
  source('diagnosis-ai', 'fixora.diagnosis_ai.estimate_created', [1], ['diagnostic_case_id']),
  source(
    'diagnosis-ai',
    'fixora.diagnosis_ai.diagnostic_case_safety_closed',
    [1],
    ['diagnostic_case_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.contractor_created',
    [1],
    ['contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.technician_invited',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.technician_created',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.credential_submitted',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.credential_verified',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.credential_rejected',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.credential_expiring',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.credential_expired',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.insurance_recorded',
    [1],
    ['contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.technician_approved',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.technician_activated',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.technician_suspended',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.technician_availability_changed',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-supply',
    'fixora.marketplace_supply.service_zone_changed',
    [1],
    ['technician_id', 'contractor_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.service_requested',
    [1],
    ['service_request_id', 'diagnostic_case_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.matching_started',
    [1],
    ['service_request_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.match_candidates_generated',
    [1],
    ['service_request_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.job_offered',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.job_accepted',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.job_declined',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.job_offer_expired',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.technician_assigned',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.appointment_scheduled',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.appointment_rescheduled',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.appointment_cancelled',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.technician_en_route',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.technician_arrived',
    [1],
    ['service_request_id', 'technician_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.manual_dispatch_required',
    [1],
    ['service_request_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.request_closed_before_work',
    [1],
    ['service_request_id'],
  ),
  source(
    'marketplace-fulfillment',
    'fixora.marketplace_fulfillment.homeowner_question_asked',
    [1],
    ['service_request_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_order_created',
    [1],
    ['service_request_id', 'work_order_id', 'technician_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_order_accepted',
    [1],
    ['service_request_id', 'work_order_id', 'technician_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.technician_finding_recorded',
    [1],
    ['work_order_id', 'technician_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.scope_confirmed',
    [1, 2],
    ['service_request_id', 'work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.scope_change_requested',
    [1],
    ['work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.scope_change_approved',
    [1, 2],
    ['work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.scope_change_rejected',
    [1],
    ['work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_started',
    [1],
    ['service_request_id', 'work_order_id', 'technician_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_task_completed',
    [1],
    ['work_order_id', 'technician_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.part_installed',
    [1, 2],
    ['service_request_id', 'work_order_id', 'technician_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.completion_evidence_attached',
    [1],
    ['work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_completed',
    [1],
    ['service_request_id', 'work_order_id', 'technician_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.customer_signed_off',
    [1],
    ['work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.service_outcome_recorded',
    [1],
    ['work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_order_closed',
    [1],
    ['service_request_id', 'work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_order_cancelled',
    [1],
    ['service_request_id', 'work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_stopped_unfinished',
    [1],
    ['service_request_id', 'work_order_id'],
  ),
  source(
    'service-execution',
    'fixora.service_execution.work_completed_in_ended_visit',
    [1],
    ['service_request_id', 'work_order_id'],
  ),
  source('commerce', 'fixora.commerce.payment_created', [1], ['work_order_id', 'payment_id']),
  source('commerce', 'fixora.commerce.payment_authorized', [1], ['work_order_id', 'payment_id']),
  source(
    'commerce',
    'fixora.commerce.payment_authorization_failed',
    [1],
    ['work_order_id', 'payment_id'],
  ),
  // G-COM-004-1 step 3 (ADR-0023): the card hold of an ended job was freed
  source(
    'commerce',
    'fixora.commerce.payment_authorization_voided',
    [1],
    ['work_order_id', 'payment_id'],
  ),
  source('commerce', 'fixora.commerce.payment_captured', [1], ['work_order_id', 'payment_id']),
  source(
    'commerce',
    'fixora.commerce.payment_capture_failed',
    [1],
    ['work_order_id', 'payment_id'],
  ),
  source('commerce', 'fixora.commerce.refund_requested', [1], ['work_order_id', 'payment_id']),
  source('commerce', 'fixora.commerce.refund_completed', [1], ['work_order_id', 'payment_id']),
  // FIX-COM-002 Part 12: a dispute the provider opened or closed on a payment
  source('commerce', 'fixora.commerce.dispute_opened', [1], ['work_order_id', 'payment_id']),
  source('commerce', 'fixora.commerce.dispute_resolved', [1], ['work_order_id', 'payment_id']),
  // FIX-OPS-004 Part B (plan D-24): the payout and reconciliation facts name a payment or a payout
  source('commerce', 'fixora.commerce.payout_eligible', [1], ['payment_id', 'payout_id']),
  source('commerce', 'fixora.commerce.payout_held', [1], ['payment_id', 'payout_id']),
  source('commerce', 'fixora.commerce.payout_released', [1], ['payment_id', 'payout_id']),
  source('commerce', 'fixora.commerce.payout_paid', [1], ['payment_id', 'payout_id']),
  source('commerce', 'fixora.commerce.payout_failed', [1], ['payment_id', 'payout_id']),
  // G-COM-004-9: version 2 may name no payment; such an event has no case subject and adds nothing
  source('commerce', 'fixora.commerce.reconciliation_exception_created', [1, 2], ['payment_id']),
  source(
    'trust-risk',
    'fixora.trust_risk.incident_opened',
    [1],
    ['service_request_id', 'work_order_id', 'incident_id'],
  ),
  source(
    'trust-risk',
    'fixora.trust_risk.complaint_opened',
    [1],
    ['service_request_id', 'work_order_id', 'complaint_id'],
  ),
  source(
    'trust-risk',
    'fixora.trust_risk.complaint_resolved',
    [1],
    ['service_request_id', 'work_order_id', 'complaint_id'],
  ),
  source(
    'trust-risk',
    'fixora.trust_risk.claim_opened',
    [1],
    ['service_request_id', 'work_order_id', 'claim_id', 'incident_id'],
  ),
  source(
    'trust-risk',
    'fixora.trust_risk.claim_decided',
    [1],
    ['service_request_id', 'work_order_id', 'claim_id'],
  ),
  source(
    'trust-risk',
    'fixora.trust_risk.claim_closed',
    [1, 2],
    ['service_request_id', 'work_order_id', 'claim_id'],
  ),
  source('engagement', 'fixora.engagement.notification_created', [1], ['notification_id']),
  source('engagement', 'fixora.engagement.notification_sent', [1], ['notification_id']),
  // FIX-ENG-007 D-6: versions 1 and 2 (version 2 adds the campaign fields; the timeline reads neither)
  source('engagement', 'fixora.engagement.notification_delivered', [1, 2], ['notification_id']),
  source('engagement', 'fixora.engagement.notification_failed', [1, 2], ['notification_id']),
  source('engagement', 'fixora.engagement.review_requested', [1], ['work_order_id']),
  source('engagement', 'fixora.engagement.review_submitted', [1], ['work_order_id']),
]);
