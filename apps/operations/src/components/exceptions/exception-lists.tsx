'use client';

import type {
  EndedAssignmentWorkOrderListResponse,
  JobFailureListResponse,
  NeedsPersonRecordListResponse,
  RefusedCompletionListResponse,
  UnconfirmedRejectionPathListResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import {
  DISPATCH_EXCEPTION_PERMISSION,
  JOB_FAILURE_READ_PERMISSION,
  OPS_CASE_READ_PERMISSION,
  WORK_ORDER_STAFF_READ_PERMISSION,
  holdsAny,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import {
  readEndedAssignments,
  readJobFailures,
  readNeedsPerson,
  readRefusedCompletions,
  readUnconfirmedPaths,
} from '../../lib/exceptions/exceptions-api';
import { EXCEPTIONS_ROUTE } from '../../lib/exceptions/use-exception-data';
import { useShell } from '../../lib/shell-context';
import { useRefreshTriggers } from '../../lib/use-read';
import { OfflineNotice } from '../offline-notice';
import { readableCode } from '../../lib/words';
import { Cell, Coded, Fact, Records, RowHead, SecondFactorNeeded, When } from '../blocks';
import { PageHead, RefreshButton } from '../page-head';
import { shortRef } from '../review/labels';
import { ListSection, type ListStatus } from './list-section';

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
  VISIT_NOT_REACHED: 'The technician arrived for a visit that is no longer the planned one',
});

/** Why a record needs a person: the codes the contract names; any later one is read word by word. */
export const NEEDS_PERSON_WHY: Readonly<Record<string, string>> = Object.freeze({
  VISIT_NOT_REACHED: 'The visit was changed or replaced',
  SERVICE_OPEN_WORK_ORDER_EXISTS: 'Another work order of this request is still open',
  SERVICE_ASSIGNMENT_NOT_FOUND: 'The assignment could not be found',
});

