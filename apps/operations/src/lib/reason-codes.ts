/**
 * The approved reason codes the Operations screens offer (founder round 34 item 4: G-OPSW-006-1 and
 * G-OPSW-007-1 option A, a governed list read by the screen and checked by the server). The owner's
 * lists are provisional and may be edited later. The server holds the authority: Fulfillment
 * (`STAFF_DISPATCH_ESCALATION_REASONS`, `STAFF_TAKEOVER_REASONS`) and Supply
 * (`CREDENTIAL_REJECTION_REASONS`, `PAYMENT_READINESS_REASONS`, `TECHNICIAN_REJECTION_REASONS`,
 * `TECHNICIAN_SUSPENSION_REASONS`, `TECHNICIAN_AVAILABILITY_REASONS`) and Operations (`ESCALATION_REASONS`) refuse any other code. `reason-codes.contract.test.ts` ties each
 * list here to the server's, so the screen never offers a code the server refuses.
 *
 * The labels are plain readings of the codes, placeholder text not for release.
 */

export interface ReasonOption {
  readonly code: string;
  readonly label: string;
}

const option = (code: string, label: string): ReasonOption => Object.freeze({ code, label });

export const DISPATCH_ESCALATION_REASONS: readonly ReasonOption[] = Object.freeze([
  option('NO_ELIGIBLE_TECHNICIAN', 'No eligible technician'),
  option('TECHNICIAN_UNRESPONSIVE', 'Technician unresponsive'),
  option('CUSTOMER_SCHEDULING_CONFLICT', 'Customer scheduling conflict'),
  option('OUTSIDE_SERVICE_AREA', 'Outside the service area'),
  option('SAFETY_CONCERN', 'Safety concern'),
]);

export const TAKEOVER_REASONS: readonly ReasonOption[] = Object.freeze([
  option('ASSIGNED_TECHNICIAN_SUSPENDED', 'Assigned technician suspended'),
  option('TECHNICIAN_UNAVAILABLE', 'Technician unavailable'),
  option('TECHNICIAN_DECLINED_LATE', 'Technician declined late'),
  option('CUSTOMER_REQUEST', 'Customer request'),
  option('SCHEDULE_AT_RISK', 'Schedule at risk'),
  option('SAFETY_CONCERN', 'Safety concern'),
]);

export const CREDENTIAL_REJECTION_REASONS: readonly ReasonOption[] = Object.freeze([
  option('DOCUMENT_UNREADABLE', 'Document unreadable'),
  option('DOCUMENT_EXPIRED', 'Document expired'),
  option('NAME_MISMATCH', 'Name does not match'),
  option('WRONG_DOCUMENT_TYPE', 'Wrong document type'),
  option('NOT_VERIFIABLE_WITH_ISSUER', 'Not verifiable with the issuer'),
]);

export const PAYMENT_READINESS_REASONS: readonly ReasonOption[] = Object.freeze([
  option('PAYEE_DETAILS_VERIFIED', 'Payee details verified'),
]);

export const TECHNICIAN_REJECTION_REASONS: readonly ReasonOption[] = Object.freeze([
  option('REQUIREMENTS_NOT_MET', 'Requirements not met'),
  option('BACKGROUND_CHECK_NOT_CLEARED', 'Background check not cleared'),
  option('APPLICATION_INCOMPLETE', 'Application incomplete'),
  option('OUTSIDE_LAUNCH_AREA', 'Outside the launch area'),
]);

export const TECHNICIAN_SUSPENSION_REASONS: readonly ReasonOption[] = Object.freeze([
  option('CREDENTIAL_EXPIRED', 'Credential expired'),
  option('INSURANCE_LAPSED', 'Insurance lapsed'),
  option('SAFETY_INCIDENT_UNDER_REVIEW', 'Safety incident under review'),
  option('COMPLAINT_UNDER_REVIEW', 'Complaint under review'),
  option('CONTRACTOR_REQUEST', 'Contractor request'),
]);

/**
 * Why staff change the times a technician can work. An engineering proposal, not the owner's list:
 * the owner decided that there is a fixed list, not its codes (owner decision 2026-12-25,
 * statement 3).
 */
export const TECHNICIAN_AVAILABILITY_REASONS: readonly ReasonOption[] = Object.freeze([
  option('TECHNICIAN_REQUEST', 'Technician asked for it'),
  option('CONTRACTOR_REQUEST', 'Contractor request'),
  option('TECHNICIAN_CANNOT_USE_APP', 'Technician cannot use the app'),
  option('TECHNICIAN_UNREACHABLE', 'Technician cannot be reached'),
  option('TIMES_ENTERED_IN_ERROR', 'Times were entered in error'),
]);

/**
 * Operations case escalation (FIX-OPSW-010 D-2): the owner's list `ESCALATION_REASONS`
 * (OD-OPS-002-01, adopted provisionally by founder round 34 item 4).
 */
export const OPS_ESCALATION_REASONS: readonly ReasonOption[] = Object.freeze([
  option('SAFETY_CONCERN', 'Safety concern'),
  option('CUSTOMER_COMPLAINT', 'Customer complaint'),
  option('PAYMENT_ISSUE', 'Payment issue'),
  option('TECHNICAL_FAULT', 'Technical fault'),
  option('POLICY_QUESTION', 'Policy question'),
  option('DEADLINE_AT_RISK', 'Deadline at risk'),
  option('NEEDS_ADMINISTRATOR', 'Needs an administrator'),
]);

/**
 * The staff close of a work order whose assignment ended (FIX-OPSW-011 D-2): Service Execution's
 * `SERVICE_CLOSE_REASONS_PROVISIONAL` (OD-SVC-003-03 D, founder round 25), checked by the owning
 * command.
 */
export const WORK_ORDER_CLOSE_REASONS: readonly ReasonOption[] = Object.freeze([
  option('HOMEOWNER_CANCELLED_MID_VISIT', 'Homeowner cancelled mid-visit'),
  option('TECHNICIAN_COULD_NOT_CONTINUE', 'Technician could not continue'),
  option('DUPLICATE_WORK_ORDER', 'Duplicate work order'),
  option('OPENED_IN_ERROR', 'Opened in error'),
  option('OTHER', 'Other'),
]);

/** Whether `value` is one of `options`: a submission is enabled only then. */
export const isListed = (options: readonly ReasonOption[], value: string): boolean =>
  options.some((o) => o.code === value);
