'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import {
  type AssignmentView,
  type DetailOffer,
  type Settled,
  loadAssignment,
  loadOffer,
  reconcile,
  resolvesIntent,
  sendAccept,
  sendDecline,
  settleAccept,
  settleDecline,
  settleState,
} from '../lib/offer-actions';
import { CLOSED_COPY, CLOSED_FALLBACK, phaseOf } from '../lib/offers';
import { type IntentStore, type OfferAction, deviceIntentStore } from '../lib/pending-intents';
import { ROUTES } from '../lib/routes';
import { isExpiredAnswer } from '../lib/use-load';
import { OfferCard, when } from './job-offers';
import { StateView } from './state-view';

/** The detail screen's whole state: a function of what the server said, plus what is in flight. */
export type Detail =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | {
      readonly phase: 'ready';
      readonly offer: DetailOffer;
      readonly confirmingDecline: boolean;
      /** A refusal to start (another response of this offer is still unresolved on this device). */
      readonly blocked?: boolean;
    }
  | { readonly phase: 'sending'; readonly offer: DetailOffer; readonly action: OfferAction }
  | { readonly phase: 'unconfirmed'; readonly offer: DetailOffer; readonly action: OfferAction }
  | {
      readonly phase: 'settled';
      readonly offer: DetailOffer | undefined;
      readonly settled: Settled;
    };

export interface DetailHandlers {
  readonly accept: () => void;
  readonly decline: () => void;
  readonly confirmDecline: () => void;
  readonly keepOffer: () => void;
  readonly check: () => void;
  readonly reload: () => void;
}

const BACK = (
  <p>
    <Link href={ROUTES.offers} data-testid="back-to-offers">
      Back to job offers
    </Link>
  </p>
);

