'use client';

import Link from 'next/link';
import type { Ref } from 'react';

import type { ChangePrices } from '../../lib/payment/change-price';
import { ROUTES } from '../../lib/routes';
import { type Answer, DECISION_COPY } from '../../lib/service-work/decision';
import type { ChangeView, PendingChangeView } from '../../lib/service-work/read';
import { SENTENCE_ID, ChangePriceStatement, VersionPrice } from '../payment/change-price';
import { WorkStatusCard } from './work-status';
import { useReadSince, withNewest } from '../../lib/property-dashboard/read-since';
import { Placeholder } from '../placeholder';
import { TryAgain } from '../try-again';

/**
 * The change page's views (FIX-HO-012 D-3, D-4, D-7). The change is shown as the two versions in
 * full, the scope approved now and the scope the change proposes, each in the server's words. The
 * answer controls appear only when the server states this reader's answer would be accepted now
 * (`can_approve_scope_change`, `can_reject_scope_change`); a reader the server does not offer an
 * answer to is told so, with no reason (the server gives none).
 *
 * FIX-HO-022 (owner decision 2026-12-02, gap G-P2a-2; OD-W5-04 bound Wave 5 only): each version is
 * followed by what the server sent of its money, and the change between the two is said once beside
 * the versions and once more in the confirm state of an approval. This lane still reads, formats and
 * words none of it: the two elements come whole from the money lane (`components/payment`).
 */

/** OD-W5-03, OD-W5-04: counsel confirms the approval wording before release to real homeowners. */
export const DECISION_WORDS = Object.freeze({
  explain:
    'Approving lets your technician do the work in the proposed scope. Declining keeps the scope approved now; your technician records what happens next, and a person at Fixora confirms it.',
  approve: 'Approve the change',
  reject: 'Decline the change',
  notOffered: 'This app does not offer you an answer to this change.',
  none: 'No change to the scope of work is waiting for an answer.',
});

/** Review note-7 (lead-adopted 2026-11-27): the confirm state of each answer; placeholder wording. */
export const CONFIRM_WORDS = Object.freeze({
  approve: Object.freeze({
    heading: 'You are about to approve this change',
    text: 'Your technician may then do the work in the proposed scope. This answer cannot be undone in this app.',
    confirm: 'Yes, approve the change',
  }),
  reject: Object.freeze({
    heading: 'You are about to decline this change',
    text: 'The work in the change stays not approved; your technician records what happens next, and a person at Fixora confirms it. This answer cannot be undone in this app.',
    confirm: 'Yes, decline the change',
  }),
  back: 'Go back',
});

const requested = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function TheChange({
  change,
  changePrices,
}: {
  readonly change: PendingChangeView;
  readonly changePrices: ChangePrices;
}) {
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
      <VersionPrice value={changePrices.base} which="base" />
      <h3>The scope the change proposes</h3>
      <p data-testid="change-proposed-text" className="scope-words">
        {change.proposedText}
      </p>
      <VersionPrice value={changePrices.proposed} which="proposed" />
      <ChangePriceStatement change={changePrices.change} where="change" />
    </section>
  );
}

export interface DecisionControlsProps {
  readonly canApprove: boolean;
  readonly canReject: boolean;
  /** A send is in flight: every control is disabled (D-8). */
  readonly busy: boolean;
  /** Review note-7: the answer chosen and waiting for its confirmation; nothing is sent before it. */
  readonly confirming: Answer | undefined;
  /** First tap: opens the confirm state for this answer (sends nothing). */
  readonly onChoose: (answer: Answer) => void;
  /** The confirm control: sends the answer named in the confirm state. */
  readonly onConfirm: () => void;
  /** The go-back control: closes the confirm state, nothing sent. */
  readonly onBack: () => void;
  /** Focus targets (owned by the screen): the confirm heading, and each answer button to return to. */
  readonly confirmHeading?: Ref<HTMLHeadingElement>;
  readonly answerButton?: (answer: Answer) => Ref<HTMLButtonElement>;
  /** FIX-HO-022 D-5: the waiting change's money, said again before an approval is sent. */
  readonly changePrices: ChangePrices;
}

