/**
 * The closed catalogue of Operations case kinds (FIX-OPS-002 plan D-3; OD-W8-15 option A, adopted by
 * the lead and reported in founder round 23). One queue per kind, the queue key equal to the kind
 * (migration `operations-case-queues` seeds exactly these keys; a test holds them equal). Each kind
 * names the record kinds of the owning domains a case of that kind may be about: a record kind
 * (`WORK_ORDER`), never a fact about a person (no "suspended technician", no "unsafe property"), so a
 * subject type never names another domain's sensitive fact (the FIX-OPS-001 hand-off).
 *
 * The kinds are those OD-W8-15 A lists whose producers are merged. The payment kind arrived with
 * Commerce's failure events (FIX-OPS-004 Part B, plan D-22; migration `operations-payment-queue`).
 * FIX-OPS-004 may add a subject type to a kind as its consumers need one. The campaign kind
 * arrived with Growth's run failure event (FIX-GROW-006, plan D-4; migration
 * `operations-campaign-queue`; OD-W9-24 A).
 */
export interface CaseKindEntry {
  readonly kind: string;
  readonly queueKey: string;
  readonly subjectTypes: readonly string[];
}

/**
 * The subject type of a safety incident's case. While such a case is neither resolved nor closed it is
 * urgent: first in its queue, and named on the staff home until somebody takes it (G-OPS-004-10 D-1).
 * Derived from the subject; there is no severity scale and no stored priority.
 */
export const INCIDENT_SUBJECT = 'INCIDENT';

const entry = (kind: string, subjectTypes: readonly string[]): CaseKindEntry =>
  Object.freeze({ kind, queueKey: kind, subjectTypes: Object.freeze([...subjectTypes]) });

export const CASE_KINDS: readonly CaseKindEntry[] = Object.freeze([
  // Fulfillment: a request matching could not place (MANUAL_DISPATCH_REQUIRED)
  entry('DISPATCH', ['SERVICE_REQUEST']),
  // Supply: a technician's credential needs a person (CREDENTIAL_REJECTED, CREDENTIAL_EXPIRED); a
  // credential that names no technician is the contractor's (FIX-OPS-004 D-13)
  entry('CREDENTIAL', ['TECHNICIAN', 'CONTRACTOR']),
  // Service Execution and Fulfillment: work that stopped and needs a person
  entry('SERVICE_RECOVERY', ['WORK_ORDER', 'SERVICE_REQUEST']),
  // Engagement: a notice that could not be delivered (NOTIFICATION_FAILED)
  entry('NOTIFICATION_FAILURE', ['NOTIFICATION']),
  // Diagnosis and Service Execution: a safety escalation (SAFETY_ESCALATED); Trust & Risk: an
  // incident by reference (INCIDENT_OPENED), never its reason or its job (G-OPS-004-9 D-1, D-2)
  entry('SAFETY', ['DIAGNOSTIC_CASE', 'WORK_ORDER', INCIDENT_SUBJECT]),
  // Trust & Risk: a complaint or a claim (COMPLAINT_OPENED, CLAIM_OPENED)
  entry('COMPLAINT_CLAIM', ['COMPLAINT', 'CLAIM']),
  // Commerce: a declined capture (PAYMENT_CAPTURE_FAILED) or a failed payout (PAYOUT_FAILED); the
  // subject is Commerce's record by reference, never an amount or a state (FIX-OPS-004 D-22)
  entry('PAYMENT', ['PAYMENT', 'PAYOUT']),
  // Growth: a campaign run a job paused on a terminal failure (CAMPAIGN_RUN_FAILED); the subject is
  // Growth's run by reference, never a recipient or a person (FIX-GROW-006 D-4)
  entry('CAMPAIGN', ['CAMPAIGN_RUN']),
]);

export function caseKindEntry(kind: unknown): CaseKindEntry | undefined {
  return typeof kind === 'string' ? CASE_KINDS.find((e) => e.kind === kind) : undefined;
}

/** Every subject type any kind allows, sorted. */
export const SUBJECT_TYPES: readonly string[] = Object.freeze(
  [...new Set(CASE_KINDS.flatMap((e) => e.subjectTypes))].sort(),
);

/**
 * The closed list of escalation reason codes (FIX-OPS-002 plan D-13). The owner's list
 * (OD-OPS-002-01) was adopted provisionally by founder round 34 item 4
 * (`docs/01-business/founder-decisions/founder-round-34.md`); the owner may edit it later, as a
 * change here with the decision recorded. Every composition on main passes this constant, never a
 * literal list; `catalogue.test.ts` pins the list and `apps/api/src/operations-composition.test.ts`
 * pins that the bootstrap and the harnesses use it.
 */
export const ESCALATION_REASONS: readonly string[] = Object.freeze([
  'SAFETY_CONCERN',
  'CUSTOMER_COMPLAINT',
  'PAYMENT_ISSUE',
  'TECHNICAL_FAULT',
  'POLICY_QUESTION',
  'DEADLINE_AT_RISK',
  'NEEDS_ADMINISTRATOR',
]);
