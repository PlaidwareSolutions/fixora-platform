'use client';

import { ReadButton, Told } from '@fixora/staff-shell';
import { type ReactNode, useEffect, useRef, useState } from 'react';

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
  /** The last read failed; the list says why. */
  readonly failed?: boolean;
  readonly secondFactor?: { readonly reference: string };
}

interface ListProps<T> {
  readonly id: string;
  /** The page's route, for the report of a failed read; the exceptions page when left out. */
  readonly route?: string;
  /**
   * The rows hold a person's own words: once the server refuses the read, nothing of an earlier
   * answer is kept, and only a new answer shows rows again. A lost connection or a slow answer keeps it, as on every list.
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
  number,
  moved,
  onNext,
  onFirst,
}: ListProps<T> & {
  readonly after: string | undefined;
  /** Which page this is, from 1. */
  readonly number: number;
  /** The person went to this page with a button of this list. */
  readonly moved: boolean;
  readonly onNext: (cursor: string) => void;
  readonly onFirst: () => void;
}) {
  const read: CaseRead<T> = useExceptionList(reader, after, true, reportName, route, confidential);
  const { state, refresh, busy } = read;
  const [shownTick] = useState(refreshTick);
  const [page] = useState<object>({});
  const first = number === 1;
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
      failed: refusal !== undefined,
      ...(secondFactor === undefined ? {} : { secondFactor: { reference: secondFactor } }),
    });
  }, [id, busy, refusal, secondFactor, onStatus]);

  // the second factor is asked once, by the page (review L-2)
  const notice =
    refusal === undefined || secondFactor !== undefined ? null : (
      <CaseNotice refusal={refusal} reads="unsaid" />
    );
  if (state.phase === 'loading') return <Loading>Reading the list.</Loading>;
  if (state.phase === 'failed') {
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
      <Told answer={moved ? page : undefined}>Page {number} is shown.</Told>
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
            <ReadButton reading={busy} onPress={onFirst}>
              First page
            </ReadButton>
          )}
          {next === null ? null : (
            <ReadButton
              reading={busy}
              onPress={() => {
                onNext(next);
              }}
            >
              Next page
            </ReadButton>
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
  const [moved, setMoved] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // the pressed button goes with its page: the person goes on at the name of the same list
  const move = (): void => {
    setMoved(true);
    heading.current?.focus({ preventScroll: true });
  };
  const { id } = props;
  return (
    <section className="card check-list" aria-labelledby={`${id}-title`} data-list={id}>
      <div className="check-list-head">
        <h2 id={`${id}-title`} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <p className="help">{about}</p>
      </div>
      <ListPage
        key={after ?? 'first'}
        {...props}
        after={after}
        number={cursors.length + 1}
        moved={moved}
        onNext={(cursor) => {
          move();
          setCursors((previous) => (previous.at(-1) === after ? [...previous, cursor] : previous));
        }}
        onFirst={() => {
          move();
          setCursors([]);
        }}
      />
    </section>
  );
}
