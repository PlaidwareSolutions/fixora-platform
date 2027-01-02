'use client';

import { classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type OrgView, offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import {
  PAYOUT_REPORT_EXPORTED,
  PAYOUT_REPORT_VIEWED,
  PAY_WAITING_WORDS,
  type PayoutReport,
  type PayoutsDisplay,
  type PayoutsRead,
  type StaleReason,
  UNFINISHED_JOB_WORDS,
  UNKNOWN_STATUS_WORDS,
  moneyInWords,
  payoutsCsv,
  payoutsDisplay,
  payoutsFileName,
  nextLastGood,
  watchConnectivity,
} from '../lib/payouts';
import { ROUTES } from '../lib/routes';
import { type Tone, shortId } from '../lib/technician-status';
import { codeWords } from '../lib/words';
import { OrganizationView } from './organization-view';
import { PageHead, WithWayBack } from './page';
import { PaymentSetupPanel } from './payment-setup';
import { StateView } from './state-view';

/**
 * `/payouts` (FIX-CON-010 plan D-7 to D-13; OD-W6-20 option A): the payouts Fixora records paid to
 * the company, each with its status in words and the amount paid out, from one server read, and a
 * CSV export of exactly those rows. **No payout action of any kind**: the only controls are "Export
 * CSV" (a file made in the browser from the answer on screen, offered only while it is current) and
 * "Refresh" (a read). The report is read on open, on reconnect and by hand; a report
 * that is not current stays on screen marked "Not current" with the time Fixora answered, and its
 * export is withdrawn. Nothing is written to the device. The views are pure so the unit tests render
 * them directly.
 */

export const SCOPE_NOTE = 'Payouts to your company, newest first, with the amount paid out.';
export const NONE_YET = 'No payout recorded yet.';
export const MORE_NOTE =
  'Showing the newest 100 payouts. Older payouts are not listed here or in the export.';

/** Beside the export when the page has other lists too: they are in the file, and have no amount. */
export const EXPORT_NOTE = 'The export holds every row on this page. Only payouts have an amount.';

const STALE_WORDS: Readonly<Record<StaleReason, string>> = Object.freeze({
  offline: 'You are offline, so this report may be out of date.',
  read_failed: 'We could not check with Fixora just now, so this report may be out of date.',
  checking: 'Checking with Fixora now.',
});

/** The tint beside the words of a settled payout; every other state is plain. */
const PAYOUT_TONE: Readonly<Record<string, Tone>> = Object.freeze({
  RELEASED: 'good',
  PAID: 'good',
  FAILED: 'stop',
});
const toneOfPayout = (status: string): Tone | undefined =>
  Object.hasOwn(PAYOUT_TONE, status) ? PAYOUT_TONE[status] : undefined;

/** The rows of one report, exactly as the server answered them. */
export function PayoutTable({ report }: { readonly report: PayoutReport }) {
  if (report.rows.length === 0) {
    return (
      <div className="empty">
        <span className="icon-chip" data-icon="wallet" aria-hidden="true" />
        <p role="status" data-state="empty" data-testid="payouts-empty">
          {NONE_YET}
        </p>
      </div>
    );
  }
  return (
    // where the columns do not fit, each payout is laid out as a row of a list, its values under one
    // another: nothing scrolls sideways. The roles keep it a table for assistive technology then too
    <div className="table-wrap payouts-wrap">
      <table className="payouts" role="table" data-testid="payouts-table">
        <caption>Payouts to your company</caption>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">
              Status
            </th>
            <th role="columnheader" scope="col">
              Amount
            </th>
            <th role="columnheader" scope="col">
              Recorded
            </th>
            <th role="columnheader" scope="col">
              Status changed
            </th>
            <th role="columnheader" scope="col">
              Work order
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {report.rows.map((row) => (
            <tr key={row.payoutId} role="row" data-testid="payout-row" data-status={row.status}>
              <td role="cell" data-testid="payout-words">
                <span className="mark" data-tone={toneOfPayout(row.status)}>
                  {row.words}
                  {row.words === UNKNOWN_STATUS_WORDS ? `: ${codeWords(row.status)}` : null}
                </span>
              </td>
              <td role="cell" className="amount" data-testid="payout-amount">
                {moneyInWords(row.amount, row.currency)}
              </td>
              <td role="cell" data-label="Recorded">
                <time dateTime={row.recordedAt}>{row.recordedText}</time>
              </td>
              <td role="cell" data-label="Status changed">
                <time dateTime={row.statusChangedAt}>{row.statusChangedText}</time>
              </td>
              <td role="cell" data-label="Work order">
                <details className="more reference" data-testid="work-order-reference">
                  <summary>
                    <code>{shortId(row.workOrderId)}</code>
                  </summary>
                  <code>{row.workOrderId}</code>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const UNFINISHED_NOTE =
  'Jobs that ended after the work was started and before it was completed, and what was decided about the payment. This list is not a payout and shows no amounts. If your company is paid for one of these jobs, the payout is listed above with its amount.';

export const PAY_WAITING_NOTE =
  'The card payment for these jobs was not as usual, and a person at Fixora is handling it. Your company’s pay for them waits until that is settled. No date is set.';

/** G-COM-005-16: jobs whose pay waits for a person at Fixora. Nothing without one. */
export function PayWaiting({ report }: { readonly report: PayoutReport }) {
  if (report.payWaiting.length === 0) return null;
  return (
    <section aria-labelledby="pay-waiting-heading" data-testid="pay-waiting">
      <h2 id="pay-waiting-heading">Pay on hold</h2>
      <p>{PAY_WAITING_NOTE}</p>
      <ul className="rows">
        {report.payWaiting.map((job) => (
          <li key={job.workOrderId} data-testid="pay-waiting-job">
            <span className="row-text">
              <span className="row-title">{PAY_WAITING_WORDS}</span>
              <span>
                Since <time dateTime={job.since}>{job.sinceText}</time>
              </span>
              <details className="more reference">
                <summary>
                  Work order <code>{shortId(job.workOrderId)}</code>
                </summary>
                <code>{job.workOrderId}</code>
              </details>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** FIX-COM-005 box 4: the company sees each decision about its unfinished jobs. Nothing without one. */
export function UnfinishedJobs({ report }: { readonly report: PayoutReport }) {
  if (report.unfinishedJobs.length === 0) return null;
  return (
    <section aria-labelledby="unfinished-jobs-heading" data-testid="unfinished-jobs">
      <h2 id="unfinished-jobs-heading">Jobs that ended unfinished</h2>
      <p>{UNFINISHED_NOTE}</p>
      <p className="help">
        If you expected pay for one of these jobs,{' '}
        <Link className="in-text" href={ROUTES.support}>
          contact Fixora support
        </Link>{' '}
        and give the work order.
      </p>
      <ul className="rows">
        {report.unfinishedJobs.map((job) => (
          <li
            key={`${job.workOrderId}-${job.decidedAt}`}
            data-testid="unfinished-job"
            data-outcome={job.outcome}
          >
            <span className="row-text">
              <span className="row-title">{UNFINISHED_JOB_WORDS[job.outcome]}</span>
              <span>
                Decided <time dateTime={job.decidedAt}>{job.decidedText}</time>
              </span>
              <details className="more reference">
                <summary>
                  Work order <code>{shortId(job.workOrderId)}</code>
                </summary>
                <code>{job.workOrderId}</code>
              </details>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The "Not current" notice: text, never colour alone, with the time Fixora last answered. */
export function StaleNotice({
  report,
  reason,
}: {
  readonly report: PayoutReport;
  readonly reason: StaleReason;
}) {
  return (
    <p className="caution" data-testid="payouts-stale" data-reason={reason}>
      <strong>Not current.</strong> {STALE_WORDS[reason]} Fixora last answered at{' '}
      <time dateTime={report.asOf}>{report.asOfText}</time>. Export is available again once the
      report is current.
    </p>
  );
}

/** A server refusal: the report is not available to this account; nothing about any other company. */
export function PayoutsRefused() {
  return (
    <section className="state" data-state="forbidden" role="alert" aria-live="polite">
      <span className="icon-chip" data-icon="lock" aria-hidden="true" />
      <h2>The payout report is not available</h2>
      <p>Your account cannot open the payout report.</p>
    </section>
  );
}

/** What the screen shows for a display (pure: props in, markup out). */
export function PayoutsBody({
  display,
  onExport,
  onRetry,
}: {
  readonly display: PayoutsDisplay;
  readonly onExport: (report: PayoutReport) => void;
  readonly onRetry: () => void;
}) {
  switch (display.kind) {
    case 'loading':
      return <StateView state="loading" />;
    case 'refused':
      return <PayoutsRefused />;
    case 'failed':
      return display.reference === undefined ? (
        <StateView state={display.state} onRetry={onRetry} alwaysRetry />
      ) : (
        <StateView
          state={display.state}
          reference={display.reference}
          onRetry={onRetry}
          alwaysRetry
        />
      );
    case 'unreadable':
      return <StateView state="unexpected" onRetry={onRetry} alwaysRetry />;
    case 'current':
    case 'stale': {
      const { report } = display;
      const otherRows = report.payWaiting.length + report.unfinishedJobs.length;
      const offersExport = display.kind === 'current' && report.rows.length + otherRows > 0;
      return (
        <>
          {display.kind === 'stale' ? (
            <StaleNotice report={report} reason={display.reason} />
          ) : null}
          <div className="toolbar">
            {display.kind === 'stale' ? null : (
              <p data-testid="payouts-current">
                Updated <time dateTime={report.asOf}>{report.asOfText}</time>.
              </p>
            )}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                data-testid="payouts-refresh"
                disabled={display.kind === 'stale' && display.reason === 'checking'}
                onClick={onRetry}
              >
                Refresh
              </button>
              {offersExport ? (
                <button
                  type="button"
                  data-testid="payouts-export"
                  onClick={() => {
                    onExport(report);
                  }}
                >
                  Export CSV
                </button>
              ) : null}
            </div>
          </div>
          {offersExport && otherRows > 0 ? (
            <p className="help" data-testid="payouts-export-note">
              {EXPORT_NOTE}
            </p>
          ) : null}
          <PayoutTable report={report} />
          {report.hasMore ? (
            <p className="help" data-testid="payouts-more">
              {MORE_NOTE}
            </p>
          ) : null}
          <PayWaiting report={report} />
          <UnfinishedJobs report={report} />
        </>
      );
    }
  }
}

/** Hands the browser a file made from the report; nothing is stored and the URL is revoked at once. */
function download(report: PayoutReport): void {
  const blob = new Blob([payoutsCsv(report)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = payoutsFileName(report);
  link.click();
  URL.revokeObjectURL(url);
}

const isOnline = (): boolean =>
  typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean' || navigator.onLine;

function PayoutsPanel({ contractorId }: { readonly contractorId: string }) {
  const { api, session, reporter } = useServices();
  // each read is one attempt; only the answer of the latest attempt applies
  const [attempt, setAttempt] = useState(0);
  const [stored, setStored] = useState<{ readonly attempt: number; readonly read: PayoutsRead }>();
  const [lastGood, setLastGood] = useState<PayoutReport>();
  const [online, setOnline] = useState(() => isOnline());
  const [asked, setAsked] = useState(false);
  const latest: PayoutsRead = stored?.attempt === attempt ? stored.read : { phase: 'loading' };

  useEffect(() => {
    let live = true;
    const { correlationId } = createCorrelation();
    void session
      .withRenewal(
        () => api.call('listContractorPayoutsV2', { params: { contractorId }, correlationId }),
        (answer) => !answer.ok && classifyFailure(answer.failure) === 'session_expired',
      )
      .then((answer) => {
        if (!live) return;
        if (answer.ok) {
          const read: PayoutsRead = { phase: 'success', data: answer.data };
          const report = nextLastGood(undefined, read, contractorId);
          if (report === undefined) {
            reporter.report({ kind: 'error', name: 'payouts_unreadable', route: ROUTES.payouts });
          }
          // review m4: an unreadable answer clears the kept report, so it is never shown again
          setLastGood(report);
          setStored({ attempt, read });
          return;
        }
        const state = classifyFailure(answer.failure);
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: ROUTES.payouts,
          state,
          correlationId,
        });
        // a refusal ends what the person may see: no earlier report is kept after it
        setLastGood((previous) => nextLastGood(previous, { phase: 'error', state }, contractorId));
        setStored({
          attempt,
          read: { phase: 'error', state, reference: answer.failure.correlationId },
        });
      });
    return () => {
      live = false;
    };
  }, [api, session, reporter, contractorId, attempt]);

  // D-9: a reconnect re-reads (a read only); going offline marks the report on screen stale
  useEffect(
    () =>
      watchConnectivity(window, {
        onOnline: () => {
          setOnline(true);
          setAsked(true);
          setAttempt((value) => value + 1);
        },
        onOffline: () => {
          setOnline(false);
        },
      }),
    [],
  );

  const display = payoutsDisplay({ latest, lastGood, online, contractorId });
  const viewed = useRef(false);
  const shown = display.kind;
  useEffect(() => {
    if (shown === 'current' && !viewed.current) {
      viewed.current = true;
      reporter.report(PAYOUT_REPORT_VIEWED);
    }
  }, [shown, reporter]);
  const again = () => {
    setAsked(true);
    setOnline(isOnline());
    setAttempt((value) => value + 1);
  };
  return (
    <section aria-busy={latest.phase === 'loading'} data-testid="payouts" data-display={shown}>
      <p role="status" aria-live="polite" data-testid="payouts-live">
        {asked && shown === 'current' ? 'The report is current.' : ''}
        {asked && display.kind === 'stale' && display.reason !== 'checking'
          ? 'The report is not current.'
          : ''}
      </p>
      <PayoutsBody
        display={display}
        onRetry={again}
        onExport={(report) => {
          download(report);
          reporter.report(PAYOUT_REPORT_EXPORTED);
        }}
      />
    </section>
  );
}

/**
 * The screen for an organization view: a role the menu table does not offer the section gets the
 * refusal and the panel that reads the server is never mounted (the FIX-CON-009 rule).
 */
export function PayoutsFrame({
  view,
  retry,
}: {
  readonly view: OrgView;
  readonly retry: () => void;
}) {
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!offersSection(view.role, ROUTES.payouts))
    return (
      <WithWayBack>
        <PayoutsRefused />
      </WithWayBack>
    );
  return (
    <>
      <PageHead title="Payouts" lead={SCOPE_NOTE} />
      {/* FIX-CON-013: whether the company can be paid at all comes before what it was paid */}
      <PaymentSetupPanel contractorId={view.organizationId} />
      {/* review m3: a new company mounts a new panel, so nothing of another company's report is kept */}
      <PayoutsPanel key={view.organizationId} contractorId={view.organizationId} />
    </>
  );
}

export function PayoutsScreen() {
  const { view, retry } = useOrganization();
  return <PayoutsFrame view={view} retry={retry} />;
}
