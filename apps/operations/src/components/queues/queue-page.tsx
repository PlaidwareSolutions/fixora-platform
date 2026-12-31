'use client';

import { Told, takeFocus } from '@fixora/staff-shell';
import type {
  OpsCaseSummary,
  OpsQueueCasePageResponse,
  StatusStreamEvent,
  StreamingApiClient,
} from '@fixora/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { OPS_CASE_ASSIGN_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import {
  ASSIGNEE_FILTERS,
  ASSIGNEE_LABEL,
  ORDER_FILTERS,
  ORDER_LABEL,
  type QueueFilters,
  STATE_FILTERS,
  ageOf,
  caseStateLabel,
  filtersFrom,
  queueLabel,
  searchOf,
  takeable,
} from '../../lib/queues/filters';
import { knownQueueLabel } from '../../lib/queues/known-queues';
import { type QueueDeps, queueScope, takeCase } from '../../lib/queues/queues-api';
import type { QueueRefusal } from '../../lib/queues/refusals';
import { useQueueCases, useQueueDeps } from '../../lib/queues/use-queue-data';
import { isUrgent } from '../../lib/queues/urgent';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { ShellContext, type ShellState, useShell } from '../../lib/shell-context';
import { useLiveRefresh, useStreamOpener } from '../../lib/use-live-refresh';
import { readableCode } from '../../lib/words';
import {
  Cell,
  DoneHere,
  type DoneMessage,
  Empty,
  Loading,
  Records,
  RowHead,
  When,
} from '../blocks';
import { LiveStatus } from '../live-status';
import { OfflineNotice } from '../offline-notice';
import { ConfirmButton } from '../review/confirm-button';
import { PageHead, RefreshButton } from '../page-head';
import { shortRef } from '../review/labels';
import { UrgentMark } from './incident-notice';
import { QueueNotice } from './queue-notice';

/**
 * One queue's page (FIX-OPSW-002 D-4 to D-7): the server's page for the filters in the URL, at most
 * 100 cases with no paging (G-OPSW-002-1). There is no client-side filter or sort and no threshold; an
 * open incident case comes first from the server and says so (G-OPS-004-10). "Take" assigns a case to the signed-in person after a confirmation that states what
 * changes (D-5); offline, a stale read or a read in flight switch it off (D-6). Each row links to the
 * case workspace (FIX-OPSW-010 D-6).
 */

/** Section 15 names (OD-W8-26 A, D-9): a submitted take and a refused or failed one. */
export const TAKE_REPORTS: ActionReportNames = Object.freeze({
  ok: 'case_take_submitted',
  failed: 'case_take_refused',
  route: '/ops/queues',
});

export interface TakeContext {
  readonly deps: QueueDeps;
  readonly scope: string;
  readonly userId: string;
  readonly onDone: (message: string) => void;
  readonly onRefusal: (refusal: QueueRefusal) => void;
}

function TakeAction({
  entry,
  context,
}: {
  readonly entry: OpsCaseSummary;
  readonly context: TakeContext;
}) {
  const action = useAction<QueueRefusal>(TAKE_REPORTS);
  const ref = shortRef(entry.id);
  return (
    <span data-action="take">
      <ConfirmButton
        label="Take"
        about={`case ${ref}`}
        statement={`Assign case ${ref} to you. If another person holds it, it moves to you.`}
        busy={action.busy}
        onConfirm={() => {
          void action.run(
            'take',
            () => takeCase(context.deps, context.scope, entry.id, context.userId, entry.version),
            {
              onOk: () => {
                context.onDone(`Case ${ref} is assigned to you.`);
              },
              onRefusal: context.onRefusal,
            },
          );
        }}
      />
    </span>
  );
}

function Row({
  entry,
  now,
  take,
}: {
  readonly entry: OpsCaseSummary;
  readonly now: Date;
  readonly take: TakeContext | undefined;
}) {
  return (
    <tr role="row" data-case={entry.id}>
      <RowHead>
        <Link href={`/ops/cases/${entry.id}`} aria-label={`Open case ${shortRef(entry.id)}`}>
          {shortRef(entry.id)}
        </Link>
        <span className="row-note">{readableCode(entry.case_kind)}</span>
        {isUrgent(entry) ? <UrgentMark /> : null}
      </RowHead>
      <Cell label="About">
        {readableCode(entry.subject_type)}
        <span className="row-note">
          <code>{shortRef(entry.subject_id)}</code>
        </span>
      </Cell>
      <Cell label="State">
        <span className="chip">{caseStateLabel(entry.state)}</span>
      </Cell>
      <Cell label="Opened">
        <When iso={entry.opened_at} />
        <span className="row-note">{ageOf(entry.opened_at, now)} old</span>
      </Cell>
      <Cell label="Last change">
        <When iso={entry.state_changed_at} />
      </Cell>
      <Cell label="Action">
        {take !== undefined && takeable(entry.state) ? (
          <TakeAction entry={entry} context={take} />
        ) : (
          'None'
        )}
      </Cell>
    </tr>
  );
}

