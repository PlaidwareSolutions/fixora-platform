'use client';

import type { OpsCaseViewResponse, OpsManualActionHistoryResponse } from '@fixora/api-client';
import { useCallback, useState } from 'react';

import { useServices } from '../app-context';
import { useReviewDeps } from '../review/use-review-data';
import { type ReadState, useRead } from '../use-read';
import {
  type CaseDeps,
  type StaffMember,
  readCase,
  readManualActions,
  readStaff,
} from './case-api';
import type { CaseResult } from './case-api';
import { type CaseAge, readCaseAge } from './case-age';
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
const AGE_READ_REPORT = Object.freeze({ name: 'case_age_load_failed', route: '/ops/cases' });
const STAFF_READ_REPORT = Object.freeze({ name: 'staff_list_load_failed', route: '/ops/cases' });

export const useCaseDeps = (): CaseDeps | undefined => useReviewDeps();

export function useCase(caseId: string): CaseRead<OpsCaseViewResponse> {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => readCase(d, caseId), [caseId]);
  return useRead(deps, read, CASE_READ_REPORT);
}

/** The case's age as the server measures it (FIX-OPSW-013 D-1), read with the case. */
export function useCaseAge(caseId: string): CaseRead<CaseAge> {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => readCaseAge(d, caseId), [caseId]);
  return useRead(deps, read, AGE_READ_REPORT);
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

/** The later pages shown after one read of the first page (D-3). */
export interface Later {
  /** The first page these later pages follow; a new read of the first page drops them. */
  readonly base: TimelinePage;
  readonly entries: readonly TimelineEntry[];
  readonly nextAfter: string | null;
  readonly refusal: CaseRefusal | undefined;
}

/** The later pages to show with `page`: none when they followed an earlier read of it (D-3). */
export const visibleLater = (
  stored: Later | undefined,
  page: TimelinePage | undefined,
): Later | undefined => (stored !== undefined && stored.base === page ? stored : undefined);

/**
 * What a later page's answer adds (D-3). An answer to a cursor the server no longer knows comes back
 * empty with no cursor: that is not the end of the timeline, so the first page is read again
 * (`refetch`), as it is for a refusal whose effect says the case is not as shown (review L-4, L-5).
 */
export function afterLaterPage(
  base: TimelinePage,
  shown: readonly TimelineEntry[],
  nextAfter: string,
  answer: CaseResult<TimelinePage>,
): { readonly later: Later; readonly refetch: boolean } {
  if (!answer.ok) {
    return {
      later: { base, entries: shown, nextAfter, refusal: answer.refusal },
      refetch: answer.refusal.effect === 'refetch',
    };
  }
  if (answer.data.entries.length === 0) {
    return { later: { base, entries: shown, nextAfter, refusal: undefined }, refetch: true };
  }
  return {
    later: {
      base,
      entries: appendPage(shown, answer.data.entries),
      nextAfter: answer.data.next_after,
      refusal: undefined,
    },
    refetch: false,
  };
}

/** A later read that threw instead of answering (review M-2): shown as the service being unavailable. */
const THREW: CaseRefusal = Object.freeze({ id: 'unavailable', effect: 'retry', reference: '' });

export function useTimeline(caseId: string): CaseTimeline {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => readTimeline(d, caseId), [caseId]);
  const { reporter } = useServices();
  const first = useRead(deps, read, TIMELINE_READ_REPORT);
  const page = first.state.phase === 'ready' ? first.state.data : undefined;
  const [stored, setStored] = useState<Later | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const later = visibleLater(stored, page);

  const entries = page === undefined ? [] : (later?.entries ?? page.entries);
  const nextAfter =
    page === undefined ? null : later === undefined ? page.next_after : later.nextAfter;
  const refreshFirst = first.refresh;

  const showMore = useCallback(() => {
    if (deps === undefined || page === undefined || nextAfter === null || loadingMore) return;
    setLoadingMore(true);
    const shown = later?.entries ?? page.entries;
    void readTimeline(deps, caseId, nextAfter)
      .then(
        (answer) => afterLaterPage(page, shown, nextAfter, answer),
        () => afterLaterPage(page, shown, nextAfter, { ok: false, refusal: THREW }),
      )
      .then(({ later: next, refetch }) => {
        if (next.refusal !== undefined) {
          reporter.report({
            kind: 'error',
            ...TIMELINE_READ_REPORT,
            state: next.refusal.id,
            correlationId: next.refusal.reference,
          });
        }
        setStored(next);
        if (refetch) refreshFirst();
      })
      .finally(() => {
        setLoadingMore(false);
      });
  }, [deps, page, nextAfter, loadingMore, later, caseId, refreshFirst, reporter]);

  return {
    read: first,
    entries,
    hasMore: nextAfter !== null,
    loadingMore,
    moreRefusal: later?.refusal,
    showMore,
  };
}