export const COMPLETION_BASIS: Readonly<Record<string, string>> = Object.freeze({
  POLICY_NOT_COMPOSED: 'The rule for finishing a job is not connected',
  NO_ACTIVE_VERSION: 'No rule for finishing a job is in force',
  POLICY_OUTCOME_NOT_DECIDED: 'The rule gave no answer',
  DENY_WITHOUT_SHORTFALL: 'The rule refused and did not say what is missing',
  CONDITIONS_INVALID: 'The rule for finishing a job has a mistake in it',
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

const stateOf = (state: string | null): ReactNode =>
  state === null ? 'None' : <span className="chip">{readableCode(state)}</span>;
const ref = (id: string | null): ReactNode => (id === null ? 'None' : <code>{shortRef(id)}</code>);

/** The request a record belongs to: its page is where a dispatcher goes on. */
function RequestRef({ id }: { readonly id: string }) {
  const { permissions = [] } = useShell();
  if (!holdsAny(permissions, DISPATCH_EXCEPTION_PERMISSION)) return ref(id);
  return (
    <Link href={`/ops/dispatch/${id}`} aria-label={`Open request ${shortRef(id)}`}>
      {shortRef(id)}
    </Link>
  );
}

/** Marks a value the server held back: no text a server sends can be mistaken for it. */
const WITHHELD = Symbol('withheld');

/** The codes, versions and full references of a list, for whoever reports a row to an engineer. */
function RowSupport({
  rows,
}: {
  readonly rows: readonly {
    readonly key: string;
    readonly facts: Readonly<Record<string, string | null | typeof WITHHELD>>;
  }[];
}) {
  return (
    <details className="support" data-testid="row-support">
      <summary>Details for support</summary>
      {rows.map((row) => (
        <dl className="facts" key={row.key}>
          {Object.entries(row.facts).map(([name, value]) => (
            <Fact key={name} label={name}>
              {value === null ? 'None' : value === WITHHELD ? 'Withheld' : <code>{value}</code>}
            </Fact>
          ))}
        </dl>
      ))}
    </details>
  );
}

export function NeedsPersonTable({ data }: { readonly data: NeedsPersonRecordListResponse }) {
  return (
    <>
      <Records
        label="List: Records a person must resolve"
        caption="Oldest first"
        columns={[
          'Record',
          'What happened',
          'Why',
          'Request',
          'Work order',
          'Work order state',
          'Recorded',
        ]}
      >
        {data.records.map((r) => (
          <tr role="row" key={r.record_id} data-record={r.record_id}>
            <RowHead>{ref(r.record_id)}</RowHead>
            <Cell label="What happened">{label(NEEDS_PERSON_KIND, r.kind)}</Cell>
            <Cell label="Why">
              {Object.hasOwn(NEEDS_PERSON_WHY, r.error_code)
                ? NEEDS_PERSON_WHY[r.error_code]
                : readableCode(r.error_code)}
            </Cell>
            <Cell label="Request">
              <RequestRef id={r.service_request_id} />
            </Cell>
            <Cell label="Work order">{ref(r.work_order_id)}</Cell>
            <Cell label="Work order state">{stateOf(r.work_order_state)}</Cell>
            <Cell label="Recorded">
              <When iso={r.recorded_at} />
            </Cell>
          </tr>
        ))}
      </Records>
      <RowSupport
        rows={data.records.map((r) => ({
          key: r.record_id,
          facts: {
            Record: r.record_id,
            Code: r.error_code,
            Request: r.service_request_id,
            'Work order': r.work_order_id,
          },
        }))}
      />
    </>
  );
}

export function RefusedCompletionTable({ data }: { readonly data: RefusedCompletionListResponse }) {
  return (
    <>
      <Records
        label="List: Refused completions"
        caption="Oldest first; each row is one refused attempt and the refusal still stands"
        columns={['Work order', 'Why', 'Request', 'State now', 'Attempted']}
      >
        {data.refused_completions.map((r) => (
          <tr role="row" key={r.record_id} data-record={r.record_id}>
            <RowHead>{ref(r.work_order_id)}</RowHead>
            <Cell label="Why">{label(COMPLETION_BASIS, r.basis)}</Cell>
            <Cell label="Request">
              <RequestRef id={r.service_request_id} />
            </Cell>
            <Cell label="State now">{stateOf(r.work_order_state)}</Cell>
            <Cell label="Attempted">
              <When iso={r.attempted_at} />
            </Cell>
          </tr>
        ))}
      </Records>
      <RowSupport
        rows={data.refused_completions.map((r) => ({
          key: r.record_id,
          facts: {
            'Work order': r.work_order_id,
            Code: r.refusal_code,
            'Version read': String(r.work_order_version),
            Request: r.service_request_id,
          },
        }))}
      />
    </>
  );
}

export function RejectionPathTable({
  data,
}: {
  readonly data: UnconfirmedRejectionPathListResponse;
}) {
  return (
    <>
      <Records
        label="List: Rejected changes to confirm"
        caption="Oldest choice first"
        columns={['Work order', 'Technician’s choice', 'Chosen', 'Request', 'Can it be confirmed']}
      >
        {data.rejection_paths.map((r) => (
          <tr role="row" key={r.work_order_id} data-record={r.work_order_id}>
            <RowHead>{ref(r.work_order_id)}</RowHead>
            <Cell label="Technician’s choice">{label(PATH_CHOICE, r.choice)}</Cell>
            <Cell label="Chosen">
              <When iso={r.chosen_at} />
            </Cell>
            <Cell label="Request">
              <RequestRef id={r.service_request_id} />
            </Cell>
            <Cell label="Can it be confirmed">{label(PATH_LIVENESS, r.liveness)}</Cell>
          </tr>
        ))}
      </Records>
      <RowSupport
        rows={data.rejection_paths.map((r) => ({
          key: r.work_order_id,
          facts: {
            'Work order': r.work_order_id,
            Version: String(r.work_order_version),
            Request: r.service_request_id,
          },
        }))}
      />
    </>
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
          No close reason is set up, so none of these can be closed yet.
        </p>
      ) : (
        <p className="help">
          The close accepts these reasons now:{' '}
          <span data-testid="close-reasons">
            {data.reason_codes.map((code, index) => (
              <span key={code}>
                {index === 0 ? null : ', '}
                <Coded code={code} />
              </span>
            ))}
          </span>
          .
        </p>
      )}
      <Records
        label="List: Work orders whose assignment ended"
        caption="Oldest entry into its current state first"
        columns={[
          'Work order',
          'State',
          'In this state since',
          'Assignment ended',
          'Why it ended',
          'Technician’s choice',
          'Can it be closed',
        ]}
      >
        {data.work_orders.map((r) => (
          <tr role="row" key={r.work_order_id} data-record={r.work_order_id}>
            <RowHead>{ref(r.work_order_id)}</RowHead>
            <Cell label="State">{stateOf(r.state)}</Cell>
            <Cell label="In this state since">
              <When iso={r.state_changed_at} />
            </Cell>
            <Cell label="Assignment ended">
              {r.assignment_ended_at === null ? 'Not known' : <When iso={r.assignment_ended_at} />}
            </Cell>
            <Cell label="Why it ended">
              {r.assignment_end_reason === null
                ? 'Not known'
                : readableCode(r.assignment_end_reason)}
            </Cell>
            <Cell label="Technician’s choice">
              {r.recorded_path === null ? 'None' : label(PATH_CHOICE, r.recorded_path)}
            </Cell>
            <Cell label="Can it be closed">
              {r.status === 'CLOSABLE' && data.reason_codes === null
                ? 'Not yet: no close reason is set up'
                : label(CLOSE_STATUS, r.status)}
            </Cell>
          </tr>
        ))}
      </Records>
      {data.work_orders.every((r) => r.assignment_end_reason === null) ? null : (
        <details className="support" data-testid="ended-support">
          <summary>Details for support</summary>
          <dl className="facts">
            {data.work_orders.map((r) =>
              r.assignment_end_reason === null ? null : (
                <Fact key={r.work_order_id} label={`End code, ${shortRef(r.work_order_id)}`}>
                  <code>{r.assignment_end_reason}</code>
                </Fact>
              ),
            )}
          </dl>
        </details>
      )}
    </>
  );
}

type JobFailure = JobFailureListResponse['job_failures'][number];