interface Chosen {
  /** The choice whose link brought the person here, as `filter:choice`. */
  readonly came?: string | undefined;
  readonly onChoose?: ((choice: string) => void) | undefined;
}

/** What is chosen now. It takes the focus of the link it replaces, and only then. */
function ChosenFilter({ text, arrived }: { readonly text: string; readonly arrived: boolean }) {
  const place = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (arrived) takeFocus(place.current);
  }, [arrived]);
  return (
    <strong ref={place} tabIndex={-1} aria-current="true">
      {text}
      <span className="heard-only"> (chosen)</span>
    </strong>
  );
}

/** One filter's choices as links: "Any" and each value the server accepts (D-4). */
function FilterLinks<K extends keyof QueueFilters>({
  name,
  label,
  values,
  labelOf,
  filters,
  base,
  usual,
  came,
  onChoose,
}: {
  readonly name: K;
  readonly label: string;
  readonly values: readonly NonNullable<QueueFilters[K]>[];
  readonly labelOf: (value: NonNullable<QueueFilters[K]>) => string;
  readonly filters: QueueFilters;
  readonly base: string;
  /** What the server does when nothing is chosen, where that is one of the values: then no "Any". */
  readonly usual?: NonNullable<QueueFilters[K]>;
} & Chosen) {
  const hrefFor = (value: NonNullable<QueueFilters[K]> | undefined): string => {
    const next = new URLSearchParams(searchOf(filters));
    if (value === undefined) next.delete(name);
    else next.set(name, value);
    // through the allowlist again, so only the server's values reach the URL
    return `${base}${searchOf(filtersFrom(next))}`;
  };
  const current = filters[name] ?? usual;
  const choices: {
    readonly key: string;
    readonly text: string;
    readonly href: string;
    readonly on: boolean;
  }[] = [
    ...(usual === undefined
      ? [{ key: 'any', text: 'Any', href: hrefFor(undefined), on: current === undefined }]
      : []),
    ...values.map((value) => ({
      key: value,
      text: labelOf(value),
      href: hrefFor(value),
      on: current === value,
    })),
  ];
  return (
    <li data-filter={name}>
      <span className="filter-name">{label}</span>{' '}
      {choices.map((choice) => (
        <Fragment key={choice.key}>
          {choice.on ? (
            <ChosenFilter text={choice.text} arrived={came === `${name}:${choice.key}`} />
          ) : (
            <Link
              href={choice.href}
              onClick={() => {
                onChoose?.(`${name}:${choice.key}`);
              }}
            >
              {choice.text}
            </Link>
          )}{' '}
        </Fragment>
      ))}
    </li>
  );
}

/** The filters as links mirrored to the query string, so a reload or a shared link reads the same. */
export function QueueFilterBar({
  filters,
  base,
  came,
  onChoose,
}: {
  readonly filters: QueueFilters;
  readonly base: string;
} & Chosen) {
  return (
    <nav className="filters" aria-label="Filters" data-testid="queue-filters">
      <ul>
        <FilterLinks
          name="state"
          label="State"
          values={STATE_FILTERS}
          labelOf={caseStateLabel}
          filters={filters}
          base={base}
          came={came}
          onChoose={onChoose}
        />
        <FilterLinks
          name="assignee"
          label="Held by"
          values={ASSIGNEE_FILTERS}
          labelOf={(v) => ASSIGNEE_LABEL[v]}
          filters={filters}
          base={base}
          came={came}
          onChoose={onChoose}
        />
        <FilterLinks
          name="order"
          label="Order"
          values={ORDER_FILTERS}
          labelOf={(v) => ORDER_LABEL[v]}
          filters={filters}
          base={base}
          came={came}
          onChoose={onChoose}
          usual="oldest"
        />
      </ul>
    </nav>
  );
}

/** The page's table for one answer of the server. */
export function QueuePageBody({
  page,
  now,
  take,
  narrowed = true,
}: {
  readonly page: OpsQueueCasePageResponse;
  readonly now: Date;
  readonly take: TakeContext | undefined;
  /** A state or a holder was chosen, so an empty list is not an empty queue. */
  readonly narrowed?: boolean;
}) {
  return (
    <section aria-labelledby="queue-cases-title" data-section="queue-cases">
      <div className="section-title">
        <h2 id="queue-cases-title">Cases that are not closed</h2>
      </div>
      {page.has_more ? (
        <p role="status" data-testid="has-more">
          Showing the first {page.cases.length} cases. Narrow the filters to see others.
        </p>
      ) : null}
      {page.cases.length === 0 ? (
        <Empty icon="inbox" testId="queue-empty">
          {narrowed
            ? 'No case matches these filters. Choose “Any” to see the others.'
            : 'No case is waiting in this queue.'}
        </Empty>
      ) : (
        <Records
          label="Cases of the queue (list)"
          caption="Cases that are not closed, in this queue"
          columns={['Case', 'About', 'State', 'Opened', 'Last change', 'Action']}
        >
          {page.cases.map((entry) => (
            <Row key={entry.id} entry={entry} now={now} take={take} />
          ))}
        </Records>
      )}
    </section>
  );
}

