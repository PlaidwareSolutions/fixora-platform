'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../lib/app-context';
import { isOnline } from '../lib/connectivity';
import { loadTechnicianContext } from '../lib/context';
import {
  type EarningsDisplay,
  type EarningsRead,
  type EarningsView,
  type StaleReason,
  earningsDisplay,
  loadEarnings,
  payoutStatusCopy,
  watchConnectivity,
  isEarningsRefusal,
} from '../lib/earnings';
import { accountRefusalOf } from '../lib/refusal';
import { ROUTES } from '../lib/routes';
import { whenHere } from '../lib/time';
import { isExpiredAnswer, useLoad } from '../lib/use-load';
import { StateView } from './state-view';

/**
 * `/earnings` (FIX-TECH-013 plan D-9 to D-13): for each company the person works for, the jobs they
 * completed there and the status of each payout, in words, from one server read. **Status only, and
 * no payout action of any kind**: the only control is "Check with Fixora again", a read. The list is
 * read on open, on reconnect and by hand; a list that is not current (the device is offline, or the
 * latest read failed) stays on screen marked "Not current" with the time Fixora answered, never as
 * current. Nothing is written to the device.
 */

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

const STALE_WORDS: Readonly<Record<StaleReason, string>> = Object.freeze({
  offline: 'You are offline, so this list may be out of date.',
  read_failed: 'We could not check with Fixora just now, so this list may be out of date.',
  checking: 'Checking with Fixora now.',
});

