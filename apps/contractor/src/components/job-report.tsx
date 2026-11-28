'use client';

import { useEffect, useRef } from 'react';

import { useServices } from '../lib/app-context';
import { type CountRow, type JobReport, jobReportDisplay } from '../lib/job-report';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { useLoad } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { StateView } from './state-view';

/**
 * The company's job report (FIX-CON-009 Part 2; OD-W5-15 option A). Everything shown is the
 * server's answer to `getContractorJobReport` for the signed-in company: each count under the
 * label of its key, every key the contract lists (zero included), and the time the counts were read.
 * The screen derives no total, share, rate, comparison, ranking, period or target and names no
 * technician. Nothing is cached or stored: the counts live in component memory and a re-read
 * replaces them (loading, then the new answer or the error, never the earlier counts). The views
 * are pure (props in, markup out) so the unit tests render them directly.
 */

export const SCOPE_NOTE =
  'Counts for your company as a whole, as Fixora holds them. They are counts only.';
export const NOTHING_YET =
  'Your company has no assignments or work orders yet, so every count is zero.';

function CountTable({
  caption,
  rows,
  testId,
}: {
  readonly caption: string;
  readonly rows: readonly CountRow[];
  readonly testId: string;
}) {
  return (
    <table className="counts" data-testid={testId}>
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Status</th>
          <th scope="col">Count</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          // the label is not unique for unknown rows, so the position keys the row
          <tr key={`${String(index)}:${row.label}`} data-testid="count-row" data-known={row.known}>
            <th scope="row">{row.label}</th>
            <td data-testid="count">{row.count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function JobReportView({ report }: { readonly report: JobReport }) {
  const assignments: readonly CountRow[] = [
    { label: 'Live now', count: report.live, known: true },
    ...report.ended.map((row) => ({ ...row, label: `Ended: ${row.label}` })),
  ];
  return (
    <>
      <p className="notice">{SCOPE_NOTE}</p>
      <p data-testid="report-read-at">Counted at {report.readAt}.</p>
      {report.nothingYet ? (
        <p role="status" data-state="empty" data-testid="nothing-yet">
          {NOTHING_YET}
        </p>
      ) : null}
      <CountTable caption="Assignments" rows={assignments} testId="assignment-counts" />
      <CountTable caption="Work orders by state" rows={report.byState} testId="work-order-counts" />
    </>
  );
}

/** A server refusal: the report is not available to this account; nothing about any other company. */
export function JobReportRefused() {
  return (
    <section className="state" data-state="forbidden" role="alert" aria-live="polite">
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
      reporter.report({ kind: 'funnel', name: 'job_report_viewed', route: ROUTES.jobs });
    }
    if (shown === 'unreadable') {
      reporter.report({ kind: 'error', name: 'job_report_unreadable', route: ROUTES.jobs });
    }
  }, [shown, reporter]);
  switch (display.kind) {
    case 'loading':
      return <StateView state="loading" />;
    case 'refused':
      return <JobReportRefused />;
    case 'failed':
      return display.reference === undefined ? (
        <StateView state={display.state} onRetry={retry} />
      ) : (
        <StateView state={display.state} reference={display.reference} onRetry={retry} />
      );
    case 'unreadable':
      return <StateView state="unexpected" onRetry={retry} alwaysRetry />;
    case 'report':
      return (
        <>
          <JobReportView report={display.report} />
          <p>
            <button type="button" onClick={retry}>
              Count again
            </button>
          </p>
        </>
      );
  }
}

export function JobReportScreen() {
  const { view, retry } = useOrganization();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.jobs);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <JobReportRefused />;
  return (
    <>
      <h1>Jobs</h1>
      <JobReportBody contractorId={view.organizationId} />
    </>
  );
}
