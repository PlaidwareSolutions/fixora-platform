/**
 * The Complaint state machine (Trust & Risk specification section 5; FIX-RISK-008 decisions D-5 and
 * D-6): `OPEN -> TRIAGED -> INVESTIGATING -> RESOLUTION_PENDING -> RESOLVED -> CLOSED`, one step at
 * a time, no skip and no way back; `CLOSED` is terminal. Each step has exactly one command
 * (specification section 5: "Every state transition MUST have an explicit command"). The
 * `complaints_transition` guard of `0073_risk-complaints.sql` and the `complaint_transitions_step_check`
 * CHECK repeat this table in the database. Pure: no clock, no I/O.
 */

export const COMPLAINT_STATUSES = Object.freeze([
  'OPEN',
  'TRIAGED',
  'INVESTIGATING',
  'RESOLUTION_PENDING',
  'RESOLVED',
  'CLOSED',
] as const);

export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number];

export function isComplaintStatus(value: unknown): value is ComplaintStatus {
  return typeof value === 'string' && (COMPLAINT_STATUSES as readonly string[]).includes(value);
}

/** One step of the machine: the command that makes it, its operation label and the two states. */
export interface ComplaintStep {
  /** The command name (specification section 7, with the amendment of 2026-11-27). */
  readonly command: string;
  /** The closed operation label of audits, errors and the route path. */
  readonly operation: 'triage' | 'investigate' | 'propose-resolution' | 'resolve' | 'close';
  readonly from: ComplaintStatus;
  readonly to: ComplaintStatus;
}

export const COMPLAINT_STEPS: readonly ComplaintStep[] = Object.freeze([
  Object.freeze({
    command: 'TriageComplaint',
    operation: 'triage',
    from: 'OPEN',
    to: 'TRIAGED',
  } as const),
  Object.freeze({
    command: 'StartComplaintInvestigation',
    operation: 'investigate',
    from: 'TRIAGED',
    to: 'INVESTIGATING',
  } as const),
  Object.freeze({
    command: 'ProposeComplaintResolution',
    operation: 'propose-resolution',
    from: 'INVESTIGATING',
    to: 'RESOLUTION_PENDING',
  } as const),
  Object.freeze({
    command: 'ResolveComplaint',
    operation: 'resolve',
    from: 'RESOLUTION_PENDING',
    to: 'RESOLVED',
  } as const),
  Object.freeze({
    command: 'CloseComplaint',
    operation: 'close',
    from: 'RESOLVED',
    to: 'CLOSED',
  } as const),
]);

export type ComplaintOperation = ComplaintStep['operation'];

/** The step an operation makes; a programming error for any other label. */
export function complaintStep(operation: ComplaintOperation): ComplaintStep {
  const step = COMPLAINT_STEPS.find((candidate) => candidate.operation === operation);
  if (step === undefined) throw new TypeError('complaintStep: unknown operation');
  return step;
}

/** True when `from -> to` is one of the five steps. */
export function isComplaintStep(from: unknown, to: unknown): boolean {
  return COMPLAINT_STEPS.some((step) => step.from === from && step.to === to);
}
