/**
 * The reason codes a staff member may record on a manual dispatch decision (G-OPSW-006-1, decided by
 * founder round 34 item 4 as option A: a governed list read by the screen and checked by the server).
 * The lists are provisional; the owner may edit them later, as a change here with the decision
 * recorded (`docs/01-business/founder-decisions/founder-round-34.md`). They bind a person's call
 * only: the matching job's own escalation codes are system codes and are not checked against them.
 * The Operations screens hold the same lists, tied to this file by a contract test.
 */

/** `EscalateManualDispatch` by a person. */
export const STAFF_DISPATCH_ESCALATION_REASONS: readonly string[] = Object.freeze([
  'NO_ELIGIBLE_TECHNICIAN',
  'TECHNICIAN_UNRESPONSIVE',
  'CUSTOMER_SCHEDULING_CONFLICT',
  'OUTSIDE_SERVICE_AREA',
  'SAFETY_CONCERN',
]);

/** `TakeOverServiceRequest` (always a person, a staff power action). */
export const STAFF_TAKEOVER_REASONS: readonly string[] = Object.freeze([
  'ASSIGNED_TECHNICIAN_SUSPENDED',
  'TECHNICIAN_UNAVAILABLE',
  'TECHNICIAN_DECLINED_LATE',
  'CUSTOMER_REQUEST',
  'SCHEDULE_AT_RISK',
  'SAFETY_CONCERN',
]);
