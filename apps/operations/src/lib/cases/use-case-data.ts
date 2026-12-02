'use client';

import type { OpsCaseViewResponse, OpsManualActionHistoryResponse } from '@fixora/api-client';
import { useCallback, useState } from 'react';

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
import { type TimelineEntry, type TimelinePage, appendPage, readTimeline } from './timeline';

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
const TIMELINE_READ_REPORT = Object.freeze({ name: 'timeline_load_failed', route: '/ops/cases' });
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

/** The case's timeline (FIX-OPSW-004 D-1, D-3): the first page as read, and the later pages asked for. */
export interface CaseTimeline {
  readonly read: CaseRead<TimelinePage>;
  /** Every entry shown: the first page, then each later page asked for, oldest first. */
  readonly entries: readonly TimelineEntry[];
  /** The server said more entries follow the last one shown. */
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  /** A later page was refused; what is shown is kept. */
  readonly moreRefusal: CaseRefusal | undefined;
  readonly showMore: () => void;
}

interface Later {
  /** The first page these later pages follow; a new read of the first page drops them (D-3). */
  readonly base: TimelinePage;
  readonly entries: readonly TimelineEntry[];
  readonly nextAfter: string | null;
  readonly refusal: CaseRefusal | undefined;
}

export function useTimeline(caseId: string): CaseTimeline {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => readTimeline(d, caseId), [caseId]);
  const first = useRead(deps, read, TIMELINE_READ_REPORT);
  const page = first.state.phase === 'ready' ? first.state.data : undefined;
  const [stored, setStored] = useState<Later | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  // D-3: what was added to an earlier read of the first page is not shown with a new one
  const later = stored !== undefined && stored.base === page ? stored : undefined;

  const entries = page === undefined ? [] : (later?.entries ?? page.entries);
  const nextAfter =
    page === undefined ? null : later === undefined ? page.next_after : later.nextAfter;

  const showMore = useCallback(() => {
    if (deps === undefined || page === undefined || nextAfter === null || loadingMore) return;
    setLoadingMore(true);
    const shown = later?.entries ?? page.entries;
    void readTimeline(deps, caseId, nextAfter).then((answer) => {
      setLoadingMore(false);
      setStored(
        answer.ok
          ? {
              base: page,
              entries: appendPage(shown, answer.data.entries),
              nextAfter: answer.data.next_after,
              refusal: undefined,
            }
          : { base: page, entries: shown, nextAfter, refusal: answer.refusal },
      );
    });
  }, [deps, page, nextAfter, loadingMore, later, caseId]);

  return {
    read: first,
    entries,
    hasMore: nextAfter !== null,
    loadingMore,
    moreRefusal: later?.refusal,
    showMore,
  };
}
