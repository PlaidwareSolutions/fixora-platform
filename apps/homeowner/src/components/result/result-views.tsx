import type { AnalysisStatusResponse, PreliminaryResultResponse } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef } from 'react';

import { intakeUrl } from '../../lib/diagnose/flow';
import { scopeParagraphs } from '../../lib/result/scope';
import { ROUTES } from '../../lib/routes';
import { viewOf } from '../../lib/status/steps';
import { StaleNotice, StopView } from '../status/status-views';
import { TryAgain } from '../try-again';

/**
 * The views of the result screen (FIX-HO-007 D1, D3, D6). **Every sentence about a result, how
 * sure it is, what is not known, safety, the next step, booking or a person's review is the
 * server's governed text**, shown as it arrived. What is written here is chrome: headings, link
 * labels and "last updated". The raw recommendation code, the numeric confidence and the source
 * type are never shown, and there is no code path for a price or a range: the response has no
 * field for one (OD-W2-06). No do-it-yourself content and no booking action exist here.
 */
type Result = PreliminaryResultResponse;
type Status = AnalysisStatusResponse;

/** What the person chose to do next, as a closed value for the funnel event (never a case id). */
export type NextStep = 'support' | 'progress' | 'capture';

interface Common {
  readonly caseId: string;
  readonly onNext: (choice: NextStep) => void;
}

/**
 * FIX-FUL-006: the booking slot the screen fills from Fulfillment's routes (the action and the case's
 * requests). It is given the server's booking sentence and shows it where there is no action.
 */
type BookingSlot = (notice: ReactNode) => ReactNode;

function Footer({ caseId, onNext }: Common) {
  return (
    <p className="foot-links">
      <Link
        href={ROUTES.diagnoseStatus(caseId)}
        data-testid="result-progress"
        onClick={() => {
          onNext('progress');
        }}
      >
        See progress
      </Link>
      {' · '}
      <Link
        href={ROUTES.support}
        data-testid="result-support"
        onClick={() => {
          onNext('support');
        }}
      >
        This does not look right
      </Link>
      {' · '}
      <Link href={ROUTES.home}>Back to home</Link>
    </p>
  );
}

/**
 * A ready result. The standing safety instruction is the first thing in the page and takes focus
 * when the result arrives, so it is announced before anything else (AC-07); the label and the
 * stale notice follow in the one polite region, so a stale result is never shown without its
 * safety text (AC-06). Nothing here is added to the server's sentences.
 */
export function ResultView({
  caseId,
  data,
  stale,
  updatedAt,
  onRetry,
  onNext,
  booking,
}: Common & {
  readonly booking?: BookingSlot | undefined;
  readonly data: Result;
  readonly stale: boolean;
  readonly updatedAt: Date | undefined;
  readonly onRetry: () => void;
}) {
  const safety = useRef<HTMLElement>(null);
  useEffect(() => {
    safety.current?.focus();
  }, []);
  const p = data.presentation;
  const bookingNotice = <p data-testid="result-booking">{p.booking_notice}</p>;
  const scope = data.scope === null ? [] : scopeParagraphs(data.scope.content);
  return (
    <section data-testid="result-page" aria-labelledby="result-heading">
      <h1 id="result-heading">Your result</h1>
      <section
        ref={safety}
        className="card safety"
        tabIndex={-1}
        data-testid="result-safety"
        aria-labelledby="result-safety-heading"
        aria-describedby="result-safety-text"
      >
        <span className="icon-chip" data-icon="shield" aria-hidden="true" />
        <h2 id="result-safety-heading">Safety instruction</h2>
        <p id="result-safety-text" data-testid="result-safety-text">
          {p.safety_instruction}
        </p>
      </section>
      <div role="status" aria-live="polite" data-testid="result-live">
        <p data-testid="result-label">{p.preliminary_label}</p>
        {stale ? <StaleNotice onRetry={onRetry} /> : null}
        {p.reviewed_notice === null ? null : (
          <p data-testid="result-reviewed">{p.reviewed_notice}</p>
        )}
      </div>
      <div className="split">
        <div>
          <section className="card">
            <h2>Summary</h2>
            <ul data-testid="result-recommendations">
              {data.recommendations.map((recommendation, index) => (
                <li key={index}>{recommendation.text}</li>
              ))}
            </ul>
          </section>
          {scope.length === 0 ? null : (
            <section className="card" data-testid="result-scope">
              <h2>Details</h2>
              {scope.map((paragraph, index) => (
                <p key={index}>{paragraph}</p>
              ))}
            </section>
          )}
          <section className="card">
            <h2>Confidence</h2>
            <p data-testid="result-confidence">{p.confidence_notice}</p>
            <h2>What is not known</h2>
            <p data-testid="result-limitations">{p.limitations_notice}</p>
          </section>
        </div>
        <div>
          <section className="card">
            <h2>Next step</h2>
            <p data-testid="result-next-step">{p.next_step_notice}</p>
            <h2>Booking</h2>
            {booking === undefined ? bookingNotice : booking(bookingNotice)}
          </section>
        </div>
      </div>
      {updatedAt === undefined ? null : (
        <p data-testid="result-updated">Last updated {updatedAt.toLocaleTimeString()}.</p>
      )}
      <Footer caseId={caseId} onNext={onNext} />
    </section>
  );
}

