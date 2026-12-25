'use client';

import type {
  EndedAssignmentWorkOrderListResponse,
  JobFailureListResponse,
  NeedsPersonRecordListResponse,
  RefusedCompletionListResponse,
  UnconfirmedRejectionPathListResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { StateView } from '@fixora/staff-shell';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import {
  JOB_FAILURE_READ_PERMISSION,
  OPS_CASE_READ_PERMISSION,
  WORK_ORDER_STAFF_READ_PERMISSION,
  holdsAny,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import type { CaseRead } from '../../lib/cases/use-case-data';
import {
  readEndedAssignments,
  readJobFailures,
  readNeedsPerson,
  readRefusedCompletions,
  readUnconfirmedPaths,
} from '../../lib/exceptions/exceptions-api';
import {
  EXCEPTIONS_ROUTE,
  type ListReader,
  useExceptionList,
} from '../../lib/exceptions/use-exception-data';
import { useShell } from '../../lib/shell-context';
import { useRefreshTriggers } from '../../lib/use-read';
import { CaseNotice } from '../cases/case-notice';
import { OfflineNotice } from '../offline-notice';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';

/**
 * The service-exception lists (FIX-OPSW-011 Part 2, D-9 to D-12; OD-W5-02 option B): the records the
 * owning domains say a person must look at, each as its owner's staff read answers it, one keyset
 * page at a time. Read only: this page changes nothing and decides nothing (no age band, no priority,
 * no count of its own). A record is resolved through its owning command, from its case's manual
 * actions where a kind exists, or through the staff script.
 */

/** Plain labels for the server's closed values; a value not listed is shown as the server sent it. */
const label = (table: Readonly<Record<string, string>>, value: string): string =>
  Object.hasOwn(table, value) ? (table[value] ?? value) : value;

export const NEEDS_PERSON_KIND: Readonly<Record<string, string>> = Object.freeze({
  CREATION_NEEDS_PERSON: 'The work order could not be created',
  VISIT_NOT_REACHED: 'The arrival is no longer on the live appointment',
});

export const COMPLETION_BASIS: Readonly<Record<string, string>> = Object.freeze({
  POLICY_NOT_COMPOSED: 'No completion policy is composed',
  NO_ACTIVE_VERSION: 'No completion policy version is active',
  POLICY_OUTCOME_NOT_DECIDED: 'The policy did not decide the outcome',
  DENY_WITHOUT_SHORTFALL: 'The policy refused without naming what is missing',
  CONDITIONS_INVALID: 'The completion conditions are not valid',
});

export const PATH_CHOICE: Readonly<Record<string, string>> = Object.freeze({
  RESUME: 'Resume the work',
  CANCEL: 'Cancel the work order',
});

export const PATH_LIVENESS: Readonly<Record<string, string>> = Object.freeze({
  AWAITING_PERSON: 'Can be confirmed now',
  FROZEN_ASSIGNMENT_ENDED: 'Cannot be confirmed: the assignment ended',
  UNKNOWN: 'Not known: the assignment could not be read',
});

export const CLOSE_STATUS: Readonly<Record<string, string>> = Object.freeze({
  CLOSABLE: 'Can be closed now',
  UNKNOWN: 'Not known: the assignment could not be read',
});

const orNone = (value: string | null, none = 'None'): ReactNode =>
  value === null ? none : <code>{value}</code>;
const ref = (id: string | null): ReactNode => (id === null ? 'None' : <code>{shortRef(id)}</code>);

/** What a list tells the page: a read in flight, and a refusal that needs the second factor. */
export interface ListStatus {
  readonly busy: boolean;
  readonly secondFactor?: { readonly reference: string };
}

interface ListProps<T> {
  readonly id: string;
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
  const read: CaseRead<T> = useExceptionList(reader, after, true, reportName);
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
  if (state.phase === 'loading') return <p role="status">Reading the list.</p>;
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
      {count(state.data) === 0 ? (
        <p data-testid={`${id}-empty`}>
          {first ? 'Nothing is waiting on this list.' : 'This page is empty.'}
        </p>
      ) : (
        children(state.data)
      )}
      <p>
        {first ? null : (
          <button type="button" className="secondary" disabled={busy} onClick={onFirst}>
            First page
          </button>
        )}{' '}
        {next === null ? null : (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onNext(next);
            }}
          >
            Next page
          </button>
        )}
      </p>
    </>
  );
}

