'use client';

import Link from 'next/link';

import { ROUTES } from '../../lib/routes';
import { type Answer, DECISION_COPY } from '../../lib/service-work/decision';
import type { ChangeView, PendingChangeView } from '../../lib/service-work/read';
import { WorkStatusCard } from './work-status';

/**
 * The change page's views (FIX-HO-012 D-3, D-4, D-7). The change is shown as the two versions in
 * full, the scope approved now and the scope the change proposes, each in the server's words. The
 * answer controls appear only when the server states this reader's answer would be accepted now
 * (`can_approve_scope_change`, `can_reject_scope_change`); a reader the server does not offer an
 * answer to is told so, with no reason (the server gives none). No amount anywhere (OD-W5-04).
 */

/** OD-W5-03, OD-W5-04: counsel confirms the approval wording before release to real homeowners. */
export const DECISION_NOT_FOR_RELEASE = 'Placeholder text, not for release.';

export const DECISION_WORDS = Object.freeze({
  explain:
    'Approving lets your technician do the work in the proposed scope. Declining keeps the scope approved now; your technician records what happens next, and a person at Fixora confirms it.',
  approve: 'Approve the change',
  reject: 'Decline the change',
  notOffered: 'This app does not offer you an answer to this change.',
  none: 'No change to the scope of work is waiting for an answer.',
});

const requested = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function TheChange({ change }: { readonly change: PendingChangeView }) {
  return (
    <section data-testid="change-pending" aria-labelledby="change-pending-heading">
      <h2 id="change-pending-heading">The change your technician asked for</h2>
      <p>
        Requested{' '}
        <time dateTime={change.requestedAt}>{requested.format(new Date(change.requestedAt))}</time>
      </p>
      <h3>The scope approved now</h3>
      <p data-testid="change-base-text" className="scope-words">
        {change.baseText}
      </p>
      <h3>The scope the change proposes</h3>
      <p data-testid="change-proposed-text" className="scope-words">
        {change.proposedText}
      </p>
    </section>
  );
}

export interface DecisionControlsProps {
  readonly canApprove: boolean;
  readonly canReject: boolean;
  /** A send is in flight: both controls are disabled (D-8). */
  readonly busy: boolean;
  readonly onAnswer: (answer: Answer) => void;
}

function DecisionControls(props: DecisionControlsProps) {
  if (!props.canApprove && !props.canReject) {
    return (
      <section data-testid="change-no-answer" aria-labelledby="change-no-answer-heading">
        <h2 id="change-no-answer-heading">Answering this change</h2>
        <p>
          {DECISION_WORDS.notOffered}{' '}
          <Link href={ROUTES.support} data-testid="change-support">
            Fixora support can help
          </Link>
        </p>
      </section>
    );
  }
  return (
    <section data-testid="change-decision" aria-labelledby="change-decision-heading">
      <h2 id="change-decision-heading">Your answer to this change</h2>
      <p data-testid="not-for-release" role="note">
        {DECISION_NOT_FOR_RELEASE}
      </p>
      <p>{DECISION_WORDS.explain}</p>
      <p>
        {props.canApprove ? (
          <button
            type="button"
            data-testid="change-approve"
            disabled={props.busy}
            onClick={() => {
              props.onAnswer('approve');
            }}
          >
            {DECISION_WORDS.approve}
          </button>
        ) : null}{' '}
        {props.canReject ? (
          <button
            type="button"
            data-testid="change-reject"
            disabled={props.busy}
            onClick={() => {
              props.onAnswer('reject');
            }}
          >
            {DECISION_WORDS.reject}
          </button>
        ) : null}
      </p>
    </section>
  );
}

export interface ChangeDetailsProps extends Omit<
  DecisionControlsProps,
  'canApprove' | 'canReject'
> {
  readonly view: ChangeView;
  readonly stale: boolean;
  readonly onRetry: () => void;
  readonly scopeHref: string;
}

export function ChangeDetails(props: ChangeDetailsProps) {
  const { view } = props;
  return (
    <>
      <WorkStatusCard
        outcome={view.outcome}
        stale={props.stale}
        onRetry={props.onRetry}
        scopeHref={props.scopeHref}
      />
      {view.pending === null ? (
        <p data-testid="change-none">{DECISION_WORDS.none}</p>
      ) : (
        <>
          <TheChange change={view.pending} />
          <DecisionControls
            canApprove={view.canApprove}
            canReject={view.canReject}
            busy={props.busy}
            onAnswer={props.onAnswer}
          />
        </>
      )}
    </>
  );
}

/** What the server answered to the last send, in its own polite region (never the app-wide selectors). */
export type Notice =
  | { readonly kind: 'recorded'; readonly answer: Answer }
  | { readonly kind: 'conflict' }
  | undefined;

export function DecisionNotice({ notice }: { readonly notice: Notice }) {
  return (
    <div aria-live="polite" data-testid="change-outcome-region">
      {notice?.kind === 'recorded' ? (
        <p data-testid="change-outcome" data-answer={notice.answer}>
          {DECISION_COPY.recorded[notice.answer]}
        </p>
      ) : null}
      {notice?.kind === 'conflict' ? (
        <p data-testid="change-conflict">{DECISION_COPY.conflict}</p>
      ) : null}
    </div>
  );
}

/** ADR-0014 decision 2: the sign-in is too old for an answer (the privacy precedent). */
export function DecisionStepUp() {
  return (
    <section data-testid="change-step-up" role="alert" aria-labelledby="change-step-up-heading">
      <h2 id="change-step-up-heading">{DECISION_COPY.stepUpHeading}</h2>
      <p>{DECISION_COPY.stepUp}</p>
    </section>
  );
}

export function ChangeInactive({ requestId }: { readonly requestId: string }) {
  return (
    <section data-testid="change-inactive" aria-labelledby="change-inactive-heading">
      <h2 id="change-inactive-heading">No change to show</h2>
      <p>
        Fixora shows a change to the scope of work here while a technician is assigned to this
        request. The request page shows where it stands.
      </p>
      <p>
        <Link href={ROUTES.diagnoseRequest(requestId)}>Go to your request</Link>
      </p>
    </section>
  );
}

export function ChangeNoWorkOrder() {
  return (
    <section data-testid="change-no-work-order" aria-labelledby="change-no-work-order-heading">
      <h2 id="change-no-work-order-heading">No scope of work yet</h2>
      <p data-testid="change-none">{DECISION_WORDS.none}</p>
    </section>
  );
}

export function ChangeUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section data-testid="change-unreadable" aria-labelledby="change-unreadable-heading">
      <h2 id="change-unreadable-heading">We could not show this change</h2>
      <p>
        This app could not read what Fixora holds for this visit, so nothing of it is shown.{' '}
        <button type="button" onClick={onRetry}>
          Try again
        </button>{' '}
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
