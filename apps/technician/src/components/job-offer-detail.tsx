'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { isOnline } from '../lib/connectivity';
import {
  type AssignmentView,
  type DetailOffer,
  type Settled,
  loadOffer,
  onCheckStep,
  onLoadStep,
  resolvesIntent,
  sendAccept,
  sendDecline,
  settleAccept,
  settleAcceptedRead,
  settleDecline,
  settleState,
  type StoredStep,
} from '../lib/offer-actions';
import { closedCopy, phaseOf } from '../lib/offers';
import { routeOfferResponse } from '../lib/offline-taps';
import { loadOwner, ownerAllows } from '../lib/owner';
import {
  type IntentStore,
  type OfferAction,
  type OwnerId,
  type PendingIntent,
  deviceIntentStore,
} from '../lib/pending-intents';
import { isReadRefusal } from '../lib/refusal';
import { ROUTES } from '../lib/routes';
import { isExpiredAnswer } from '../lib/use-load';
import { keptSend } from '../lib/kept-sends';
import { stillStored } from '../lib/shown-send';
import { whenHere } from '../lib/time';
import { OfferCard, windowText } from './job-offers';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { Sheet } from './sheet';
import { StateView } from './state-view';
import { useSendNotice } from './send-notice';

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
      /**
       * FIX-TECH-016 Part 2 (P2-6): Accept was tapped while the device said it was offline. Nothing
       * was sent and nothing is kept; the buttons stay for a tap once online.
       */
      readonly offline?: boolean;
      /** The count of offline refusals on this screen (review MINOR-2: a repeat is announced and focused again). */
      readonly seq?: number;
    }
  | { readonly phase: 'sending'; readonly offer: DetailOffer; readonly action: OfferAction }
  | {
      readonly phase: 'unconfirmed';
      /** The key of the send this screen shows: Check means that one, never another stored since. */
      readonly sendKey: string;
      readonly offer: DetailOffer;
      readonly action: OfferAction;
      /** Shown from a stored response on opening (review MAJOR-1): it does not take focus. */
      readonly initial?: boolean;
    }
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
    <section
      className="profile job-card"
      aria-labelledby="assignment-heading"
      data-testid="assignment"
    >
      <h3 id="assignment-heading">Your assignment</h3>
      <dl className="facts">
        <div className="fact" data-icon="clock">
          <dt>Assigned at</dt>
          <dd>
            <time dateTime={assignment.assignedAt}>{whenHere(assignment.assignedAt)}</time>
          </dd>
        </div>
        <div className="fact" data-icon="tools">
          <dt>Trade</dt>
          <dd data-testid="assignment-trade">{assignment.tradeCode}</dd>
        </div>
        <div className="fact" data-icon="pin">
          <dt>Area</dt>
          <dd data-testid="assignment-area">{assignment.postalCode ?? 'Area not stated'}</dd>
        </div>
        {assignment.windows.length > 0 ? (
          <div className="fact" data-icon="calendar">
            <dt>Homeowner is available</dt>
            <dd>
              <ul className="plain">
                {assignment.windows.map((w) => (
                  <li key={`${w.startsAt}|${w.endsAt}`} data-testid="assignment-window">
                    {windowText(w.startsAt, w.endsAt)}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
      </dl>
      <p className="notice" data-testid="assignment-note">
        This is all the server shows you of this job. Customer name, address and contact are not
        shown here. Set the visit time from My jobs.
      </p>
      <p>
        <Link href={ROUTES.jobs} data-testid="to-my-jobs">
          Go to My jobs
        </Link>
      </p>
    </section>
  );
}

/**
 * The settled result. It takes focus when it appears (the action buttons it replaces are gone) and is
 * announced through the page's persistent live region, not by being inserted with a role.
 */
function Result({
  kind,
  title,
  children,
  focusRef,
}: {
  readonly kind: string;
  readonly title: string;
  readonly children: ReactNode;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  return (
    <section
      className="state"
      data-state={kind}
      aria-labelledby="result-heading"
      tabIndex={-1}
      ref={focusRef}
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
  focusRef,
}: {
  readonly settled: Settled;
  readonly offer: DetailOffer | undefined;
  readonly reload: () => void;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  switch (settled.kind) {
    case 'accepted':
      return (
        <>
          <Result kind="accepted" title="Accepted. Fixora confirmed it." focusRef={focusRef}>
            <p>This job is assigned to you. Fixora has recorded your acceptance.</p>
          </Result>
          <Assignment assignment={settled.assignment} />
          {BACK}
        </>
      );
    case 'declined':
      return (
        <>
          <Result kind="declined" title="Declined. Fixora confirmed it." focusRef={focusRef}>
            <p>You declined this offer. It is closed for you.</p>
          </Result>
          {BACK}
        </>
      );
    case 'lost':
      return (
        <>
          <Result kind="lost" title="Another technician accepted first" focusRef={focusRef}>
            <p>
              This job went to someone else, so this offer is closed and you were not assigned.
              Nothing you did is pending.
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'withdrawn':
      return (
        <>
          <Result kind="withdrawn" title="This offer was withdrawn" focusRef={focusRef}>
            <p>
              Withdrawn. Fixora took this offer back — another technician may have accepted, or the
              request was closed. You were not assigned.
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'expired':
      return (
        <>
          <Result kind="expired" title="This offer has expired" focusRef={focusRef}>
            <p>The time to respond ran out, so nothing was accepted or declined.</p>
          </Result>
          {BACK}
        </>
      );
    case 'closed':
      return (
        <>
          <Result kind="closed" title="This offer is no longer open" focusRef={focusRef}>
            <p>{closedCopy(settled.state)}</p>
          </Result>
          {BACK}
        </>
      );
    case 'refused':
      return (
        <>
          <Result
            kind="refused"
            title="Fixora could not confirm you for this job"
            focusRef={focusRef}
          >
            <p>
              {settled.cause === 'unconfirmed'
                ? 'Nothing was accepted. Your eligibility could not be confirmed right now. Try again in a little while.'
                : 'Nothing was accepted. The check on your eligibility did not pass just now.'}
            </p>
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
          <Result kind="forbidden" title="This offer is not available to you" focusRef={focusRef}>
            {settled.unconfirmed === undefined ? (
              <p>
                {settled.read === true
                  ? 'Fixora is not showing you this offer.'
                  : 'The server did not allow this. Nothing was accepted or declined.'}
              </p>
            ) : (
              <p>
                Fixora is not showing you this offer any more, so we could not confirm your{' '}
                {settled.unconfirmed === 'accept' ? 'acceptance' : 'decline'}. Do not travel for it.
                Contact your company or Fixora.
              </p>
            )}
          </Result>
          {BACK}
        </>
      );
    case 'conflict':
      return (
        <>
          <Result kind="conflict" title="This offer changed" focusRef={focusRef}>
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

const SETTLED_TITLES: Readonly<Record<string, string>> = Object.freeze({
  accepted: 'Accepted. Fixora confirmed it.',
  declined: 'Declined. Fixora confirmed it.',
  lost: 'Another technician accepted first',
  withdrawn: 'This offer was withdrawn',
  expired: 'This offer has expired',
  closed: 'This offer is no longer open',
  refused: 'Fixora could not confirm you for this job',
  forbidden: 'This offer is not available to you',
  conflict: 'This offer changed',
  failed: 'Fixora could not answer. See the message on the page.',
});

/** What the persistent live region says for a state; empty while nothing has changed yet. */
/** FIX-TECH-016 Part 2: the Part 1 wording of an accept refused offline (findings, D-9). */
const OFFLINE_TITLE = 'This device is offline, so the job was not accepted';
const OFFLINE_BODY =
  'Nothing was sent and nothing is kept on this device. Accepting needs a connection to Fixora: accept the job when you are back online.';

export function announcementOf(detail: Detail): string {
  switch (detail.phase) {
    case 'sending':
      return detail.action === 'accept'
        ? 'Sending your acceptance. It is not confirmed yet.'
        : 'Sending your decline. It is not confirmed yet.';
    case 'unconfirmed':
      return detail.action === 'accept'
        ? 'We could not confirm your acceptance. It is not final.'
        : 'We could not confirm your decline. It is not final.';
    case 'settled':
      return Object.hasOwn(SETTLED_TITLES, detail.settled.kind)
        ? (SETTLED_TITLES[detail.settled.kind] ?? '')
        : '';
    case 'ready':
      if (detail.offline === true)
        return `${OFFLINE_TITLE}. Nothing was sent.${(detail.seq ?? 1) % 2 === 0 ? '\u00a0' : ''}`;
      return detail.confirmingDecline
        ? 'Decline this offer? Declining is final for this offer.'
        : '';
    default:
      return '';
  }
}

/** The key whose change moves focus to the new state; empty when the state takes none. */
export function focusKeyOf(detail: Detail): string {
  if (!takesFocus(detail)) return '';
  return `${detail.phase}:${
    detail.phase === 'settled'
      ? detail.settled.kind
      : detail.phase === 'ready' && detail.offline === true
        ? `offline:${String(detail.seq ?? 1)}`
        : ''
  }`;
}

/** Whether a state replaced the action buttons and so should take focus. */
export function takesFocus(detail: Detail): boolean {
  if (detail.phase === 'unconfirmed') return detail.initial !== true;
  return (
    detail.phase === 'sending' ||
    detail.phase === 'settled' ||
    (detail.phase === 'ready' && (detail.confirmingDecline || detail.offline === true))
  );
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** The presentational body of the detail screen (static-markup testable). */
export function DetailBody(props: {
  readonly detail: Detail;
  readonly nowMs: number;
  readonly handlers: DetailHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  // the live region is mounted from the first render and only its text changes, so it is announced
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="live-region"
        style={VISUALLY_HIDDEN}
      >
        {announcementOf(props.detail)}
      </div>
      <DetailContent {...props} />
    </>
  );
}

function DetailContent({
  detail,
  nowMs,
  handlers,
  focusRef,
}: {
  readonly detail: Detail;
  readonly nowMs: number;
  readonly handlers: DetailHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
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
    return (
      <SettledView
        settled={detail.settled}
        offer={detail.offer}
        reload={handlers.reload}
        focusRef={focusRef}
      />
    );
  }
  const { offer } = detail;
  const sending = detail.phase === 'sending';
  const open = phaseOf(offer, nowMs) === 'open';
  return (
    <>
      {BACK}
      <div className="split">
        <OfferCard offer={offer} nowMs={nowMs} />
        <div>
          {sending ? (
            <section className="state" data-state="sending" tabIndex={-1} ref={focusRef}>
              <h2>
                {detail.action === 'accept' ? 'Sending your acceptance' : 'Sending your decline'}
              </h2>
              <p>It is not confirmed yet. Wait for Fixora to answer.</p>
            </section>
          ) : null}
          {detail.phase === 'unconfirmed' ? (
            <section className="state" data-state="unconfirmed" tabIndex={-1} ref={focusRef}>
              <h2>
                {detail.action === 'accept'
                  ? 'We could not confirm your acceptance'
                  : 'We could not confirm your decline'}
              </h2>
              <p>
                It is not final. Fixora may or may not have received it. Check with Fixora to find
                out; this cannot create a second{' '}
                {detail.action === 'accept' ? 'assignment' : 'response'}.
              </p>
              <p>
                <button type="button" onClick={handlers.check}>
                  Check with Fixora
                </button>
              </p>
            </section>
          ) : null}
          {detail.phase === 'ready' && detail.offline === true ? (
            <section
              className="state"
              data-state="accept_offline"
              tabIndex={-1}
              ref={focusRef}
              data-testid="offline-refusal"
            >
              <h2>{OFFLINE_TITLE}</h2>
              <p>{OFFLINE_BODY}</p>
            </section>
          ) : null}
          {detail.phase === 'ready' && detail.blocked === true ? (
            <p className="notice" data-testid="intent-blocked">
              Another response to this offer has not been confirmed yet on this device. Reload the
              page to check it.
            </p>
          ) : null}
          {detail.phase === 'ready' && open ? (
            detail.confirmingDecline ? (
              <Sheet
                state="confirm_decline"
                titleId="confirm-heading"
                title="Decline this offer?"
                onDismiss={handlers.keepOffer}
                focusRef={focusRef}
              >
                <p>Declining is final for this offer. No reason is asked for.</p>
                <p className="stacked">
                  <button type="button" onClick={handlers.confirmDecline}>
                    Confirm decline
                  </button>
                  <button type="button" className="quiet" onClick={handlers.keepOffer}>
                    Keep the offer
                  </button>
                </p>
              </Sheet>
            ) : (
              <>
                <p className="footnote">
                  The job is yours once Fixora confirms your answer. You then set your arrival time
                  from My jobs, inside the homeowner's times.
                </p>
                <p className="stacked" data-testid="offer-actions">
                  <button type="button" onClick={handlers.accept} data-testid="accept">
                    Accept this job
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={handlers.decline}
                    data-testid="decline"
                  >
                    Decline
                  </button>
                </p>
              </>
            )
          ) : null}
          {detail.phase === 'ready' && !open ? (
            <p className="notice" data-testid="not-open">
              This offer is not open any more, so it cannot be accepted or declined. Fixora will
              confirm its state when you reload.
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}

/**
 * FIX-TECH-OWNER-BIND: the stored response the opened offer is reconciled with, and the step it means:
 * only the signed-in person's (another person's, or one with no owner, is never shown and is
 * deleted; with no owner known there is none). Nothing here sends.
 */
export function loadedStep(
  store: IntentStore,
  offer: Pick<DetailOffer, 'id' | 'state'>,
  ownerId: OwnerId,
): { readonly stored: PendingIntent | undefined; readonly step: StoredStep } {
  const stored = store.get(offer.id, ownerId);
  return { stored, step: onLoadStep(stored, offer.state) };
}

/** FIX-TECH-019 Part 2 D-4: what the offer screen holds unsent: the decline confirmation open. */
export function unsentStage(detail: Detail): AbandonStage | undefined {
  return detail.phase === 'ready' && detail.confirmingDecline ? 'confirm_open' : undefined;
}

/** The offer detail: read on load, answer through the server, reconcile a stored intent (plan D6). */
export function JobOfferDetailScreen({ offerId }: { readonly offerId: string }) {
  const { api, session, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const [detail, setDetail] = useState<Detail>({ phase: 'loading' });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [store] = useState<IntentStore>(() => deviceIntentStore());
  const live = useRef(true);
  const sendingRef = useRef(false);
  /** "Check with Fixora" is reading the offer: a second tap asks nothing, so no older answer lands late. */
  const checkingRef = useRef(false);
  const offerRef = useRef<DetailOffer | undefined>(undefined);
  /** FIX-TECH-OWNER-BIND: the signed-in person as the server names them; the owner of the stored response. */
  const ownerRef = useRef<string | undefined>(undefined);
  /** FIX-TECH-016 review MINOR-2: refusals counted, so a repeated one is announced and focused again. */
  const refusalsRef = useRef(0);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  const [attempt, setAttempt] = useState(0);
  const route = '/offers/[offerId]';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  useHoldsUnsent(route, unsentStage(detail));

  const show = useCallback((next: Detail) => {
    if (live.current) setDetail(next);
  }, []);

  /** Sends one stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (offer: DetailOffer, action: OfferAction, intent: PendingIntent) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      try {
        // review MINOR-1: the person signed in is read again right before the stored key goes out;
        // anyone else (or no answer) and nothing is sent
        const gate = await ownerAllows(
          api,
          bound,
          intent.ownerId,
          createCorrelation().correlationId,
          {
            failed: (failure) => {
              show({
                phase: 'error',
                state: classifyFailure(failure),
                reference: failure.correlationId,
              });
            },
            other: (ownerId) => {
              ownerRef.current = ownerId;
              show({ phase: 'loading' });
              setAttempt((n) => n + 1);
            },
          },
          keptSend(
            () => store.standing(intent.ownerId, intent.idempotencyKey),
            (why) => {
              say(why);
              show({ phase: 'loading' });
              setAttempt((n) => n + 1);
            },
          ),
        );
        if (gate === undefined) return;
        clearNotice();
        show({ phase: 'sending', offer, action });
        let settled =
          action === 'accept'
            ? settleAccept(await sendAccept(api, gate.session, offer.id, intent))
            : settleDecline(await sendDecline(api, gate.session, offer.id, intent));
        // G-OWNER-BIND-1: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        if (settled.kind === 'reread') {
          // a conflict: the server's state of the offer decides what is said, never a guess
          const again = await loadOffer(api, offer.id, createCorrelation().correlationId);
          if (!again.ok) settled = { kind: 'conflict' };
          else if (again.data.state === 'ACCEPTED') {
            // accepted: read exactly as the load path does (the assignment, or the plain state)
            settled = await settleAcceptedRead(api, again.data, createCorrelation().correlationId);
          } else settled = settleState(again.data.state);
          if (again.ok && settled.kind !== 'conflict') offerRef.current = again.data;
        }
        // G-CMD-RETRY-PERSON-1: the person may have changed during the re-read: nothing is applied
        if (!gate.current()) return;
        if (resolvesIntent(settled))
          store.resolve(offer.id, ownerRef.current, intent.idempotencyKey);
        if (settled.kind === 'accepted') {
          reporter.report({ kind: 'funnel', name: 'job_offer_accept_confirmed', route });
        } else if (settled.kind === 'declined') {
          reporter.report({ kind: 'funnel', name: 'job_offer_decline_confirmed', route });
        }
        if (settled.kind === 'unconfirmed')
          show({ phase: 'unconfirmed', sendKey: intent.idempotencyKey, offer, action });
        else show({ phase: 'settled', offer, settled });
      } finally {
        sendingRef.current = false;
      }
    },
    [api, bound, reporter, show, store, say, clearNotice],
  );

  // first load: read the offer, then reconcile a stored intent against it (D6.4)
  useEffect(() => {
    live.current = true;
    // read through a function: `live` changes while a read is awaited, which narrowing cannot see
    // and `live` is shared by every attempt: an earlier attempt's late answer is not this one's
    let mine = true;
    const isLive = (): boolean => mine && live.current;
    const { correlationId } = createCorrelation();
    void (async () => {
      const answer = await session.withRenewal(
        () => loadOffer(api, offerId, correlationId),
        isExpiredAnswer,
      );
      if (!isLive()) return;
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        if (state !== 'forbidden') {
          show({ phase: 'error', state, reference: answer.failure.correlationId });
          return;
        }
        // a refused read is the offer being unavailable to this person, said once and plainly, with
        // their own response of which the outcome is not known, if this device keeps one
        const reader = await session.withRenewal(
          () => loadOwner(api, correlationId),
          isExpiredAnswer,
        );
        if (!isLive()) return;
        const kept = reader.ok ? store.get(offerId, reader.data) : undefined;
        show({
          phase: 'settled',
          offer: undefined,
          settled: {
            kind: 'forbidden',
            read: true,
            ...(kept === undefined ? {} : { unconfirmed: kept.action }),
          },
        });
        return;
      }
      // FIX-TECH-OWNER-BIND: only the signed-in person's stored response is shown or sent; without
      // the server's word on who that is, the screen shows the error and nothing stored
      const owner = await session.withRenewal(() => loadOwner(api, correlationId), isExpiredAnswer);
      if (!isLive()) return;
      if (!owner.ok) {
        const state = classifyFailure(owner.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show({ phase: 'error', state, reference: owner.failure.correlationId });
        return;
      }
      ownerRef.current = owner.data;
      const offer = answer.data;
      offerRef.current = offer;
      reporter.report({ kind: 'funnel', name: 'job_offer_opened', route });
      setNowMs(Date.now());
      // FIX-TECH-016 Part 2 review MAJOR-1: a stored response is never sent by itself; only the
      // person's "Check with Fixora" sends it, after the offer is read again
      const { stored, step } = loadedStep(store, offer, owner.data);
      if (step.kind === 'unconfirmed' && stored !== undefined) {
        show({
          phase: 'unconfirmed',
          sendKey: stored.idempotencyKey,
          offer,
          action: stored.action,
          initial: true,
        });
        return;
      }
      // only the response that was read: one begun since, in another tab, is not what the server settled
      const settle = (): void => {
        if (stored === undefined) return;
        store.resolve(offer.id, owner.data, stored.idempotencyKey);
        clearNotice(); // "could not confirm" said of it is over: the offer as read says what came of it
      };
      if (step.kind === 'confirm_declined') {
        settle();
        show({ phase: 'settled', offer, settled: { kind: 'declined' } });
        return;
      }
      if (step.kind === 'confirm_accepted' || step.kind === 'clear') {
        settle();
      }
      if (offer.state === 'OFFERED') {
        show({ phase: 'ready', offer, confirmingDecline: false });
      } else if (offer.state === 'ACCEPTED') {
        // accepted already (this tab's earlier answer or the person's other device): the assignment
        // as the server reveals it, or the plain state when it cannot be read
        const settled = await settleAcceptedRead(api, offer, correlationId);
        if (isLive()) show({ phase: 'settled', offer, settled });
      } else {
        show({ phase: 'settled', offer, settled: settleState(offer.state) });
      }
    })();
    return () => {
      mine = false;
      live.current = false;
    };
  }, [api, session, reporter, offerId, attempt, run, show, store, clearNotice]);

  // the countdown ticks on the device clock (display only); the server decides on every action
  useEffect(() => {
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => {
      clearInterval(tick);
    };
  }, []);

  // the buttons that had focus are gone once a state replaces them: focus moves to the new state
  const focusKey = focusKeyOf(detail);
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  // the dialog closed without an answer: the focus goes back to the button that opened it
  const asking = detail.phase === 'ready' && detail.confirmingDecline;
  const wasAsking = useRef(false);
  useEffect(() => {
    if (wasAsking.current && !asking) {
      document.querySelector<HTMLElement>('[data-testid="decline"]')?.focus();
    }
    wasAsking.current = asking;
  }, [asking]);

  const start = useCallback(
    (action: OfferAction) => {
      const offer = offerRef.current;
      if (offer === undefined || sendingRef.current) return;
      // FIX-TECH-016 Part 2 (P2-6): accepting is on the never-queue list; offline it is refused
      // before anything is stored or sent
      if (routeOfferResponse(action, isOnline()) === 'refuse_offline') {
        refusalsRef.current += 1;
        show({
          phase: 'ready',
          offer,
          confirmingDecline: false,
          offline: true,
          seq: refusalsRef.current,
        });
        return;
      }
      const intent = store.begin(offer.id, ownerRef.current, action);
      if (intent === undefined) {
        // the device cannot say whether an answer is kept: nothing is begun, and that is what is said
        const unchecked = !store.canRead();
        if (unchecked) say('unchecked');
        show({
          phase: 'ready',
          offer,
          confirmingDecline: false,
          ...(unchecked ? {} : { blocked: true }),
        });
        return;
      }
      void run(offer, action, intent);
    },
    [run, say, show, store],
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
    // "Check with Fixora": the offer is read again first; the stored response is sent with the SAME
    // key only if the server still offers it (review MAJOR-1), else the server's state is shown
    check: () => {
      if (checkingRef.current) return;
      const offer = offerRef.current;
      const shownKey = detail.phase === 'unconfirmed' ? detail.sendKey : undefined;
      const stored =
        offer === undefined
          ? undefined
          : stillStored(store.peek(offer.id, ownerRef.current), shownKey);
      if (offer === undefined || stored === undefined || sendingRef.current) {
        if (offer !== undefined && shownKey !== undefined && stored === undefined) say('elsewhere');
        setAttempt((n) => n + 1);
        return;
      }
      checkingRef.current = true;
      // at the tap: a "Forget it" that comes while the offer is read again still counts
      store.takeBack(stored.ownerId, stored.idempotencyKey);
      void (async () => {
        const again = await loadOffer(api, offer.id, createCorrelation().correlationId);
        // G-CMD-RETRY-PERSON-1: the person may have changed during the read: nothing more is done
        if (!bound.current()) return;
        if (!again.ok) {
          if (isReadRefusal(classifyFailure(again.failure))) {
            // the offer is not shown to this person any more: nothing of it stays on the page. The
            // stored response is kept: whether it was received is not known
            offerRef.current = undefined;
            show({
              phase: 'settled',
              offer: undefined,
              settled: { kind: 'forbidden', read: true, unconfirmed: stored.action },
            });
            return;
          }
          // nothing was sent; the stored response stays for the next tap
          show({
            phase: 'unconfirmed',
            sendKey: stored.idempotencyKey,
            offer,
            action: stored.action,
          });
          return;
        }
        offerRef.current = again.data;
        const step = onCheckStep(stored, again.data.state);
        if (step.kind === 'send') {
          await run(again.data, stored.action, stored);
          return;
        }
        store.resolve(offer.id, ownerRef.current, stored.idempotencyKey);
        clearNotice();
        if (step.kind === 'confirm_declined') {
          show({ phase: 'settled', offer: again.data, settled: { kind: 'declined' } });
        } else if (step.kind === 'confirm_accepted') {
          show({
            phase: 'settled',
            offer: again.data,
            settled: await settleAcceptedRead(api, again.data, createCorrelation().correlationId),
          });
        } else if (again.data.state === 'OFFERED') {
          show({ phase: 'ready', offer: again.data, confirmingDecline: false });
        } else {
          show({ phase: 'settled', offer: again.data, settled: settleState(again.data.state) });
        }
      })().finally(() => {
        checkingRef.current = false;
      });
    },
    reload: () => {
      show({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return (
    <>
      {sendNotice}
      <DetailBody detail={detail} nowMs={nowMs} handlers={handlers} focusRef={focusRef} />
    </>
  );
}
