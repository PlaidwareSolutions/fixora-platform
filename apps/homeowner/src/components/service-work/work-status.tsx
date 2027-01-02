'use client';

import { useId } from 'react';
import Link from 'next/link';

import { ROUTES } from '../../lib/routes';
import { type WorkOutcome, workCompleted } from '../../lib/service-work/work-status';
import { TryAgain } from '../try-again';

/**
 * The plain-words work status (FIX-HO-011 section 3; OD-W5-10 option A). Copy is presentation only:
 * the outcome comes from the server's work-order state through `work-status.ts`. No line promises a
 * time or an outcome; where a next step lies outside this app, the line names support and links it.
 * Members of the household read these words too (OD-W5-05: only the request's creator decides a
 * change), so no line says the reader is the one who decides.
 */
export const WORK_COPY: Readonly<
  Record<WorkOutcome, { readonly title: string; readonly text: string; readonly support: boolean }>
> = Object.freeze({
  reviewing: {
    title: 'Your technician has not confirmed the work yet',
    text: 'Your technician confirms the work before it starts.',
    support: false,
  },
  confirmed: {
    title: 'Your technician confirmed the work',
    text: 'The work has not started.',
    support: false,
  },
  in_progress: {
    title: 'Work in progress',
    // the answer about the work names no technician, so the page does not say whose work it is
    text: 'A technician marked the work as started.',
    support: false,
  },
  change_waiting: {
    title: 'A change to the scope of work is waiting for an answer',
    // FIX-HO-012 D-7: the change page shows the change and, to whom the server allows, the answer
    text: 'Your technician asked to change the scope of work. The work in the change is not approved.',
    support: true,
  },
  change_approved: {
    title: 'The change to the scope of work was approved',
    text: 'Your technician has not gone back to work yet.',
    support: false,
  },
  change_declined: {
    title: 'The change to the scope of work was declined',
    text: 'The work in the change is not approved. Your technician records what happens next, and a person at Fixora confirms it.',
    support: true,
  },
  completed: {
    title: 'The work is recorded as complete',
    text: "Fixora's record shows your technician has completed the work.",
    support: true,
  },
  closed: {
    title: 'This work is closed',
    text: "Fixora's record shows this work as closed.",
    support: false,
  },
  cancelled: {
    title: 'This work was cancelled',
    text: "Fixora's record shows this work as cancelled.",
    support: true,
  },
  neutral: {
    title: 'We could not show where the work stands',
    text: 'Something went wrong while reading it.',
    support: true,
  },
});

export function WorkStatusCard({
  outcome,
  stale,
  overtaken = false,
  onRetry,
  scopeHref,
  changeHref,
  completeHref,
}: {
  readonly outcome: WorkOutcome;
  readonly stale: boolean;
  /**
   * The person just did what this state waits for, and the newest state is not read yet: its words are
   * not said. The region that announces stays on the page, so the new state is announced when it comes.
   */
  readonly overtaken?: boolean;
  readonly onRetry: () => void;
  /** The scope screen, offered from the request page; absent on the scope screen itself. */
  readonly scopeHref?: string;
  /** FIX-HO-012 D-1: the change page, offered while the server's state says a change waits. */
  readonly changeHref?: string;
  /** FIX-HO-014 D-3: the completion page, offered while the server's state says the work is completed. */
  readonly completeHref?: string;
}) {
  const copy = WORK_COPY[outcome];
  const support = copy.support && !overtaken;
  const scope = overtaken ? undefined : scopeHref;
  const change = !overtaken && outcome === 'change_waiting' ? changeHref : undefined;
  const complete = !overtaken && workCompleted(outcome) ? completeHref : undefined;
  return (
    <section
      // with nothing to show it is no card
      {...(overtaken && !stale
        ? {}
        : {
            'data-testid': 'service-work',
            'data-outcome': overtaken ? undefined : outcome,
            'aria-labelledby': overtaken ? 'service-work-stale-text' : 'service-work-heading',
          })}
    >
      {overtaken ? null : <span aria-hidden="true" className="icon-chip" data-icon="tools" />}
      {/* its own polite region (never the app-wide status selectors): a polled change is announced */}
      <div aria-live="polite" data-testid="service-work-region">
        {overtaken ? null : (
          <>
            <h2 id="service-work-heading" data-testid="service-work-title">
              {copy.title}
            </h2>
            <p data-testid="service-work-text">{copy.text}</p>
          </>
        )}
      </div>
      {stale ? (
        <p className="notice stale" data-testid="service-work-stale">
          <span id="service-work-stale-text">This may be out of date.</span>{' '}
          <TryAgain onRetry={onRetry} about="service-work-stale-text" />
        </p>
      ) : null}
      {change === undefined ? null : (
        <p>
          <Link href={change} className="button" data-testid="service-work-change-link">
            See the change
          </Link>
        </p>
      )}
      {complete === undefined ? null : (
        <p>
          <Link href={complete} className="button" data-testid="service-work-complete-link">
            See the completed work
          </Link>
        </p>
      )}
      {support || scope !== undefined ? (
        <p className="foot-links">
          {scope === undefined ? null : (
            <Link href={scope} data-testid="service-work-scope-link">
              See the work
            </Link>
          )}
          {support && scope !== undefined ? ' · ' : null}
          {support ? (
            <Link href={ROUTES.support} data-testid="service-work-support">
              Fixora support can help
            </Link>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

/** A failed read of the work on the request page: its own line, never the shared state view (D-8). */
export function WorkUnavailable({ onRetry }: { readonly onRetry: () => void }) {
  const about = useId();
  return (
    <section data-testid="service-work-failed" aria-labelledby="service-work-failed-heading">
      <h2 id="service-work-failed-heading">The work on this visit</h2>
      <p id={about}>Where the work stands could not be shown.</p>
      <p className="actions">
        <TryAgain onRetry={onRetry} about={about} />{' '}
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