/** A field's value; one the server held back is marked, so that it is never read as "None". */
const factOf = (
  row: JobFailure,
  field: JobFailure['withheld'][number],
): string | null | typeof WITHHELD => (row.withheld.includes(field) ? WITHHELD : row[field]);
const jobValue = (
  row: JobFailure,
  field: JobFailure['withheld'][number],
  shown: (value: string) => ReactNode,
): ReactNode => {
  const value = factOf(row, field);
  if (value === WITHHELD) return 'Withheld';
  return value === null ? 'None' : shown(value);
};

/** The record a job was about: its kind and its short reference. */
function JobRecord({ row }: { readonly row: JobFailure }) {
  const kind = factOf(row, 'entity_type');
  const id = factOf(row, 'entity_id');
  if (kind === id && typeof kind !== 'string') return kind === WITHHELD ? 'Withheld' : 'None';
  return (
    <>
      {kind === null ? null : jobValue(row, 'entity_type', (value) => <code>{value}</code>)}{' '}
      {id === null ? null : jobValue(row, 'entity_id', (value) => <code>{shortRef(value)}</code>)}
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
    <>
      <Records
        label="List: Job failures"
        caption="Open failures, newest last failure first"
        columns={[
          'Job type',
          'Record',
          'Last error',
          'Attempts',
          'First failed',
          'Last failed',
          'Case',
        ]}
      >
        {data.job_failures.map((r) => (
          <tr role="row" key={r.job_failure_id} data-record={r.job_failure_id}>
            <RowHead>
              {jobValue(r, 'job_type', (value) => (
                <Coded code={value} />
              ))}
            </RowHead>
            <Cell label="Record">
              <JobRecord row={r} />
            </Cell>
            <Cell label="Last error">{jobValue(r, 'last_error_code', readableCode)}</Cell>
            <Cell label="Attempts">{r.attempt_count}</Cell>
            <Cell label="First failed">
              <When iso={r.first_failed_at} />
            </Cell>
            <Cell label="Last failed">
              <When iso={r.last_failed_at} />
            </Cell>
            <Cell label="Case">
              {jobValue(r, 'ops_case_id', (id) =>
                casesLinked ? (
                  <Link href={`/ops/cases/${id}`} aria-label={`Open case ${shortRef(id)}`}>
                    {shortRef(id)}
                  </Link>
                ) : (
                  <code>{shortRef(id)}</code>
                ),
              )}
            </Cell>
          </tr>
        ))}
      </Records>
      <RowSupport
        rows={data.job_failures.map((r) => ({
          key: r.job_failure_id,
          facts: {
            Failure: r.job_failure_id,
            'Job type': factOf(r, 'job_type'),
            Job: factOf(r, 'job_id'),
            'Record kind': factOf(r, 'entity_type'),
            Record: factOf(r, 'entity_id'),
            'Last error code': factOf(r, 'last_error_code'),
            Correlation: factOf(r, 'correlation_id'),
            Case: factOf(r, 'ops_case_id'),
            'Fields held back': r.withheld.length === 0 ? null : r.withheld.join(', '),
          },
        }))}
      />
    </>
  );
}

/** Each list reads itself again when back online; the page only needs to know that it is offline. */
const noRead = (): void => undefined;

export function ExceptionLists() {
  const { permissions = [] } = useShell();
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

  const readAgain = (): void => {
    setTick((value) => value + 1);
  };

  return (
    <>
      <PageHead
        title="Service exceptions"
        lead="Records a person must look at. Nothing can be changed on this page."
      >
        <RefreshButton busy={anyBusy} onRefresh={readAgain} />
      </PageHead>
      <details className="more">
        <summary>How a record is resolved</summary>
        <p>
          {holdsAny(permissions, DISPATCH_EXCEPTION_PERMISSION)
            ? 'Open its request: the case can be opened or found there. Then use the manual actions of the case. '
            : 'Find the case about the record in its queue on the Operations home, open it, and use its manual actions. '}
          Where there is no manual action for it, ask your lead: an engineer resolves it.
        </p>
      </details>
      {secondFactor === undefined ? null : (
        <SecondFactorNeeded reference={secondFactor.reference} onRetry={readAgain} />
      )}
      {offline ? (
        <OfflineNotice>The lists are read again when you are back online.</OfflineNotice>
      ) : null}
      {serviceLists ? (
        <>
          <ListSection
            id="needs-person"
            title="Records a person must resolve"
            about="A work order could not be created, or the technician arrived for a visit that has changed since."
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
            about="A technician tried to finish a job and Fixora refused, because the rule for finishing is missing or gave no clear answer."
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
            title="Rejected changes to confirm"
            about="The customer rejected a change to the work. The technician chose what happens next, and a person confirms it."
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
            about="The technician is no longer on the job, so the work order cannot go on. A staff member with no part in the job closes it, from the manual actions of its case."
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
          about="Background tasks, such as sending a message, that failed every time they were tried. Nothing here tries them again. A row that starts with “browser-sign-in” is different: it is what the app told us from people’s own browsers, and nobody has confirmed it. Try to sign in to that app yourself."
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
