import type {
  EndedAssignmentWorkOrderListResponse,
  JobFailureListResponse,
  NeedsPersonRecordListResponse,
  RefusedCompletionListResponse,
  UnconfirmedRejectionPathListResponse,
} from '@fixora/api-client';

import type { CaseDeps, CaseResult } from '../cases/case-api';
import { caseRefusalOf } from '../cases/refusals';
import { readCall } from '../dispatch/dispatch-api';

/**
 * The service-exception lists (FIX-OPSW-011 Part 2, D-9 to D-11): five staff reads the owning domains
 * already answer, each one keyset page from the cursor the screen holds (`after`, the previous page's
 * `next_after`). Read only: nothing here writes, and no list is cached. The refusals are the case
 * screens' mapping (deny by default, with the support reference).
 */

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
    caseRefusalOf,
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
    caseRefusalOf,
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
    caseRefusalOf,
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
    caseRefusalOf,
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
    caseRefusalOf,
  );
