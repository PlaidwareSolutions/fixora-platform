/**
 * The reason codes a staff member may record on a Supply decision (G-OPSW-007-1, decided by founder
 * round 34 item 4 as option A: a governed list read by the screen and checked by the server). The
 * lists are provisional; the owner may edit them later, as a change here with the decision recorded
 * (`docs/01-business/founder-decisions/founder-round-34.md`). Commands with no approved list
 * (deactivation, skill revision, retiring a trade or a skill) keep the pattern check only. The
 * Operations screens hold the same lists, tied to this file by a contract test.
 *
 * `TECHNICIAN_AVAILABILITY_REASONS` is not one of the owner's lists: see its own note.
 */

/** `RejectCredential`. */
export const CREDENTIAL_REJECTION_REASONS: readonly string[] = Object.freeze([
  'DOCUMENT_UNREADABLE',
  'DOCUMENT_EXPIRED',
  'NAME_MISMATCH',
  'WRONG_DOCUMENT_TYPE',
  'NOT_VERIFIABLE_WITH_ISSUER',
]);

/** `ConfirmPaymentReadiness`. */
export const PAYMENT_READINESS_REASONS: readonly string[] = Object.freeze([
  'PAYEE_DETAILS_VERIFIED',
]);

/** `RejectTechnician`. */
export const TECHNICIAN_REJECTION_REASONS: readonly string[] = Object.freeze([
  'REQUIREMENTS_NOT_MET',
  'BACKGROUND_CHECK_NOT_CLEARED',
  'APPLICATION_INCOMPLETE',
  'OUTSIDE_LAUNCH_AREA',
]);

/** `SuspendTechnician`. */
export const TECHNICIAN_SUSPENSION_REASONS: readonly string[] = Object.freeze([
  'CREDENTIAL_EXPIRED',
  'INSURANCE_LAPSED',
  'SAFETY_INCIDENT_UNDER_REVIEW',
  'COMPLAINT_UNDER_REVIEW',
  'CONTRACTOR_REQUEST',
]);

/**
 * `SetAvailability` by staff (`overrideTechnicianAvailability`). **An engineering proposal, not yet
 * confirmed by the owner:** that a reason is picked from a fixed list is decided (owner decision
 * 2026-12-25, statement 3), its codes are not. No code names an illness or another private matter of
 * the technician, because the audit row is never erased.
 */
export const TECHNICIAN_AVAILABILITY_REASONS: readonly string[] = Object.freeze([
  'TECHNICIAN_REQUEST',
  'CONTRACTOR_REQUEST',
  'TECHNICIAN_CANNOT_USE_APP',
  'TECHNICIAN_UNREACHABLE',
  'TIMES_ENTERED_IN_ERROR',
]);
