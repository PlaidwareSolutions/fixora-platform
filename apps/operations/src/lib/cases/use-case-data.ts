'use client';

import type { OpsCaseViewResponse, OpsManualActionHistoryResponse } from '@fixora/api-client';
import { useCallback } from 'react';

import { useReviewDeps } from '../review/use-review-data';
import { type ReadState, useRead } from '../use-read';
import {
  type CaseDeps,
  type StaffMember,
  readCase,
  readManualActions,
  readStaff,
} from './case-api';
import type { CaseRefusal } from './refusals';

/**
 * The reads of the case workspace (FIX-OPSW-010 D-1, D-4), through the shared `useRead`: on open, on
 * visibility, when back online and on Refresh, with no timer (OD-W8-20). What is shown is the
 * server's latest answer; nothing is kept across screens.
 */

export type CaseRead<T> = ReadState<T, CaseRefusal>;

const CASE_READ_REPORT = Object.freeze({ name: 'case_load_failed', route: '/ops/cases' });
const ACTIONS_READ_REPORT = Object.freeze({
  name: 'manual_actions_load_failed',
  route: '/ops/cases',
});
const STAFF_READ_REPORT = Object.freeze({ name: 'staff_list_load_failed', route: '/ops/cases' });

export const useCaseDeps = (): CaseDeps | undefined => useReviewDeps();

export function useCase(caseId: string): CaseRead<OpsCaseViewResponse> {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => readCase(d, caseId), [caseId]);
  return useRead(deps, read, CASE_READ_REPORT);
}

/** The assignee picker's staff (G-OPS-002-3 A). `enabled` false sends nothing. */
export function useStaff(enabled: boolean): CaseRead<readonly StaffMember[]> {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => readStaff(d), []);
  return useRead(deps, enabled ? read : undefined, STAFF_READ_REPORT);
}

/** The case's manual actions (FIX-OPSW-011 D-1). */
export function useManualActions(caseId: string): CaseRead<OpsManualActionHistoryResponse> {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => readManualActions(d, caseId), [caseId]);
  return useRead(deps, read, ACTIONS_READ_REPORT);
}
