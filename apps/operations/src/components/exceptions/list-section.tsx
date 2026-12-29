'use client';

import { type ReactNode, useEffect, useState } from 'react';

import type { CaseRead } from '../../lib/cases/use-case-data';
import {
  EXCEPTIONS_ROUTE,
  type ListReader,
  useExceptionList,
} from '../../lib/exceptions/use-exception-data';
import { CaseNotice } from '../cases/case-notice';
import { Loading } from '../blocks';

/**
 * One staff list read a keyset page at a time (FIX-OPSW-011 Part 2, D-10): the service exceptions and
 * the problems customers reported.
 */

/** What a list tells the page: a read in flight, and a refusal that needs the second factor. */
export interface ListStatus {
  readonly busy: boolean;
  readonly secondFactor?: { readonly reference: string };
}

interface ListProps<T> {
  readonly id: string;
  /** The page's route, for the report of a failed read; the exceptions page when left out. */
  readonly route?: string;
  /**
   * The rows hold a person's own words: once the server refuses the read, nothing of an earlier
   * answer stays on the screen. A lost connection or a slow answer keeps it, as on every list.
   */
  readonly confidential?: boolean;
  readonly reader: ListReader<T>;
  readonly reportName: string;
  readonly refreshTick: number;
  readonly count: (data: T) => number;
  readonly children: (data: T) => ReactNode;
  readonly onStatus: (id: string, status: ListStatus) => void;
}

/**
 * One page of one list: its own read from its cursor (review M-1: keyed by the cursor, so a new page
 * starts loading with nothing of the previous page shown or offered), its refusal, and the table.
 */
function ListPage<T extends { readonly next_after: string | null }>({
  id,
  route = EXCEPTIONS_ROUTE,
  confidential = false,
  reader,
  reportName,
  refreshTick,
  count,
  children,
  onStatus,
  after,
  first,
  onNext,
  onFirst,
}: ListProps<T> & {
  readonly after: string | undefined;
  readonly first: boolean;
  readonly onNext: (cursor: string) => void;
  readonly onFirst: () => void;
}) {
  const read: CaseRead<T> = useExceptionList(reader, after, true, reportName, route);
  const { state, refresh, busy } = read;
  const [shownTick] = useState(refreshTick);
  useEffect(() => {
    // the page's Refresh; a page mounted after a Refresh has already read once
    if (refreshTick > shownTick) refresh();
  }, [refreshTick, shownTick, refresh]);

  const refusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor = refusal?.effect === 'second_factor' ? refusal.reference : undefined;
  useEffect(() => {
    onStatus(id, {
      busy,
      ...(secondFactor === undefined ? {} : { secondFactor: { reference: secondFactor } }),
    });
  }, [id, busy, secondFactor, onStatus]);

  // the second factor is asked once, by the page (review L-2)
  const notice =
    refusal === undefined || secondFactor !== undefined ? null : <CaseNotice refusal={refusal} />;
  if (state.phase === 'loading') return <Loading>Reading the list.</Loading>;
  const withdrawn = confidential && refusal !== undefined && refusal.effect !== 'retry';
  if (state.phase === 'failed' || withdrawn) {
    return (
      <>
        {notice}
        {first ? null : (
          <p>
            <button type="button" className="secondary" onClick={onFirst}>
              First page
            </button>
          </p>
        )}
      </>
    );
  }
  const next = state.data.next_after;
  return (
    <>
      {notice}
      {count(state.data) === 0 ? (
        <p className="nothing" data-testid={`${id}-empty`}>
          {first ? 'Nothing is waiting on this list.' : 'This page is empty.'}
        </p>
      ) : (
        children(state.data)
      )}
      {first && next === null ? null : (
        <div className="actions">
          {first ? null : (
            <button type="button" className="secondary" disabled={busy} onClick={onFirst}>
              First page
            </button>
          )}
          {next === null ? null : (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                onNext(next);
              }}
            >
              Next page
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** One list: its title and the cursors of the pages before the one shown (none: the first page). */
export function ListSection<T extends { readonly next_after: string | null }>({
  title,
  about,
  ...props
}: ListProps<T> & { readonly title: string; readonly about: string }) {
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const after = cursors.at(-1);
  const { id } = props;
  return (
    <section className="card check-list" aria-labelledby={`${id}-title`} data-list={id}>
      <div className="check-list-head">
        <h2 id={`${id}-title`}>{title}</h2>
        <p className="help">{about}</p>
      </div>
      <ListPage
        key={after ?? 'first'}
        {...props}
        after={after}
        first={cursors.length === 0}
        onNext={(cursor) => {
          setCursors((previous) => (previous.at(-1) === after ? [...previous, cursor] : previous));
        }}
        onFirst={() => {
          setCursors([]);
        }}
      />
    </section>
  );
}
