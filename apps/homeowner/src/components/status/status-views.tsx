import type { AnalysisStatusResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useRef } from 'react';

import { intakeUrl } from '../../lib/diagnose/flow';
import { ROUTES } from '../../lib/routes';
import { viewOf } from '../../lib/status/steps';
import { ResultLink } from '../result/result-link';
import { TryAgain } from '../try-again';

/**
 * The views of the progress screen (FIX-HO-006 D6, D10). **Every title and sentence about a step,
 * a stop, a wait or a turnaround is the server's governed text**, shown as it arrived. What is
 * written here is chrome: the page heading, button and link labels, and "last updated". Nothing
 * here says what is happening to a case, names a result, promises a time or says AI or a person is
 * at work: only the server's step wording does, and only for the step the server derived.
 */
type Status = AnalysisStatusResponse;

/** Kept data through a retryable failure, never presented as current (AC-06). */
export function StaleNotice({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <p data-testid="status-stale" className="stale">
      This may be out of date. <TryAgain inRegion onRetry={onRetry} />
    </p>
  );
}

function Links({ caseId, step }: { readonly caseId: string; readonly step: string }) {
  const action = viewOf(step).action;
  return (
    <p>
      {/* plain anchors: the capture path's camera permission belongs to the loaded document (HO-005 N-1) */}
      {action === 'capture' ? (
        <a href={ROUTES.diagnoseCapture(caseId)} className="button" data-testid="status-action">
          Add more evidence
        </a>
      ) : null}
      {action === 'result' ? <ResultLink caseId={caseId} /> : null}
      {action === 'questions' ? (
        <a href={intakeUrl(caseId)} className="button" data-testid="status-action">
          Continue your case
        </a>
      ) : null}
    </p>
  );
}

/**
 * The one polite live region (AC-07): the step title and text and every sentence that can appear
 * while the screen polls (the stale label, the server's safety and stuck sentences, the turnaround)
 * are inside it, so each is announced when it appears.
 */
function LiveRegion({
  data,
  children,
}: {
  readonly data: Status;
  readonly children: React.ReactNode;
}) {
  return (
    <div role="status" aria-live="polite" data-testid="status-live" data-step={data.step}>
      <h2 data-testid="status-title">{data.notice.title}</h2>
      <p data-testid="status-text">{data.notice.text}</p>
      {children}
    </div>
  );
}

function StuckAndTurnaround({ data }: { readonly data: Status }) {
  return (
    <>
      {data.stuck && data.stuck_notice !== null ? (
        <p data-testid="status-stuck">
          {data.stuck_notice}{' '}
          <Link className="in-text" href={ROUTES.support}>
            Get help
          </Link>
        </p>
      ) : null}
      {data.turnaround_notice === null ? null : (
        <p data-testid="status-turnaround">{data.turnaround_notice}</p>
      )}
    </>
  );
}

/** The stop replaces the status: no progress, the server's safety wording, the support path. */
export function StopView({ data }: { readonly data: Status }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <section
      ref={ref}
      className="card narrow stop"
      role="alert"
      tabIndex={-1}
      data-testid="status-stop"
      data-step={data.step}
      aria-labelledby="status-stop-title"
    >
      <span className="icon-chip" data-icon="alert" aria-hidden="true" />
      <h1 id="status-stop-title" data-testid="status-title">
        {data.notice.title}
      </h1>
      {data.safety_notice === null ? null : <p data-testid="safety-notice">{data.safety_notice}</p>}
      <p data-testid="status-text">{data.notice.text}</p>
      <p>
        <Link href={ROUTES.support}>Get help</Link>
      </p>
    </section>
  );
}

export function NeutralView({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section className="card narrow" data-testid="status-neutral">
      <span className="icon-chip" data-icon="help" aria-hidden="true" />
      <h1>Progress</h1>
      <p>We could not show your progress.</p>
      <p className="actions">
        <TryAgain onRetry={onRetry} /> <Link href={ROUTES.support}>Get help</Link>
      </p>
    </section>
  );
}

export function StatusView({
  caseId,
  data,
  stale,
  updatedAt,
  onRetry,
}: {
  readonly caseId: string;
  readonly data: Status;
  readonly stale: boolean;
  readonly updatedAt: Date | undefined;
  readonly onRetry: () => void;
}) {
  const view = viewOf(data.step);
  if (view.kind === 'stop') return <StopView data={data} />;
  if (view.kind === 'neutral') return <NeutralView onRetry={onRetry} />;
  return (
    <section className="card narrow" data-testid="status-page" data-kind={view.kind}>
      <span
        className="icon-chip"
        data-icon={view.action === 'result' ? 'check' : 'sync'}
        aria-hidden="true"
      />
      <h1>Progress</h1>
      <LiveRegion data={data}>
        {stale ? <StaleNotice onRetry={onRetry} /> : null}
        {data.safety_notice === null ? null : (
          <p data-testid="safety-notice">{data.safety_notice}</p>
        )}
        <StuckAndTurnaround data={data} />
      </LiveRegion>
      <Links caseId={caseId} step={data.step} />
      {view.polls ? (
        <p data-testid="status-leave">
          You can leave this page. Your problem stays under{' '}
          <Link className="in-text" href={ROUTES.services}>
            Open services
          </Link>
          . What Fixora may tell you, and where, is your choice:{' '}
          <Link className="in-text" href={ROUTES.accountPreferences}>
            Notification preferences
          </Link>
          .
        </p>
      ) : null}
      {view.polls ? (
        <p className="actions">
          <button
            type="button"
            className="secondary"
            onClick={onRetry}
            data-testid="status-refresh"
          >
            Refresh
          </button>
          {updatedAt === undefined ? null : (
            <span className="help" data-testid="status-updated">
              Last updated {updatedAt.toLocaleTimeString()}.{' '}
            </span>
          )}
        </p>
      ) : null}
      <p className="foot-links">
        <Link href={ROUTES.home}>Back to home</Link>
        {' · '}
        <Link href={ROUTES.support}>Get help</Link>
      </p>
    </section>
  );
}
