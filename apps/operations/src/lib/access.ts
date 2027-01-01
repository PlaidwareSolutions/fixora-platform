import type { ApiResult } from '@fixora/api-client';
import {
  type AccessState,
  type NavEntry,
  accessFromResult as sharedAccessFromResult,
  decideContext as sharedDecideContext,
  navigationFor as sharedNavigationFor,
} from '@fixora/staff-shell';

/**
 * Who may enter the Operations shell (FIX-OPSW-001 D3 to D5). The server decides: the client reads
 * `GET /api/v1/me` (current data, no cache) and shows or withholds the shell. This module holds no
 * role name and grants nothing; every Operations call made by a later requirement is authorised
 * again by the server (ADR-0012 R19: the permission list is for navigation, never authority).
 */

/**
 * The key of the AI review screens: the reviewer key of the permission seed (migration 0024,
 * FIX-DIAG-002; ADR-0012 R12). Presentation only: it decides whether the navigation shows the entry
 * and whether the page mounts; every call is authorised by its route. A contract test ties it to the
 * seed.
 */
export const DIAGNOSIS_REVIEW_PERMISSION = 'diagnostic.review.read';

/**
 * The key of the credential review screens (FIX-SUP-007 D-1: the queue and the evidence read).
 * Presentation only, as above. A contract test ties it to the seed.
 */
export const CREDENTIAL_REVIEW_PERMISSION = 'credential.review.read';

/**
 * Who may enter the Operations shell (founder round 32): a person whose server list holds either
 * surface's key. Each surface stays gated by its own key (`NAVIGATION`, `RequirePermission`). Widening
 * this is one edit here when an owning requirement seeds another Operations surface key.
 */
export const OPERATIONS_ENTRY_PERMISSIONS: readonly string[] = Object.freeze([
  DIAGNOSIS_REVIEW_PERMISSION,
  CREDENTIAL_REVIEW_PERMISSION,
]);

/**
 * The shared access rules of the staff shell (`@fixora/staff-shell`, FIX-SEC-005 Part 2b), bound to
 * this application's entry permission. Re-exported so this app's modules keep one import.
 */
export {
  KEPT_DENIALS,
  MULTI_FACTOR_CODE,
  RECENT_SIGN_IN_CODE,
  SESSION_TOO_OLD_CODE,
  holdsAny,
  nextAccess,
} from '@fixora/staff-shell';
export type {
  AccessState,
  DenialState,
  EntryPermission,
  KeptDenial,
  NavEntry,
} from '@fixora/staff-shell';

/** The decision from the server's answer, for this application's entry permission. */
export function decideContext(data: unknown): AccessState {
  return sharedDecideContext(data, OPERATIONS_ENTRY_PERMISSIONS);
}

/** The access state of one API answer, for this application's entry permission. */
export function accessFromResult(result: ApiResult<unknown>): AccessState {
  return sharedAccessFromResult(result, OPERATIONS_ENTRY_PERMISSIONS);
}

/**
 * The key of the dispatch exception screens (FIX-FUL-002: `listOpenDispatchExceptions` and
 * `getMatchCandidates`; FIX-OPSW-006 D-1, which adds `getDispatchRequest`). Presentation only: it decides whether the navigation shows
 * the entry; every call is authorised by its route. A contract test ties it to the seed.
 */
export const DISPATCH_EXCEPTION_PERMISSION = 'dispatch.exception.read';
/** The server gate of assigning a technician and of the list to choose from (`listTechniciansForRequest`). */
export const DISPATCH_ASSIGN_PERMISSION = 'dispatch.assign';

/**
 * The keys of the service-exception lists (FIX-OPSW-011 Part 2, D-9): Service Execution's staff read
 * (`work-order.staff-read`: the needs-person records, the refused completions, the unconfirmed
 * rejection paths, the work orders whose assignment ended) and Platform's job failures
 * (`job-failure.read`). Either one shows the entry and mounts the page; each list is read only with
 * its own key. Presentation only; a contract test ties them to the seed.
 */
export const WORK_ORDER_STAFF_READ_PERMISSION = 'work-order.staff-read';
export const JOB_FAILURE_READ_PERMISSION = 'job-failure.read';
export const SERVICE_EXCEPTION_PERMISSIONS: readonly string[] = Object.freeze([
  WORK_ORDER_STAFF_READ_PERMISSION,
  JOB_FAILURE_READ_PERMISSION,
]);

/**
 * The keys of the claim screens (FIX-OPSW-009 D-1; Trust & Risk's claim routes, migration 0079):
 * `risk.claim.read` shows the entry and mounts the pages; the other three only decide which forms are
 * shown. Presentation only: every claim command is authorised, and its separations checked, by its
 * route. A contract test ties them to the seed.
 */
export const CLAIM_READ_PERMISSION = 'risk.claim.read';
export const CLAIM_OPEN_PERMISSION = 'risk.claim.open';
export const CLAIM_PROGRESS_PERMISSION = 'risk.claim.progress';
export const CLAIM_DECIDE_PERMISSION = 'risk.claim.decide';

/**
 * The keys of the complaint and incident screens (FIX-OPSW-009 Part 2 D-13; migrations 0069 and
 * 0076): each `.read` shows its entry and mounts its pages; `.open` and `risk.complaint.advance` only
 * decide which forms are shown. Presentation only: every command is authorised by its route.
 */