function ConfirmAnswer({
  answer,
  busy,
  onConfirm,
  onBack,
  confirmHeading,
  changePrices,
}: Pick<
  DecisionControlsProps,
  'busy' | 'onConfirm' | 'onBack' | 'confirmHeading' | 'changePrices'
> & {
  readonly answer: Answer;
}) {
  const copy = CONFIRM_WORDS[answer];
  return (
    <section
      data-testid="change-confirm"
      data-answer={answer}
      aria-labelledby="change-confirm-heading"
    >
      <h2 id="change-confirm-heading" ref={confirmHeading} tabIndex={-1}>
        {copy.heading}
      </h2>
      <p>
        {copy.text} <Placeholder status="not-for-release" />
      </p>
      {answer === 'approve' ? (
        <ChangePriceStatement change={changePrices.change} where="confirm" />
      ) : null}
      <p className="actions">
        <button
          type="button"
          data-testid="change-confirm-send"
          {...(answer === 'approve' ? { 'aria-describedby': SENTENCE_ID } : {})}
          disabled={busy}
          onClick={() => {
            onConfirm();
          }}
        >
          {busy ? 'Sending' : copy.confirm}
        </button>{' '}
        <button
          className="secondary"
          type="button"
          data-testid="change-confirm-back"
          disabled={busy}
          onClick={() => {
            onBack();
          }}
        >
          {CONFIRM_WORDS.back}
        </button>
      </p>
    </section>
  );
}

