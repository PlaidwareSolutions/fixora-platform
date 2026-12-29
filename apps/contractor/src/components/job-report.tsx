'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import type { ClientState } from '@fixora/api-client';

import {
  JOB_REPORT_VIEWED,
  type CountRow,
  type JobReport,
  jobReportDisplay,
  workFirst,
} from '../lib/job-report';
import { type OrgView, offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { useLoad } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { PageHead, WithWayBack } from './page';
import { StateView } from './state-view';

/**
 * The company's job report (FIX-CON-009 Part 2; OD-W5-15 option A). Everything shown is the
 * server's answer to `getContractorJobReport` for the signed-in company: each count under the
 * label of its key and the time the counts were read. Every key the contract lists is on the page; those
 * at zero come after those with work and are shown on request.
 * The screen derives no total, share, rate, comparison, ranking, period or target and names no
 * technician. Nothing is cached or stored: the counts live in component memory and a re-read
 * replaces them (loading, then the new answer or the error, never the earlier counts). The views
 * are pure (props in, markup out) so the unit tests render them directly.
 */

export const SCOPE_NOTE =
  'How many jobs your company has, and how far along they are. Each technician sees the details of their own jobs in the Fixora technician app.';
export const NOTHING_YET = 'Your company has no jobs yet, so every count is zero.';

function CountTable({
  caption,
  rows,
  testId,
  all,
  keep = 0,
}: {
  readonly caption: string;
  readonly rows: readonly CountRow[];
  readonly testId: string;
  /** Whether the rows at zero are shown too. */
  readonly all: boolean;
  /** The first rows, shown at zero as well (the live count). */
  readonly keep?: number;
}) {
  const shown = (row: CountRow, index: number): boolean => all || row.count > 0 || index < keep;
  return (
    <div className="count-card" hidden={!rows.some(shown)}>
      <table className="counts" data-testid={testId}>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Status</th>
            <th scope="col">Jobs</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            // the label is not unique for unknown rows, so the position keys the row
            <tr
              key={`${String(index)}:${row.label}`}
              data-testid="count-row"
              data-known={row.known}
              data-zero={row.count === 0 ? true : undefined}
              hidden={!shown(row, index)}
            >
              <th scope="row">{row.label}</th>
              <td data-testid="count">{row.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function JobReportView({ report }: { readonly report: JobReport }) {
  const id = useId();
  const [all, setAll] = useState(false);
  const assignments: readonly CountRow[] = [
    { label: 'Open now', count: report.live, known: true },
    ...workFirst(report.ended).map((row) => ({ ...row, label: `Ended: ${row.label}` })),
  ];
  return (
    <>
      {report.nothingYet ? (
        <div className="empty">
          <span className="icon-chip" data-icon="briefcase" aria-hidden="true" />
          <p role="status" data-state="empty" data-testid="nothing-yet">
            {NOTHING_YET}
          </p>
        </div>
      ) : null}
      <div className="pair counts-pair" id={id}>
        <CountTable
          caption="Jobs given to your company"
          rows={assignments}
          testId="assignment-counts"
          all={all}
          keep={1}
        />
        <CountTable
          caption="Where the work stands"
          rows={workFirst(report.byState)}
          testId="work-order-counts"
          all={all}
        />
      </div>
      {[...assignments.slice(1), ...report.byState].some((row) => row.count === 0) ? (
        <button
          type="button"
          className="secondary show-all"
          aria-expanded={all}
          aria-controls={id}
          onClick={() => {
            setAll(!all);
          }}
        >
          Show every status
        </button>
      ) : null}
    </>
  );
}

/**
 * The read time, in a live region that stays mounted across loads (review fix round MINOR-3): empty
 * while counting or after a failure, filled when an answer arrives, so "Refresh" is announced.
 */
export function ReadAt({ report }: { readonly report: JobReport | undefined }) {
  return (
    <p role="status" aria-live="polite" data-testid="report-read-at">
      {report === undefined ? null : (
        <>
          Updated <time dateTime={report.asOf}>{report.readAt}</time>.
        </>
      )}
    </p>
  );
}

/** Any failure but a refusal: always a retry (a 400 or 404 included), with the support reference. */
export function JobReportFailed({
  state,
  reference,
  onRetry,
}: {
  readonly state: ClientState;
  readonly reference?: string | undefined;
  readonly onRetry: () => void;
}) {
  return reference === undefined ? (
    <StateView state={state} onRetry={onRetry} alwaysRetry />
  ) : (
    <StateView state={state} reference={reference} onRetry={onRetry} alwaysRetry />
  );
}

/** A server refusal: the report is not available to this account; nothing about any other company. */
export function JobReportRefused() {
  return (
    <section className="state" data-state="forbidden" role="alert" aria-live="polite">
      <span className="icon-chip" data-icon="lock" aria-hidden="true" />
      <h2>The job report is not available</h2>
      <p>Your account cannot open the job report.</p>
    </section>
  );
}

function JobReportBody({ contractorId }: { readonly contractorId: string }) {
  const { api, reporter } = useServices();
  const { result, retry } = useLoad<unknown>(
    (correlationId) =>
      api.call('getContractorJobReport', { params: { contractorId }, correlationId }),
    `job-report:${contractorId}`,
  );
  const display = jobReportDisplay(result, contractorId);
  const viewed = useRef(false);
  const shown = display.kind;
  useEffect(() => {
    if (shown === 'report' && !viewed.current) {
      viewed.current = true;
      reporter.report(JOB_REPORT_VIEWED);
    }
    if (shown === 'unreadable') {
      reporter.report({ kind: 'error', name: 'job_report_unreadable', route: ROUTES.jobs });
    }
  }, [shown, reporter]);
  let content: ReactNode;
  switch (display.kind) {
    case 'loading':
      content = <StateView state="loading" />;
      break;
    case 'refused':
      content = <JobReportRefused />;
      break;
    case 'failed':
      content = (
        <JobReportFailed state={display.state} reference={display.reference} onRetry={retry} />
      );
      break;
    case 'unreadable':
      content = <JobReportFailed state="unexpected" onRetry={retry} />;
      break;
    case 'report':
      content = <JobReportView report={display.report} />;
      break;
  }
  return (
    <>
      <div className="toolbar">
        <ReadAt report={display.kind === 'report' ? display.report : undefined} />
        {display.kind === 'report' ? (
          <button type="button" className="secondary" onClick={retry}>
            Refresh
          </button>
        ) : null}
      </div>
      {content}
    </>
  );
}

/**
 * The screen for an organization view (review fix round MINOR-1): a role the menu table does not
 * offer the section gets the refusal and the body that reads the server is never mounted.
 */
export function JobReportFrame({
  view,
  retry,
}: {
  readonly view: OrgView;
  readonly retry: () => void;
}) {
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!offersSection(view.role, ROUTES.jobs))
    return (
      <WithWayBack>
        <JobReportRefused />
      </WithWayBack>
    );
  return (
    <>
      <PageHead title="Jobs" lead={SCOPE_NOTE} />
      <JobReportBody contractorId={view.organizationId} />
    </>
  );
}

export function JobReportScreen() {
  const { view, retry } = useOrganization();
  return <JobReportFrame view={view} retry={retry} />;
}