function Assignment({ assignment }: { readonly assignment: AssignmentView }) {
  return (
    <section className="profile" aria-labelledby="assignment-heading" data-testid="assignment">
      <h3 id="assignment-heading">Your assignment</h3>
      <dl>
        <dt>Assigned at</dt>
        <dd>
          <time dateTime={assignment.assignedAt}>{when(assignment.assignedAt)}</time>
        </dd>
        <dt>Trade</dt>
        <dd data-testid="assignment-trade">{assignment.tradeCode}</dd>
        <dt>Area</dt>
        <dd data-testid="assignment-area">{assignment.postalCode ?? 'Area not stated'}</dd>
        {assignment.windows.length > 0 ? (
          <>
            <dt>Homeowner is available</dt>
            <dd>
              <ul className="plain">
                {assignment.windows.map((w) => (
                  <li key={`${w.startsAt}|${w.endsAt}`} data-testid="assignment-window">
                    {when(w.startsAt)} to {when(w.endsAt)}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
      </dl>
      <p className="notice" data-testid="assignment-note">
        This is all the server shows you of this job. Customer name, address and contact are not
        shown here. This screen has no action to schedule, cancel or change the job.
      </p>
    </section>
  );
}

function Result({
  kind,
  title,
  children,
  alert = false,
}: {
  readonly kind: string;
  readonly title: string;
  readonly children: ReactNode;
  readonly alert?: boolean;
}) {
  return (
    <section
      className="state"
      data-state={kind}
      role={alert ? 'alert' : 'status'}
      aria-labelledby="result-heading"
    >
      <h2 id="result-heading">{title}</h2>
      {children}
    </section>
  );
}

/** The settled states, each in its own words: a conflict is a conflict, never merged into another. */
function SettledView({
  settled,
  offer,
  reload,
}: {
  readonly settled: Settled;
  readonly offer: DetailOffer | undefined;
  readonly reload: () => void;
}) {
  switch (settled.kind) {
    case 'accepted':
      return (
        <>
          <Result kind="accepted" title="Accepted. Fixora confirmed it.">
            <p>This job is assigned to you. Fixora has recorded your acceptance.</p>
          </Result>
          <Assignment assignment={settled.assignment} />
          {BACK}
        </>
      );
    case 'declined':
      return (
        <>
          <Result kind="declined" title="Declined. Fixora confirmed it.">
            <p>You declined this offer. It is closed for you.</p>
          </Result>
          {BACK}
        </>
      );
    case 'lost':
      return (
        <>
          <Result kind="lost" title="Another technician accepted first" alert>
            <p>
              This job went to someone else, so this offer is closed and you were not assigned.
              Nothing you did is pending.
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'expired':
      return (
        <>
          <Result kind="expired" title="This offer has expired" alert>
            <p>The time to respond ran out, so nothing was accepted or declined.</p>
          </Result>
          {BACK}
        </>
      );
    case 'closed':
      return (
        <>
          <Result kind="closed" title="This offer is no longer open" alert>
            <p>{CLOSED_COPY[settled.state] ?? CLOSED_FALLBACK}</p>
          </Result>
          {BACK}
        </>
      );
    case 'refused':
      return (
        <>
          <Result kind="refused" title="Fixora could not confirm you for this job" alert>
            <p>Nothing was accepted. The check on your eligibility did not pass just now.</p>
            <p>
              Support reference: <code data-testid="support-reference">{settled.reference}</code>
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'forbidden':
      return (
        <>
          <Result kind="forbidden" title="This offer is not available to you" alert>
            <p>The server did not allow this. Nothing was accepted or declined.</p>
          </Result>
          {BACK}
        </>
      );
    case 'conflict':
      return (
        <>
          <Result kind="conflict" title="This offer changed" alert>
            <p>
              The server refused your response because the offer changed. Nothing was accepted. See
              the current state in your job offers.
            </p>
            {offer === undefined ? null : (
              <p>
                <button type="button" onClick={reload}>
                  Reload this offer
                </button>
              </p>
            )}
          </Result>
          {BACK}
        </>
      );
    case 'failed':
      return (
        <>
          <StateView
            state={settled.state as ClientState}
            reference={settled.reference}
            onRetry={reload}
            alwaysRetry
          />
          {BACK}
        </>
      );
    default:
      return null;
  }
}

/** The presentational body of the detail screen (static-markup testable). */
export function DetailBody({
  detail,
  nowMs,
  handlers,
}: {
  readonly detail: Detail;
  readonly nowMs: number;
  readonly handlers: DetailHandlers;
}) {
  if (detail.phase === 'loading') return <StateView state="loading" />;
  if (detail.phase === 'error') {
    return (
      <>
        <StateView
          state={detail.state}
          reference={detail.reference}
          onRetry={handlers.reload}
          alwaysRetry
        />
        {BACK}
      </>
    );
  }
  if (detail.phase === 'settled') {
    return <SettledView settled={detail.settled} offer={detail.offer} reload={handlers.reload} />;
  }
  const { offer } = detail;
  const sending = detail.phase === 'sending';
  const open = phaseOf(offer, nowMs) === 'open';
  return (
    <>
      {BACK}
      <OfferCard offer={offer} nowMs={nowMs} />
      {sending ? (
        <section className="state" data-state="sending" role="status" aria-live="polite">
          <h2>{detail.action === 'accept' ? 'Sending your acceptance' : 'Sending your decline'}</h2>
          <p>It is not confirmed yet. Wait for Fixora to answer.</p>
        </section>
      ) : null}
      {detail.phase === 'unconfirmed' ? (
        <section className="state" data-state="unconfirmed" role="alert">
          <h2>
            {detail.action === 'accept'
              ? 'We could not confirm your acceptance'
              : 'We could not confirm your decline'}
          </h2>
          <p>
            It is not final. Fixora may or may not have received it. Check with Fixora to find out;
            this cannot create a second {detail.action === 'accept' ? 'assignment' : 'response'}.
          </p>
          <p>
            <button type="button" onClick={handlers.check}>
              Check with Fixora
            </button>
          </p>
        </section>
      ) : null}
      {detail.phase === 'ready' && detail.blocked === true ? (
        <p className="notice" role="status" data-testid="intent-blocked">
          Another response to this offer has not been confirmed yet on this device. Reload the page
          to check it.
        </p>
      ) : null}
      {detail.phase === 'ready' && open ? (
        detail.confirmingDecline ? (
          <section
            className="state"
            data-state="confirm_decline"
            role="group"
            aria-labelledby="confirm-heading"
          >
            <h2 id="confirm-heading">Decline this offer?</h2>
            <p>Declining is final for this offer. No reason is asked for.</p>
            <p>
              <button type="button" onClick={handlers.confirmDecline}>
                Confirm decline
              </button>{' '}
              <button type="button" onClick={handlers.keepOffer}>
                Keep the offer
              </button>
            </p>
          </section>
        ) : (
          <p data-testid="offer-actions">
            <button type="button" onClick={handlers.accept} data-testid="accept">
              Accept this job
            </button>{' '}
            <button type="button" onClick={handlers.decline} data-testid="decline">
              Decline
            </button>
          </p>
        )
      ) : null}
      {detail.phase === 'ready' && !open ? (
        <p className="notice" data-testid="not-open">
          This offer is not open any more, so it cannot be accepted or declined. Fixora will confirm
          its state when you reload.
        </p>
      ) : null}
    </>
  );
}

/** The offer detail: read on load, answer through the server, reconcile a stored intent (plan D6). */
export function JobOfferDetailScreen({ offerId }: { readonly offerId: string }) {
  const { api, session, reporter } = useServices();
  const [detail, setDetail] = useState<Detail>({ phase: 'loading' });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [store] = useState<IntentStore>(() => deviceIntentStore());
  const live = useRef(true);
  const sendingRef = useRef(false);
  const offerRef = useRef<DetailOffer | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const route = '/offers/[offerId]';

  const show = useCallback((next: Detail) => {
    if (live.current) setDetail(next);
  }, []);

  /** Sends one stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (
      offer: DetailOffer,
      action: OfferAction,
      intent: { idempotencyKey: string; correlationId: string },
    ) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      show({ phase: 'sending', offer, action });
      try {
        let settled =
          action === 'accept'
            ? settleAccept(await sendAccept(api, session, offer.id, intent))
            : settleDecline(await sendDecline(api, session, offer.id, intent));
        if (settled.kind === 'reread') {
          // a conflict: the server's state of the offer decides what is said, never a guess
          const again = await loadOffer(api, offer.id, createCorrelation().correlationId);
          settled = again.ok ? settleState(again.data.state) : { kind: 'conflict' };
          if (again.ok && settled.kind !== 'conflict') offerRef.current = again.data;
        }
        if (resolvesIntent(settled)) store.resolve(offer.id);
        if (settled.kind === 'accepted') {
          reporter.report({ kind: 'funnel', name: 'job_offer_accept_confirmed', route });
        } else if (settled.kind === 'declined') {
          reporter.report({ kind: 'funnel', name: 'job_offer_decline_confirmed', route });
        }
        if (settled.kind === 'unconfirmed') show({ phase: 'unconfirmed', offer, action });
        else show({ phase: 'settled', offer, settled });
      } finally {
        sendingRef.current = false;
      }
    },
    [api, session, reporter, show, store],
  );

  // first load: read the offer, then reconcile a stored intent against it (D6.4)
  useEffect(() => {
    live.current = true;
    const { correlationId } = createCorrelation();
    void (async () => {
      const answer = await session.withRenewal(
        () => loadOffer(api, offerId, correlationId),
        isExpiredAnswer,
      );
      if (!live.current) return;
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        // a refused read is the offer being unavailable to this person, said once and plainly
        show(
          state === 'forbidden'
            ? { phase: 'settled', offer: undefined, settled: { kind: 'forbidden' } }
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      const offer = answer.data;
      offerRef.current = offer;
      reporter.report({ kind: 'funnel', name: 'job_offer_opened', route });
      setNowMs(Date.now());
      const stored = store.get(offer.id);
      const decision = reconcile(stored, offer.state);
      if (decision === 'resend' && stored !== undefined) {
        await run(offer, stored.action, stored);
        return;
      }
      if (decision === 'confirm_declined') {
        store.resolve(offer.id);
        show({ phase: 'settled', offer, settled: { kind: 'declined' } });
        return;
      }
      if (decision === 'clear') store.resolve(offer.id);
      if (offer.state === 'OFFERED') {
        show({ phase: 'ready', offer, confirmingDecline: false });
      } else if (offer.state === 'ACCEPTED') {
        // accepted already (this tab's earlier answer or the person's other device): the assignment
        // as the server reveals it, or the plain state when it cannot be read
        const assignment = await loadAssignment(api, offer.requestId, correlationId);
        show({
          phase: 'settled',
          offer,
          settled: assignment.ok
            ? { kind: 'accepted', assignment: assignment.data }
            : { kind: 'closed', state: 'ACCEPTED' },
        });
      } else {
        show({ phase: 'settled', offer, settled: settleState(offer.state) });
      }
    })();
    return () => {
      live.current = false;
    };
  }, [api, session, reporter, offerId, attempt, run, show, store]);

  // the countdown ticks on the device clock (display only); the server decides on every action
  useEffect(() => {
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => {
      clearInterval(tick);
    };
  }, []);

  const start = useCallback(
    (action: OfferAction) => {
      const offer = offerRef.current;
      if (offer === undefined || sendingRef.current) return;
      const intent = store.begin(offer.id, action);
      if (intent === undefined) {
        show({ phase: 'ready', offer, confirmingDecline: false, blocked: true });
        return;
      }
      void run(offer, action, intent);
    },
    [run, show, store],
  );

  const handlers: DetailHandlers = {
    accept: () => {
      start('accept');
    },
    decline: () => {
      const offer = offerRef.current;
      if (offer !== undefined) show({ phase: 'ready', offer, confirmingDecline: true });
    },
    confirmDecline: () => {
      start('decline');
    },
    keepOffer: () => {
      const offer = offerRef.current;
      if (offer !== undefined) show({ phase: 'ready', offer, confirmingDecline: false });
    },
    // "Check with Fixora": the same stored key, so the server returns the prior result
    check: () => {
      const offer = offerRef.current;
      const stored = offer === undefined ? undefined : store.get(offer.id);
      if (offer !== undefined && stored !== undefined) void run(offer, stored.action, stored);
      else setAttempt((n) => n + 1);
    },
    reload: () => {
      show({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return <DetailBody detail={detail} nowMs={nowMs} handlers={handlers} />;
}
