import type {
  ApiFailure,
  EndedAssignmentWorkOrderListResponse,
  JobFailureListResponse,
  NeedsPersonRecordListResponse,
  OpenCustomerConcernListResponse,
  RefusedCompletionListResponse,
  UnconfirmedRejectionPathListResponse,
} from '@fixora/api-client';

import type { CaseDeps, CaseResult } from '../cases/case-api';
import { type CaseRefusal, caseRefusalOf } from '../cases/refusals';
import { refusalOf } from '../review/refusals';
import { readCall } from '../dispatch/dispatch-api';

/**
 * The service-exception lists (FIX-OPSW-011 Part 2, D-9 to D-11): five staff reads the owning domains
 * already answer, each one keyset page from the cursor the screen holds (`after`, the previous page's
 * `next_after`). Read only: nothing here writes, and no list is cached. The refusals are the case
 * screens' mapping (deny by default, with the support reference).
 */

/**
 * A list read's refusal (review L-5): the case mapping, except that a refused read never shows the
 * write-recovery text (`write_rejected`); that answer takes the generic deny with its reference.
 */
export function listRefusalOf(failure: ApiFailure): CaseRefusal {
  const mapped = caseRefusalOf(failure);
  return mapped.id === 'write_rejected' ? refusalOf(failure) : mapped;
}

const query = (after: string | undefined): { after?: string } =>
  after === undefined ? {} : { after };

/** Service Execution: the consumer refusals a person must resolve (FIX-SVC-007). */
export const readNeedsPerson = (
  deps: CaseDeps,
  after: string | undefined,
): Promise<CaseResult<NeedsPersonRecordListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listNeedsPersonRecords', { query: query(after), correlationId }),
    listRefusalOf,
  );

/** Service Execution: the completions refused because no completion condition is configured. */
export const readRefusedCompletions = (
  deps: CaseDeps,
  after: string | undefined,
): Promise<CaseResult<RefusedCompletionListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listRefusedCompletions', { query: query(after), correlationId }),
    listRefusalOf,
  );

/** Service Execution: the rejection paths awaiting a person's confirmation (G-TECH-009-1). */
export const readUnconfirmedPaths = (
  deps: CaseDeps,
  after: string | undefined,
): Promise<CaseResult<UnconfirmedRejectionPathListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listUnconfirmedRejectionPaths', { query: query(after), correlationId }),
    listRefusalOf,
  );

/** Service Execution: the work orders frozen because their assignment ended (OD-SVC-003-02). */
export const readEndedAssignments = (
  deps: CaseDeps,
  after: string | undefined,
): Promise<CaseResult<EndedAssignmentWorkOrderListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listEndedAssignmentWorkOrders', { query: query(after), correlationId }),
    listRefusalOf,
  );

/** Service Execution: what customers reported about completed work not yet closed (FIX-HO-014). */
export const readReportedProblems = (
  deps: CaseDeps,
  after: string | undefined,
): Promise<CaseResult<OpenCustomerConcernListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listOpenCustomerConcerns', { query: query(after), correlationId }),
    listRefusalOf,
  );

/** Platform: the open job failures, newest last failure first (FIX-PLAT-009). */
export const readJobFailures = (
  deps: CaseDeps,
  after: string | undefined,
): Promise<CaseResult<JobFailureListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listJobFailures', {
        query: { status: 'open', ...query(after) },
        correlationId,
      }),
    listRefusalOf,
  );
