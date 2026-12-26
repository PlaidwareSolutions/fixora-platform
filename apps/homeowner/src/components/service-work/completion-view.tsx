'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import type { CompletedWorkView, FindingView, PartView } from '../../lib/service-work/completion';
import { ROUTES } from '../../lib/routes';
import type { WorkOutcome } from '../../lib/service-work/work-status';
import { WorkStatusCard } from './work-status';

/**
 * The completion page's views (FIX-HO-014 Part 1, D-5). The technician's record is labelled as such
 * and set apart from the preliminary result of the diagnosis (AC-1). The sign-off and "report a
 * problem" controls (hand-offs H-6, H-8) are the screen's, passed in as `controls` and drawn below
 * the record (`completion-controls.tsx`). No evidence (OD-W7-09 placeholder C), no amount of any
 * kind (W7-C10; FIX-TECH-021 hand-off H-5), and no window, countdown or close (OD-W7-07 A; FD-10
 * open). Every word of a row is the server's, shown as text.
 */

const recorded = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function When({ label, at }: { readonly label: string; readonly at: string }) {
  return (
    <p className="help">
      {label} <time dateTime={at}>{recorded.format(new Date(at))}</time>
    </p>
  );
}

function Finding({ finding }: { readonly finding: FindingView }) {
  return (
    <li data-testid="completion-finding">
      <p className="scope-words" data-testid="completion-finding-text">
        {finding.text}
      </p>
      <When label="Observed" at={finding.observedAt} />
    </li>
  );
}

function Part({ part }: { readonly part: PartView }) {
  const details: [string, string | null][] = [
    ['Make', part.manufacturer],
    ['Model', part.modelNumber],
    ['Serial number', part.serialNumber],
  ];
  return (
    <li data-testid="completion-part">
      <p className="scope-words" data-testid="completion-part-text">
        {part.text}
      </p>
      <p data-testid="completion-part-quantity">Quantity: {part.quantity}</p>
      {details.map(([label, value]) =>
        value === null ? null : (
          <p key={label}>
            {label}: {value}
          </p>
        ),
      )}
      <When label="Installed" at={part.installedAt} />
    </li>
  );
}

export function CompletedWork({
  view,
  outcome,
  stale,
  onRetry,
  requestId,
  controls,
}: {
  readonly view: CompletedWorkView;
  readonly outcome: WorkOutcome;
  readonly stale: boolean;
  readonly onRetry: () => void;
  readonly requestId: string;
  /** H-6, H-8: the sign-off and "report a problem" sections the screen draws from the server's read. */
  readonly controls?: ReactNode;
}) {
  return (
    <>
      <WorkStatusCard
        outcome={outcome}
        stale={stale}
        onRetry={onRetry}
        scopeHref={ROUTES.serviceScope(requestId)}
      />
      <section data-testid="completion-record" aria-labelledby="completion-record-heading">
        <h2 id="completion-record-heading">Recorded by your technician</h2>
        <p className="help" data-testid="completion-separate">
          This is your technician&apos;s record of the visit. It is separate from the preliminary
          result of your diagnosis, which is not a technician&apos;s finding.
        </p>
        <h3 id="completion-findings-heading">Findings</h3>
        {view.findings.length === 0 ? (
          <p data-testid="completion-no-findings">Your technician recorded no findings.</p>
        ) : (
          <ul
            className="entries"
            data-testid="completion-findings"
            aria-labelledby="completion-findings-heading"
          >
            {view.findings.map((finding) => (
              <Finding key={finding.id} finding={finding} />
            ))}
          </ul>
        )}
        <h3 id="completion-parts-heading">Installed parts</h3>
        {view.parts.length === 0 ? (
          <p data-testid="completion-no-parts">Your technician recorded no installed parts.</p>
        ) : (
          <ul
            className="entries"
            data-testid="completion-parts"
            aria-labelledby="completion-parts-heading"
          >
            {view.parts.map((part) => (
              <Part key={part.id} part={part} />
            ))}
          </ul>
        )}
      </section>
      <section data-testid="completion-outcome" aria-labelledby="completion-outcome-heading">
        <h2 id="completion-outcome-heading">Outcome</h2>
        {view.outcome === null ? (
          <p data-testid="completion-no-outcome">No outcome is recorded yet.</p>
        ) : (
          <>
            {view.outcome.summary === null ? (
              <p data-testid="completion-outcome-recorded">Fixora recorded an outcome.</p>
            ) : (
              <p className="scope-words" data-testid="completion-outcome-text">
                {view.outcome.summary}
              </p>
            )}
            <When label="Recorded" at={view.outcome.recordedAt} />
          </>
        )}
      </section>
      {controls}
    </>
  );
}

export function NotComplete({
  outcome,
  stale,
  onRetry,
  requestId,
}: {
  readonly outcome: WorkOutcome;
  readonly stale: boolean;
  readonly onRetry: () => void;
  readonly requestId: string;
}) {
  return (
    <>
      <WorkStatusCard
        outcome={outcome}
        stale={stale}
        onRetry={onRetry}
        scopeHref={ROUTES.serviceScope(requestId)}
      />
      <section
        data-testid="completion-not-complete"
        aria-labelledby="completion-not-complete-heading"
      >
        <h2 id="completion-not-complete-heading">The work is not recorded as complete</h2>
        <p>
          Your technician&apos;s record of the completed work is shown here once Fixora holds the
          work as complete.
        </p>
      </section>
    </>
  );
}

export function CompletionInactive({ requestId }: { readonly requestId: string }) {
  return (
    <section
      data-testid="completion-inactive"
      aria-labelledby="completion-inactive-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="check" />
      <h2 id="completion-inactive-heading">No completed work to show</h2>
      <p>
        Fixora shows the completed work here while a technician is on this request. The request page
        shows where it stands.
      </p>
      <p>
        <Link href={ROUTES.diagnoseRequest(requestId)} className="button">
          Go to your request
        </Link>
      </p>
    </section>
  );
}

export function CompletionNoWorkOrder() {
  return (
    <section
      data-testid="completion-no-work-order"
      aria-labelledby="completion-no-work-order-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="check" />
      <h2 id="completion-no-work-order-heading">No work recorded yet</h2>
      <p>Fixora holds no work for this visit yet.</p>
    </section>
  );
}

export function CompletionUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section data-testid="completion-unreadable" aria-labelledby="completion-unreadable-heading">
      <h2 id="completion-unreadable-heading">We could not show the completed work</h2>
      <p>This app could not read what Fixora holds for this visit, so nothing of it is shown.</p>
      <p className="actions">
        <button className="secondary" type="button" onClick={onRetry}>
          Try again
        </button>{' '}
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