/**
 * The take's context, or `undefined` when Take is not offered (D-5): the person's list must hold
 * `ops-case.assign` (presentation only; the route authorises the call) and the shell must name them.
 */
export function takeContextFor(
  shell: ShellState,
  deps: QueueDeps | undefined,
  queueId: string,
  handlers: Pick<TakeContext, 'onDone' | 'onRefusal'>,
): TakeContext | undefined {
  if (deps === undefined || shell.userId === undefined) return undefined;
  if (!holdsAny(shell.permissions ?? [], OPS_CASE_ASSIGN_PERMISSION)) return undefined;
  return { deps, scope: queueScope(queueId), userId: shell.userId, ...handlers };
}

export function QueuePage({ queueId }: { readonly queueId: string }) {
  const filters = filtersFrom(useSearchParams());
  // review M-2: another filter is another page; nothing read, answered or refused carries over, so
  // the rows of the previous filter never show (or offer Take) under the new filter's labels
  // the link that was pressed is gone on the page it leads to: the choice made there takes the focus
  const [came, setCame] = useState<string | undefined>(undefined);
  return (
    <QueuePageForFilters
      key={searchOf(filters)}
      queueId={queueId}
      filters={filters}
      came={came}
      onChoose={setCame}
    />
  );
}

function QueuePageForFilters({
  queueId,
  filters,
  came,
  onChoose,
}: {
  readonly queueId: string;
  readonly filters: QueueFilters;
  /** The choice whose link brought the person here. */
  readonly came: string | undefined;
  readonly onChoose: (choice: string) => void;
}) {
  const { state, refresh, busy, offline } = useQueueCases(queueId, filters);
  /** This page, told once when it has come by a filter; not again when it is read again. */
  const [page] = useState<object>({});
  const deps = useQueueDeps();
  // FIX-OPSW-014 D-8: the queue's stream, opened once the first read answered; it only reads again
  const openQueueStream = useCallback(
    (api: StreamingApiClient, onEvent: (event: StatusStreamEvent) => void) =>
      api.openStatusStream('streamOpsQueueEvents', { params: { queueId }, onEvent }),
    [queueId],
  );
  const live = useLiveRefresh({
    open: useStreamOpener(deps?.api, openQueueStream, state.phase === 'ready'),
    refresh,
    busy,
    route: '/ops/queues',
  });
  const shell = useShell();
  const { reporter } = useServices();
  const [notice, setNotice] = useState<QueueRefusal | undefined>(undefined);
  const [done, setDone] = useState<DoneMessage | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/queues' });
  }, [reporter]);

  const take = takeContextFor(shell, deps, queueId, {
    onDone: (message) => {
      setNotice(undefined);
      setDone({ text: message });
      refresh();
    },
    onRefusal: (refusal) => {
      setDone(undefined);
      setNotice(refusal);
      if (refusal.effect === 'refetch') refresh();
    },
  });
  // known at the move where it can be: that is when a screen reader is told the page's name
  const name =
    state.phase === 'ready' ? queueLabel(state.data.queue.queue_key) : knownQueueLabel(queueId);
  // actions wait for a failed re-read, a lost connection and a read in flight (D-6, amendment A-43)
  const readFailed =
    state.phase === 'failed' || (state.phase === 'ready' && state.stale !== undefined);
  const actionsOff = readFailed || offline || busy;

  return (
    <>
      <PageHead
        title={name === undefined ? 'Queue' : `${name} queue`}
        lead="The cases of one queue that are not closed. Open a case to work on it, or take it from here."
        back={{ href: '/ops', label: 'Back to the Operations home' }}
      >
        <LiveStatus state={live.state} />
        <RefreshButton
          busy={busy}
          failed={readFailed}
          onRefresh={() => {
            shell.retryAccess?.();
            refresh();
            live.reconnect();
          }}
        />
      </PageHead>
      <QueueFilterBar
        filters={filters}
        base={`/ops/queues/${queueId}`}
        came={came}
        onChoose={onChoose}
      />
      {offline ? (
        <OfflineNotice>
          Take is switched off; the queue is read again when you are back online.
        </OfflineNotice>
      ) : null}
      {done === undefined ? null : <DoneHere message={done} settled={!busy} />}
      {notice === undefined ? null : (
        <QueueNotice
          refusal={notice}
          reads={{
            failed: readFailed,
            running: busy,
          }}
        />
      )}
      {state.phase === 'loading' ? <Loading>Reading the queue.</Loading> : null}
      {state.phase === 'failed' ? <QueueNotice refusal={state.refusal} reads="unsaid" /> : null}
      {state.phase === 'ready' ? (
        <>
          <Told answer={came === undefined ? undefined : page}>
            {`${String(state.data.cases.length)} ${state.data.cases.length === 1 ? 'case is' : 'cases are'} shown.`}
          </Told>
          {state.stale === undefined ? null : <QueueNotice refusal={state.stale} reads="unsaid" />}
          <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
            <QueuePageBody
              page={state.data}
              now={new Date()}
              take={take}
              narrowed={filters.state !== undefined || filters.assignee !== undefined}
            />
          </ShellContext.Provider>
        </>
      ) : null}
    </>
  );
}