export const COMPLAINT_READ_PERMISSION = 'risk.complaint.read';
export const COMPLAINT_OPEN_PERMISSION = 'risk.complaint.open';
export const COMPLAINT_ADVANCE_PERMISSION = 'risk.complaint.advance';
export const INCIDENT_READ_PERMISSION = 'risk.incident.read';
export const INCIDENT_OPEN_PERMISSION = 'risk.incident.open';

/**
 * The keys of the payment screens (FIX-OPSW-008 D-1, D-4; Commerce's staff routes, migrations 0072 and
 * 0118): the read's key shows the entry and mounts the pages; the others only decide which forms are
 * shown. Presentation only: every command is authorised by its route. A contract test ties them to the
 * seed and the contract.
 */
export const PAYMENT_STAFF_READ_PERMISSION = 'payment.staff-read';

export const NAVIGATION: readonly NavEntry[] = Object.freeze([
  Object.freeze({
    label: 'Operations home',
    path: '/ops',
    permission: OPERATIONS_ENTRY_PERMISSIONS,
  }),
  Object.freeze({
    label: 'AI review',
    path: '/ops/ai-review',
    permission: DIAGNOSIS_REVIEW_PERMISSION,
  }),
  Object.freeze({
    label: 'Credential review',
    path: '/ops/credentials',
    permission: CREDENTIAL_REVIEW_PERMISSION,
  }),
  Object.freeze({
    label: 'Dispatch exceptions',
    path: '/ops/dispatch',
    permission: DISPATCH_EXCEPTION_PERMISSION,
  }),
  Object.freeze({
    label: 'Service exceptions',
    path: '/ops/exceptions',
    permission: SERVICE_EXCEPTION_PERMISSIONS,
  }),
  // FIX-OPSW-003 D-7: the search route's key (`searchOperationalEntities`, ops-case.read)
  Object.freeze({
    label: 'Search',
    path: '/ops/search',
    permission: 'ops-case.read',
  }),
  // FIX-OPSW-009 D-1: the claims in one state and the claim workbench
  Object.freeze({
    label: 'Claims',
    path: '/ops/claims',
    permission: CLAIM_READ_PERMISSION,
  }),
  // FIX-OPSW-009 Part 2 D-13: the complaints and incidents of a work order and their workbenches
  Object.freeze({
    label: 'Complaints',
    path: '/ops/complaints',
    permission: COMPLAINT_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Incidents',
    path: '/ops/incidents',
    permission: INCIDENT_READ_PERMISSION,
  }),
  // FIX-OPSW-008 D-1: the payment exceptions and the payment and payout workbenches
  Object.freeze({
    label: 'Payments',
    path: '/ops/payments',
    permission: PAYMENT_STAFF_READ_PERMISSION,
  }),
]);

/** The entries the server's permission list shows. Presentation only. */
export function navigationFor(permissions: readonly string[]): readonly NavEntry[] {
  return sharedNavigationFor(NAVIGATION, permissions);
}

/**
 * The key of the Operations queue screens (FIX-OPSW-002 D-8: `listOpsQueues` and
 * `listOpsQueueCases`). Presentation only: it decides whether the home shows the queues and whether
 * the queue page mounts; every call is authorised by its route. A contract test ties it to the seed.
 */
export const OPS_QUEUE_PERMISSION = 'ops-queue.read';

/** The key of the "Take" action (FIX-OPSW-002 D-5: `assignOpsCase`). Presentation only, as above. */
export const OPS_CASE_ASSIGN_PERMISSION = 'ops-case.assign';

/**
 * The keys of the case workspace (FIX-OPSW-010 D-1, D-2). Presentation only, as above: the read's key
 * mounts the page, each command's key offers its action, and `user.read` offers the staff picker.
 */
export const OPS_CASE_READ_PERMISSION = 'ops-case.read';
export const OPS_CASE_ESCALATE_PERMISSION = 'ops-case.escalate';
export const OPS_CASE_NOTE_PERMISSION = 'ops-case.note.add';
export const OPS_CASE_RESOLVE_PERMISSION = 'ops-case.resolve';
export const OPS_CASE_CLOSE_PERMISSION = 'ops-case.close';
export const STAFF_USER_READ_PERMISSION = 'user.read';

/**
 * The manual-action keys (FIX-OPSW-011 D-2, D-3) and each kind's owning key, which the execute route
 * also checks (FIX-OPS-002 Part 2 D-26). Presentation only; `seed.contract.test.ts` and
 * `manual-actions.test.ts` tie them to the seed and the API's own table.
 */
/**
 * The key of the audit trails in the case workspace (FIX-OPSW-012 D-2; OD-W8-08 A: administrators
 * only). Presentation only: without it the section is absent and no audit read is sent; the route
 * authorises every read. `seed.contract.test.ts` ties it to the seed.
 */
export const AUDIT_EVENT_READ_PERMISSION = 'audit-event.read';

export const OPS_ACTION_PROPOSE_PERMISSION = 'ops-manual-action.propose';
export const OPS_ACTION_AUTHORIZE_PERMISSION = 'ops-manual-action.authorize';
export const OPS_ACTION_EXECUTE_PERMISSION = 'ops-manual-action.execute';
