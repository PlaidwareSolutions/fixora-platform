import type {
  ComplaintListResponse,
  ComplaintResponse,
  ComplaintStepRequest,
  OpenComplaintRequest,
} from '@fixora/api-client';

import {
  type ClaimDeps,
  type ClaimResult,
  type Opened,
  keyed,
  readWith,
  submit,
  withStateNow,
} from '../claims/claim-api';

/**
 * Every call the complaint screens make (FIX-OPSW-009 Part 2 D-14), with the claim screens'
 * mechanics (`claim-api.ts`: the generated client only, the credential renewed once, one
 * `Idempotency-Key` per submission from the in-memory draft store, no retry after a person change).
 * No server prose reaches a screen.
 */

export type ComplaintStatus = ComplaintResponse['status'];
/** The complaint states, in the machine's one order (Trust & Risk specification section 5). */
export const COMPLAINT_STATUSES: readonly ComplaintStatus[] = Object.freeze([
  'OPEN',
  'TRIAGED',
  'INVESTIGATING',
  'RESOLUTION_PENDING',
  'RESOLVED',
  'CLOSED',
]);

export type SubjectKind = OpenComplaintRequest['subject_kind'];
export const SUBJECT_KINDS: readonly SubjectKind[] = Object.freeze([
  'WORK_ORDER',
  'TECHNICIAN',
  'CONTRACTOR',
]);

/** The pattern of a category or reason code (the contract's): an upper-case token. */
export const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The complaints of one work order, newest first, at most 50 (`truncated` says more exist). */
export const readComplaints = (
  deps: ClaimDeps,
  workOrderId: string,
): Promise<ClaimResult<ComplaintListResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('listComplaints', { query: { work_order_id: workOrderId }, correlationId }),
  );

/** One complaint; the server audits the read. */
export const readComplaint = (
  deps: ClaimDeps,
  complaintId: string,
): Promise<ClaimResult<ComplaintResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getComplaint', { params: { complaintId }, correlationId }),
  );

/** The draft scope of one complaint's workbench. */
export const complaintScope = (complaintId: string): string => `complaints-${complaintId}`;
/** The draft scope of the complaint list (the work order looked at and the open form). */
export const COMPLAINT_LIST_SCOPE = 'complaints-list';

export const openComplaintBody = (
  workOrderId: string,
  subjectKind: SubjectKind,
  categoryCode: string,
): OpenComplaintRequest => ({
  work_order_id: workOrderId,
  subject_kind: subjectKind,
  category_code: categoryCode,
});

export const complaintStepBody = (expectedVersion: number): ComplaintStepRequest => ({
  expected_version: expectedVersion,
});

export async function openComplaint(
  deps: ClaimDeps,
  workOrderId: string,
  subjectKind: SubjectKind,
  categoryCode: string,
): Promise<ClaimResult<Opened<ComplaintResponse>>> {
  const body = openComplaintBody(workOrderId, subjectKind, categoryCode);
  const answer = await submit(deps, `${COMPLAINT_LIST_SCOPE}:open`, body, (intent) =>
    deps.api.call('openComplaint', { body, ...keyed(intent) }),
  );
  return withStateNow(answer, (opened) => readComplaint(deps, opened.complaint_id));
}

/** The five complaint steps; each carries only the version read (FIX-RISK-008 D-6). */
export type ComplaintStep = 'triage' | 'investigate' | 'propose' | 'resolve' | 'close';

export function complaintStep(
  deps: ClaimDeps,
  scope: string,
  complaintId: string,
  step: ComplaintStep,
  expectedVersion: number,
): Promise<ClaimResult<ComplaintResponse>> {
  const body = complaintStepBody(expectedVersion);
  const params = { complaintId };
  // one literal call per step, so the source scan sees every operation the app calls
  return submit(deps, `${scope}:${step}`, body, (intent) => {
    switch (step) {
      case 'triage':
        return deps.api.call('triageComplaint', { params, body, ...keyed(intent) });
      case 'investigate':
        return deps.api.call('startComplaintInvestigation', { params, body, ...keyed(intent) });
      case 'propose':
        return deps.api.call('proposeComplaintResolution', { params, body, ...keyed(intent) });
      case 'resolve':
        return deps.api.call('resolveComplaint', { params, body, ...keyed(intent) });
      case 'close':
        return deps.api.call('closeComplaint', { params, body, ...keyed(intent) });
    }
  });
}