/** The jobs and their payout statuses, exactly as one server answer states them. */
export function EarningsList({
  view,
  headingId,
}: {
  readonly view: EarningsView;
  readonly headingId: string;
}) {
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId}>Completed jobs</h3>
      {view.jobs.length === 0 ? (
        <div className="empty">
          <span className="icon-chip" data-icon="wallet" aria-hidden="true" />
          <p data-testid="earnings-empty">Fixora holds no completed job of yours here yet.</p>
        </div>
      ) : (
        <ul className="rows" data-testid="earnings-list">
          {view.jobs.map((job) => (
            <li
              key={job.workOrderId}
              data-testid="earnings-job"
              data-work-order-id={job.workOrderId}
            >
              <span className="icon-chip" data-icon="check" aria-hidden="true" />
              <div className="row-text">
                <span className="row-title">Job completed {whenHere(job.completedAt)}</span>
              </div>
              {job.payouts.length === 0 ? (
                <p className="row-note" data-testid="payout-none">
                  No payout recorded yet
                </p>
              ) : (
                <ul className="plain payouts" aria-label="Payouts for this job">
                  {job.payouts.map((payout, index) => {
                    const copy = payoutStatusCopy(payout.status);
                    return (
                      <li
                        key={`${String(index)}-${payout.status}`}
                        data-testid="payout-status"
                        data-status={payout.status}
                      >
                        <span className="badge" data-tone={copy.tone}>
                          {copy.words}
                        </span>
                        {copy.known ? null : (
                          <>
                            {' '}
                            <code data-testid="payout-status-code">{payout.status}</code>
                          </>
                        )}{' '}
                        <span className="row-note">(since {whenHere(payout.statusChangedAt)})</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {view.hasMore ? (
        <p data-testid="earnings-more">Only your 50 most recent completed jobs are shown.</p>
      ) : null}
    </section>
  );
}

/** The "Not current" notice: text, never colour alone, with the time Fixora last answered. */
export function StaleNotice({
  view,
  reason,
}: {
  readonly view: EarningsView;
  readonly reason: StaleReason;
}) {
  return (
    <p className="notice" data-tone="blocked" data-testid="earnings-stale" data-reason={reason}>
      <strong>Not current.</strong> {STALE_WORDS[reason]} Fixora last answered at{' '}
      {whenHere(view.asOf)}.
    </p>
  );
}

/** The display of one company's panel, from the pure decision of `earningsDisplay`. */
export function EarningsBody({
  display,
  headingId,
}: {
  readonly display: EarningsDisplay;
  readonly headingId: string;
}) {
  if (display.kind === 'loading') return <StateView state="loading" />;
  if (display.kind === 'error') {
    return display.state === 'forbidden' || display.state === 'not_found' ? (
      <section className="state" data-icon="lock" data-testid="earnings-unavailable">
        <p>
          Your earnings are not available here. Ask your company or Fixora support if this is not
          expected.
        </p>
      </section>
    ) : (
      <div data-testid="earnings-error">
        <p>We could not check with Fixora right now, so nothing is shown.</p>
        <StateView
          state={display.state}
          {...(display.correlationId === undefined ? {} : { reference: display.correlationId })}
        />
      </div>
    );
  }
  return (
    <>
      {display.kind === 'stale' ? (
        <StaleNotice view={display.view} reason={display.reason} />
      ) : (
        <p className="footnote" data-testid="earnings-current">
          As Fixora answered at {whenHere(display.view.asOf)}.
        </p>
      )}
      <EarningsList view={display.view} headingId={headingId} />
    </>
  );
}

interface AccountRefusal {
  readonly state: ClientState;
  readonly reference: string;
}

/** One company's earnings: read on open, on reconnect and by hand; the last good answer in memory. */
export function EarningsPanel({
  contractorId,
  contractorName,
  onRefused,
}: {
  readonly contractorId: string;
  readonly contractorName: string | undefined;
  /** The account is refused: no company's list is shown any more, not this one only. */
  readonly onRefused: (refusal: AccountRefusal) => void;
}) {
  const { api, session, reporter } = useServices();
  // each read is one attempt; only the answer of the latest attempt applies (an older answer that
  // lands late is dropped by its effect's cleanup), and until it lands the read is loading
  const [attempt, setAttempt] = useState(0);
  const [stored, setStored] = useState<{ readonly attempt: number; readonly read: EarningsRead }>();
  const [lastGood, setLastGood] = useState<EarningsView>();
  const [online, setOnline] = useState(() => isOnline());
  const [asked, setAsked] = useState(false);
  const latest: EarningsRead = stored?.attempt === attempt ? stored.read : { phase: 'loading' };

  useEffect(() => {
    let live = true;
    const { correlationId } = createCorrelation();
    void session
      .withRenewal(() => loadEarnings(api, contractorId, correlationId), isExpiredAnswer)
      .then((answer) => {
        if (!live) return;
        if (answer.ok) {
          setLastGood(answer.data);
          setStored({ attempt, read: { phase: 'success', view: answer.data } });
          return;
        }
        const state = classifyFailure(answer.failure);
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: window.location.pathname,
          state,
          correlationId,
        });
        // a refusal ends what the person may see: no earlier list is kept after it
        if (isEarningsRefusal(state)) setLastGood(undefined);
        setStored({
          attempt,
          read: { phase: 'error', state, correlationId: answer.failure.correlationId },
        });
        const refusal = accountRefusalOf(answer);
        if (refusal !== undefined) onRefused(refusal);
      });
    return () => {
      live = false;
    };
  }, [api, session, reporter, contractorId, attempt, onRefused]);

  // D-11: a reconnect re-reads (a read only); going offline marks the list on screen stale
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

  const display = earningsDisplay({ latest, lastGood, online });
  const id = `earnings-${contractorId}`;
  const again = () => {
    setAsked(true);
    setOnline(isOnline());
    setAttempt((value) => value + 1);
  };
  return (
    <section
      className="earnings-panel"
      aria-labelledby={id}
      aria-busy={latest.phase === 'loading'}
      data-testid="earnings-panel"
      data-contractor-id={contractorId}
      data-display={display.kind}
    >
      <h2 id={id}>Earnings: {contractorName ?? 'Your company'}</h2>
      <div
        aria-live="polite"
        aria-atomic="true"
        data-testid="earnings-live"
        style={VISUALLY_HIDDEN}
      >
        {asked && display.kind === 'current' ? 'The list is current.' : ''}
        {asked && display.kind === 'stale' && display.reason !== 'checking'
          ? 'The list is not current.'
          : ''}
      </div>
      <EarningsBody display={display} headingId={`${id}-jobs`} />
      <button
        type="button"
        onClick={again}
        disabled={latest.phase === 'loading'}
        className="quiet"
        data-testid="earnings-refresh"
      >
        Check with Fixora again
      </button>
    </section>
  );
}

/**
 * `/earnings`: who the person is as a technician (the context reads), then one panel per company.
 * Payouts are paid to the company (FD-11), so no amount is shown anywhere here.
 */
export function EarningsScreen() {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => loadTechnicianContext(api, correlationId),
    'earnings-context',
  );
  const [refused, setRefused] = useState<AccountRefusal>();
  if (refused !== undefined) {
    return (
      <StateView
        state={refused.state}
        reference={refused.reference}
        onRetry={() => {
          setRefused(undefined);
          retry();
        }}
        alwaysRetry
      />
    );
  }
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        alwaysRetry
      />
    );
  }
  if (result.data.kind === 'none') {
    return (
      <section className="state" data-state="no_technician_profile" data-icon="account">
        <p>There is no technician profile for your account, so there are no earnings to show.</p>
      </section>
    );
  }
  return (
    <>
      <p className="notice" data-testid="earnings-payee-note">
        Fixora pays your company for the jobs you complete, so this page shows where each payout
        stands, not amounts. Ask your company about your pay.
      </p>
      {result.data.profiles.map((profile) => (
        <EarningsPanel
          key={profile.technician.id}
          contractorId={profile.technician.contractor_id}
          contractorName={profile.contractorName}
          onRefused={setRefused}
        />
      ))}
      <p>
        <Link href={ROUTES.jobs}>My jobs</Link>
      </p>
    </>
  );
}