/** One list: its title and the cursors of the pages before the one shown (none: the first page). */
function ListSection<T extends { readonly next_after: string | null }>({
  title,
  about,
  ...props
}: ListProps<T> & { readonly title: string; readonly about: string }) {
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const after = cursors.at(-1);
  const { id } = props;
  return (
    <section aria-labelledby={`${id}-title`} data-list={id}>
      <h2 id={`${id}-title`}>{title}</h2>
      <p>{about}</p>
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

export function NeedsPersonTable({ data }: { readonly data: NeedsPersonRecordListResponse }) {
  return (
    <table>
      <caption>Oldest first, as the server listed them</caption>
      <thead>
        <tr>
          <th scope="col">Record</th>
          <th scope="col">What happened</th>
          <th scope="col">Code</th>
          <th scope="col">Request</th>
          <th scope="col">Work order</th>
          <th scope="col">Work order state</th>
          <th scope="col">Recorded</th>
        </tr>
      </thead>
      <tbody>
        {data.records.map((r) => (
          <tr key={r.record_id} data-record={r.record_id}>
            <th scope="row">{ref(r.record_id)}</th>
            <td>{label(NEEDS_PERSON_KIND, r.kind)}</td>
            <td>{orNone(r.error_code)}</td>
            <td>{ref(r.service_request_id)}</td>
            <td>{ref(r.work_order_id)}</td>
            <td>{r.work_order_state ?? 'None'}</td>
            <td>{when(r.recorded_at)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RefusedCompletionTable({ data }: { readonly data: RefusedCompletionListResponse }) {
  return (
    <table>
      <caption>Oldest first; each row is one refused attempt and the refusal still stands</caption>
      <thead>
        <tr>
          <th scope="col">Work order</th>
          <th scope="col">Why</th>
          <th scope="col">Code</th>
          <th scope="col">Version read</th>
          <th scope="col">State now</th>
          <th scope="col">Attempted</th>
        </tr>
      </thead>
      <tbody>
        {data.refused_completions.map((r) => (
          <tr key={r.record_id} data-record={r.record_id}>
            <th scope="row">{ref(r.work_order_id)}</th>
            <td>{label(COMPLETION_BASIS, r.basis)}</td>
            <td>{orNone(r.refusal_code)}</td>
            <td>{r.work_order_version}</td>
            <td>{r.work_order_state ?? 'None'}</td>
            <td>{when(r.attempted_at)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RejectionPathTable({
  data,
}: {
  readonly data: UnconfirmedRejectionPathListResponse;
}) {
  return (
    <table>
      <caption>Oldest choice first</caption>
      <thead>
        <tr>
          <th scope="col">Work order</th>
          <th scope="col">Technician’s choice</th>
          <th scope="col">Chosen</th>
          <th scope="col">Version</th>
          <th scope="col">Can it be confirmed</th>
        </tr>
      </thead>
      <tbody>
        {data.rejection_paths.map((r) => (
          <tr key={r.work_order_id} data-record={r.work_order_id}>
            <th scope="row">{ref(r.work_order_id)}</th>
            <td>{label(PATH_CHOICE, r.choice)}</td>
            <td>{when(r.chosen_at)}</td>
            <td>{r.work_order_version}</td>
            <td>{label(PATH_LIVENESS, r.liveness)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function EndedAssignmentTable({
  data,
}: {
  readonly data: EndedAssignmentWorkOrderListResponse;
}) {
  return (
    <>
      {data.reason_codes === null ? (
        <p className="notice" data-testid="close-reasons-none">
          No close reason is composed, so the server closes none of these yet.
        </p>
      ) : (
        <p>
          The close accepts these reasons now:{' '}
          <span data-testid="close-reasons">
            {data.reason_codes.map((code, index) => (
              <span key={code}>
                {index === 0 ? null : ', '}
                <code>{code}</code>
              </span>
            ))}
          </span>
          .
        </p>
      )}
      <table>
        <caption>Oldest entry into its current state first</caption>
        <thead>
          <tr>
            <th scope="col">Work order</th>
            <th scope="col">State</th>
            <th scope="col">In this state since</th>
            <th scope="col">Assignment ended</th>
            <th scope="col">End reason</th>
            <th scope="col">Recorded path</th>
            <th scope="col">Can it be closed</th>
          </tr>
        </thead>
        <tbody>
          {data.work_orders.map((r) => (
            <tr key={r.work_order_id} data-record={r.work_order_id}>
              <th scope="row">{ref(r.work_order_id)}</th>
              <td>{r.state}</td>
              <td>{when(r.state_changed_at)}</td>
              <td>{r.assignment_ended_at === null ? 'Not known' : when(r.assignment_ended_at)}</td>
              <td>{orNone(r.assignment_end_reason, 'Not recorded')}</td>
              <td>{r.recorded_path === null ? 'None' : label(PATH_CHOICE, r.recorded_path)}</td>
              <td>{label(CLOSE_STATUS, r.status)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function JobFailureTable({
  data,
  casesLinked,
}: {
  readonly data: JobFailureListResponse;
  readonly casesLinked: boolean;
}) {
  return (
    <table>
      <caption>Open failures, newest last failure first</caption>
      <thead>
        <tr>
          <th scope="col">Job type</th>
          <th scope="col">Record</th>
          <th scope="col">Last error code</th>
          <th scope="col">Attempts</th>
          <th scope="col">First failed</th>
          <th scope="col">Last failed</th>
          <th scope="col">Case</th>
          <th scope="col">Withheld by the server</th>
        </tr>
      </thead>
      <tbody>
        {data.job_failures.map((r) => (
          <tr key={r.job_failure_id} data-record={r.job_failure_id}>
            <th scope="row">{orNone(r.job_type, 'Withheld')}</th>
            <td>
              {r.entity_type === null ? 'None' : <code>{r.entity_type}</code>} {ref(r.entity_id)}
            </td>
            <td>{orNone(r.last_error_code, 'Withheld')}</td>
            <td>{r.attempt_count}</td>
            <td>{when(r.first_failed_at)}</td>
            <td>{when(r.last_failed_at)}</td>
            <td>
              {r.ops_case_id === null ? (
                'None'
              ) : casesLinked ? (
                <Link
                  href={`/ops/cases/${r.ops_case_id}`}
                  aria-label={`Open case ${shortRef(r.ops_case_id)}`}
                >
                  {shortRef(r.ops_case_id)}
                </Link>
              ) : (
                <code>{shortRef(r.ops_case_id)}</code>
              )}
            </td>
            <td>{r.withheld.length === 0 ? 'Nothing' : r.withheld.join(', ')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Each list reads itself again when back online; the page only needs to know that it is offline. */
const noRead = (): void => undefined;

export function ExceptionLists() {
  const shell = useShell();
  const { permissions = [] } = shell;
  const { reporter } = useServices();
  const offline = useRefreshTriggers(noRead);
  const [tick, setTick] = useState(0);
  const [statuses, setStatuses] = useState<Readonly<Record<string, ListStatus>>>({});
  const onStatus = useCallback((id: string, status: ListStatus) => {
    setStatuses((previous) => ({ ...previous, [id]: status }));
  }, []);
  const anyBusy = Object.values(statuses).some((s) => s.busy);
  const secondFactor = Object.values(statuses).find(
    (s) => s.secondFactor !== undefined,
  )?.secondFactor;
  const serviceLists = holdsAny(permissions, WORK_ORDER_STAFF_READ_PERMISSION);
  const jobLists = holdsAny(permissions, JOB_FAILURE_READ_PERMISSION);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: EXCEPTIONS_ROUTE });
  }, [reporter]);

  return (
    <>
      <h1>Service exceptions</h1>
      <NotForRealData />
      <p>
        Records the server says a person must look at. This page only reads: each record is resolved
        through its owning command, from its case where a manual action exists, or through the staff
        script.
      </p>
      {secondFactor === undefined ? null : (
        <>
          <StateView state="second_factor_required" reference={secondFactor.reference} />
          {shell.retryAccess === undefined ? null : (
            <button type="button" onClick={shell.retryAccess}>
              Enter the code
            </button>
          )}
        </>
      )}
      <p>
        <button
          type="button"
          disabled={anyBusy}
          onClick={() => {
            setTick((value) => value + 1);
          }}
        >
          Refresh
        </button>
      </p>
      {offline ? (
        <OfflineNotice>The lists are read again when you are back online.</OfflineNotice>
      ) : null}
      {serviceLists ? (
        <>
          <ListSection
            id="needs-person"
            title="Records a person must resolve"
            about="Work orders that could not be created and arrivals the live appointment no longer shows."
            reader={readNeedsPerson}
            reportName="needs_person_load_failed"
            refreshTick={tick}
            onStatus={onStatus}
            count={(d) => d.records.length}
          >
            {(d) => <NeedsPersonTable data={d} />}
          </ListSection>
          <ListSection
            id="refused-completions"
            title="Refused completions"
            about="Completions refused because no completion condition is configured."
            reader={readRefusedCompletions}
            reportName="refused_completions_load_failed"
            refreshTick={tick}
            onStatus={onStatus}
            count={(d) => d.refused_completions.length}
          >
            {(d) => <RefusedCompletionTable data={d} />}
          </ListSection>
          <ListSection
            id="rejection-paths"
            title="Rejection paths awaiting confirmation"
            about="After the customer rejected a change, the technician recorded what happens next; a person confirms it."
            reader={readUnconfirmedPaths}
            reportName="rejection_paths_load_failed"
            refreshTick={tick}
            onStatus={onStatus}
            count={(d) => d.rejection_paths.length}
          >
            {(d) => <RejectionPathTable data={d} />}
          </ListSection>
          <ListSection
            id="ended-assignments"
            title="Work orders whose assignment ended"
            about="Work orders that no other command can move. A staff member independent of the job closes each one, from its case’s manual actions."
            reader={readEndedAssignments}
            reportName="ended_assignments_load_failed"
            refreshTick={tick}
            onStatus={onStatus}
            count={(d) => d.work_orders.length}
          >
            {(d) => <EndedAssignmentTable data={d} />}
          </ListSection>
        </>
      ) : null}
      {jobLists ? (
        <ListSection
          id="job-failures"
          title="Job failures"
          about="Jobs and deliveries that used up their attempts. Nothing here retries or resolves them."
          reader={readJobFailures}
          reportName="job_failures_load_failed"
          refreshTick={tick}
          onStatus={onStatus}
          count={(d) => d.job_failures.length}
        >
          {(d) => (
            <JobFailureTable
              data={d}
              casesLinked={holdsAny(permissions, OPS_CASE_READ_PERMISSION)}
            />
          )}
        </ListSection>
      ) : null}
    </>
  );
}