export function DecisionControls({
  canApprove,
  canReject,
  busy,
  confirming,
  onChoose,
  onConfirm,
  onBack,
  confirmHeading,
  answerButton,
  changePrices,
}: DecisionControlsProps) {
  if (!canApprove && !canReject) {
    return (
      <section data-testid="change-no-answer" aria-labelledby="change-no-answer-heading">
        <h2 id="change-no-answer-heading">Answering this change</h2>
        <p>
          {DECISION_WORDS.notOffered}{' '}
          <Link className="in-text" href={ROUTES.support} data-testid="change-support">
            Fixora support can help
          </Link>
        </p>
      </section>
    );
  }
  // review note-7: a confirm state only for an answer the server still offers
  const open =
    confirming === 'approve' && canApprove
      ? 'approve'
      : confirming === 'reject' && canReject
        ? 'reject'
        : undefined;
  if (open !== undefined) {
    return (
      <ConfirmAnswer
        answer={open}
        busy={busy}
        onConfirm={onConfirm}
        onBack={onBack}
        {...(confirmHeading === undefined ? {} : { confirmHeading })}
        changePrices={changePrices}
      />
    );
  }
  return (
    <section data-testid="change-decision" aria-labelledby="change-decision-heading">
      <h2 id="change-decision-heading">Your answer to this change</h2>
      <p>
        {DECISION_WORDS.explain} <Placeholder status="not-for-release" />
      </p>
      {/* neither answer is put forward: both controls look the same and are the same size */}
      <p className="actions even">
        {canApprove ? (
          <button
            type="button"
            data-testid="change-approve"
            ref={answerButton?.('approve')}
            disabled={busy}
            onClick={() => {
              onChoose('approve');
            }}
          >
            {DECISION_WORDS.approve}
          </button>
        ) : null}{' '}
        {canReject ? (
          <button
            type="button"
            data-testid="change-reject"
            ref={answerButton?.('reject')}
            disabled={busy}
            onClick={() => {
              onChoose('reject');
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
  'canApprove' | 'canReject' | 'changePrices'
> {
  readonly view: ChangeView;
  /** FIX-HO-022: the loader's read of the waiting change's money; null while no change waits. */
  readonly changePrices: ChangePrices | null;
  readonly stale: boolean;
  /** The server recorded this reader's answer to the change still shown: it is not asked for again. */
  readonly answered: boolean;
  readonly onRetry: () => void;
  readonly scopeHref: string;
}

export function ChangeDetails(props: ChangeDetailsProps) {
  const { view, changePrices, stale, answered, onRetry, scopeHref, ...controls } = props;
  return (
    <>
      {/* the card still says that the change waits: not until the newest state is read */}
      {answered && !stale ? null : (
        <WorkStatusCard
          outcome={view.outcome}
          stale={stale}
          onRetry={onRetry}
          scopeHref={scopeHref}
        />
      )}
      {view.pending === null || changePrices === null ? (
        <p data-testid="change-none">{DECISION_WORDS.none}</p>
      ) : (
        <>
          <TheChange change={view.pending} changePrices={changePrices} />
          {answered ? null : (
            <DecisionControls
              {...controls}
              canApprove={view.canApprove}
              canReject={view.canReject}
              changePrices={changePrices}
            />
          )}
        </>
      )}
    </>
  );
}

/** What the server answered to the last send, in its own polite region (never the app-wide selectors). */
export type Notice =
  /** Review minor-3: each notice names the change it is about; it is shown only beside that change. */
  | { readonly kind: 'recorded'; readonly answer: Answer; readonly changeId: string }
  | { readonly kind: 'conflict'; readonly changeId: string }
  /** Review note-7: the confirm state closed because the change on the page changed. */
  | { readonly kind: 'confirm_closed'; readonly changeId: string }
  | undefined;

/**
 * Review minor-3: a notice about one change is not shown beside another. It stays while no change
 * is pending (the answered change is gone) or while the same change is shown.
 */
export function noticeFor(notice: Notice, pendingId: string | null): Notice {
  if (notice === undefined) return undefined;
  return pendingId === null || pendingId === notice.changeId ? notice : undefined;
}

export function DecisionNotice({
  notice,
  reads = { failed: false, running: false },
}: {
  readonly notice: Notice;
  readonly reads?: { readonly failed: boolean; readonly running: boolean };
}) {
  const since = useReadSince(notice, reads);
  return (
    <div aria-live="polite" data-testid="change-outcome-region">
      {notice?.kind === 'recorded' ? (
        <p data-testid="change-outcome" data-answer={notice.answer}>
          {DECISION_COPY.recorded[notice.answer]}
        </p>
      ) : null}
      {notice?.kind === 'conflict' ? (
        <p data-testid="change-conflict">{withNewest(DECISION_COPY.conflict, since)}</p>
      ) : null}
      {notice?.kind === 'confirm_closed' ? (
        <p data-testid="change-confirm-closed">{DECISION_COPY.confirmClosed}</p>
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
    <section
      data-testid="change-inactive"
      aria-labelledby="change-inactive-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="rules" />
      <h2 id="change-inactive-heading">No change to show</h2>
      <p>
        A change to the scope of work is shown here while a technician is assigned to your request.
        Your request page shows where things stand.
      </p>
      <p>
        <Link href={ROUTES.diagnoseRequest(requestId)} className="button">
          Go to your request
        </Link>
      </p>
    </section>
  );
}

export function ChangeNoWorkOrder() {
  return (
    <section
      data-testid="change-no-work-order"
      aria-labelledby="change-no-work-order-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="rules" />
      <h2 id="change-no-work-order-heading">Nothing to show yet</h2>
      <p data-testid="change-none">{DECISION_WORDS.none}</p>
    </section>
  );
}

export function ChangeUnreadable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section data-testid="change-unreadable" aria-labelledby="change-unreadable-heading">
      <h2 id="change-unreadable-heading">We could not show this change</h2>
      <p>Something went wrong while reading it, so nothing is shown.</p>
      <p className="actions">
        <TryAgain onRetry={onRetry} /> <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
