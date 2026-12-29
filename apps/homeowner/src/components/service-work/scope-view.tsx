'use client';

import Link from 'next/link';

import { ROUTES } from '../../lib/routes';
import {
  type ScopeVersionView,
  type ScopeView,
  type VersionLabel,
  versionLabel,
} from '../../lib/service-work/read';
import { workChanges } from '../../lib/service-work/work-status';
import { WorkStatusCard } from './work-status';

/**
 * The scope screen's views (FIX-HO-011 D-5). The technician-confirmed scope is labelled as such and
 * set apart from the preliminary result of the diagnosis (AC-1). No amount, no approval control, no
 * evidence and no sign-off exist here (D-6); a pending change links to its own page (FIX-HO-012). Every word of a version is the server's, read by the
 * server's own count and shown without control or format characters (D-9).
 */

const LABEL: Readonly<Record<VersionLabel, string>> = Object.freeze({
  current: 'Current scope',
  proposed: 'Proposed change, not approved',
  other: 'Not the current scope',
});

const recorded = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function Recorded({ at }: { readonly at: string }) {
  return (
    <p className="help">
      Recorded <time dateTime={at}>{recorded.format(new Date(at))}</time>
    </p>
  );
}

function Words({
  version,
  testId,
}: {
  readonly version: ScopeVersionView;
  readonly testId: string;
}) {
  return (
    <p data-testid={testId} className="scope-words">
      {version.text}
    </p>
  );
}

export function ScopeDetails({
  view,
  stale,
  onRetry,
  changeHref,
  completeHref,
}: {
  readonly view: ScopeView;
  readonly stale: boolean;
  readonly onRetry: () => void;
  /** FIX-HO-012 D-1: the change page; linked from the card and from a proposed version. */
  readonly changeHref?: string;
  /** FIX-HO-014 D-3: the completion page; linked from the card once the work is completed. */
  readonly completeHref?: string;
}) {
  return (
    <>
      <WorkStatusCard
        outcome={view.outcome}
        stale={stale}
        onRetry={onRetry}
        {...(changeHref === undefined ? {} : { changeHref })}
        {...(completeHref === undefined ? {} : { completeHref })}
      />
      <section data-testid="scope-current-section" aria-labelledby="scope-current-heading">
        <h2 id="scope-current-heading">
          {view.current !== null
            ? 'The work your technician confirmed'
            : workChanges(view.outcome)
              ? 'Nothing to show yet'
              : 'Nothing to show'}
        </h2>
        {view.current === null ? (
          <p data-testid="scope-none">
            {workChanges(view.outcome)
              ? 'The work is shown here once your technician confirms it.'
              : 'No scope of work is confirmed for this visit.'}
          </p>
        ) : (
          <>
            <div data-testid="scope-current">
              <h3 data-testid="scope-current-number">Version {view.current.number}</h3>
              <Words version={view.current} testId="scope-current-text" />
              <Recorded at={view.current.recordedAt} />
            </div>
            <p className="help" data-testid="scope-separate">
              This is the scope your technician confirmed. It is separate from the preliminary
              result of your diagnosis, which is not a technician&apos;s scope.
            </p>
          </>
        )}
      </section>
      {view.versions.length === 0 ? null : (
        <section data-testid="scope-versions" aria-labelledby="scope-versions-heading">
          <h2 id="scope-versions-heading">All versions</h2>
          <ol className="entries">
            {view.versions.map((version) => {
              const label = versionLabel(version, view);
              return (
                <li key={version.id} data-testid="scope-version" data-label={label}>
                  <h3>
                    Version {version.number}:{' '}
                    <span data-testid="scope-version-label">{LABEL[label]}</span>
                  </h3>
                  <Words version={version} testId="scope-version-text" />
                  <Recorded at={version.recordedAt} />
                  {label === 'proposed' && changeHref !== undefined ? (
                    <p>
                      <Link href={changeHref} data-testid="scope-version-change-link">
                        See the change
                      </Link>
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </>
  );
}

export function ScopeInactive({ requestId }: { readonly requestId: string }) {
  return (
    <section
      data-testid="scope-inactive"
      aria-labelledby="scope-inactive-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="rules" />
      <h2 id="scope-inactive-heading">No scope of work to show</h2>
      <p>
        The scope of work is shown here while a technician is assigned to your request. Your request
        page shows where things stand.
      </p>
      <p>
        <Link href={ROUTES.diagnoseRequest(requestId)} className="button">
          Go to your request
        </Link>
      </p>
    </section>
  );
}

export function ScopeNoWorkOrder() {
  return (
    <section
      data-testid="scope-no-work-order"
      aria-labelledby="scope-no-work-order-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="rules" />
      <h2 id="scope-no-work-order-heading">No scope of work yet</h2>
      <p data-testid="scope-none">Your technician has not confirmed the work for this visit yet.</p>
      <p>Your technician confirms it before any work starts.</p>
    </section>
  );
}

export function ScopeUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section data-testid="scope-unreadable" aria-labelledby="scope-unreadable-heading">
      <h2 id="scope-unreadable-heading">We could not show this scope of work</h2>
      <p>Something went wrong while reading it, so nothing is shown.</p>
      <p className="actions">
        <button className="secondary" type="button" onClick={onRetry}>
          Try again
        </button>{' '}
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