/**
 * A case that is not ready (insufficient evidence, a person is on it, still being prepared) is a
 * normal page, not an error: the server's own step text, the way forward it allows and the way
 * back to progress. A stopped case never reaches this view (`StopView`).
 */
export function NotReadyView({
  caseId,
  data,
  stale,
  onRetry,
  onNext,
}: Common & { readonly data: Status; readonly stale: boolean; readonly onRetry: () => void }) {
  const view = viewOf(data.step);
  return (
    <section
      className="card narrow"
      data-testid="result-not-ready"
      data-step={data.step}
      aria-labelledby="result-heading"
    >
      <span className="icon-chip" data-icon="sync" aria-hidden="true" />
      <h1 id="result-heading">Your result</h1>
      <div role="status" aria-live="polite" data-testid="result-live">
        <h2 data-testid="result-not-ready-title">{data.notice.title}</h2>
        <p data-testid="result-not-ready-text">{data.notice.text}</p>
        {stale ? <StaleNotice onRetry={onRetry} /> : null}
        {data.safety_notice === null ? null : (
          <p data-testid="safety-notice">{data.safety_notice}</p>
        )}
      </div>
      <p>
        {/* plain anchors: the capture path's camera permission belongs to the loaded document (HO-005 N-1) */}
        {view.action === 'capture' ? (
          <a
            href={ROUTES.diagnoseCapture(caseId)}
            className="button"
            data-testid="result-action"
            onClick={() => {
              onNext('capture');
            }}
          >
            Add more evidence
          </a>
        ) : null}
        {view.action === 'questions' ? (
          <a href={intakeUrl(caseId)} className="button" data-testid="result-action">
            Continue your case
          </a>
        ) : null}
        {view.kind === 'ready' ? <TryAgain onRetry={onRetry} testId="result-retry" /> : null}
      </p>
      <Footer caseId={caseId} onNext={onNext} />
    </section>
  );
}

export function NeutralResultView({
  stale,
  onRetry,
}: {
  readonly stale: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <section className="card narrow" data-testid="result-neutral">
      <span className="icon-chip" data-icon="help" aria-hidden="true" />
      <h1>Your result</h1>
      <p>We could not show this page.</p>
      {stale ? <StaleNotice onRetry={onRetry} /> : null}
      <p className="actions">
        <TryAgain onRetry={onRetry} /> <Link href={ROUTES.support}>Get help</Link>
      </p>
    </section>
  );
}

/** The one place that decides which view a loaded result is: a stop first, then the result. */
export function ResultScreenView({
  caseId,
  loaded,
  stale,
  onRetry,
  onNext,
  booking,
}: Common & {
  readonly booking?: BookingSlot | undefined;
  readonly loaded:
    | {
        readonly kind: 'result';
        readonly status: Status;
        readonly result: Result;
        readonly at: Date;
      }
    | { readonly kind: 'status' | 'neutral'; readonly status: Status; readonly at: Date };
  readonly stale: boolean;
  readonly onRetry: () => void;
}) {
  // safety overrides everything: whatever else was read, a stop is shown alone
  if (viewOf(loaded.status.step).kind === 'stop') return <StopView data={loaded.status} />;
  if (loaded.kind === 'result') {
    return (
      <ResultView
        caseId={caseId}
        data={loaded.result}
        stale={stale}
        updatedAt={loaded.at}
        onRetry={onRetry}
        onNext={onNext}
        booking={booking}
      />
    );
  }
  if (loaded.kind === 'neutral' || viewOf(loaded.status.step).kind === 'neutral') {
    return <NeutralResultView stale={stale} onRetry={onRetry} />;
  }
  return (
    <NotReadyView
      caseId={caseId}
      data={loaded.status}
      stale={stale}
      onRetry={onRetry}
      onNext={onNext}
    />
  );
}
