'use client';

import { isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import {
  type CommandResult,
  type Target,
  type Unsettled,
  attemptAuthorize,
  attemptCreate,
  attemptEntry,
  attemptRaise,
  createOpenTries,
  createdTarget,
  hasMoved,
  stillUnsettled,
} from '../../lib/payment/commands';
import {
  type EntryResult,
  entryOfferFor,
  fallbackKindFor,
  isMethodReference,
  readEntryAnswer,
} from '../../lib/payment/entry';
import { usePaymentFunnel } from '../../lib/payment/funnel';
import { loadedAsPaymentPage } from '../../lib/payment/document';
import { loadServicePayment } from '../../lib/payment/load';
import { addressWithoutReturn, isProviderReturn } from '../../lib/payment/provider-return';
import {
  besideOwed,
  isAnswered,
  isHoldRanOut,
  mayHoldHaveRunOut,
  isToAuthorize,
  nextStep,
  noCardWhy,
  offerOf,
  paymentWordingShown,
  refreshDelay,
} from '../../lib/payment/status';
import { useReadSince } from '../../lib/property-dashboard/read-since';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import { EntryUnavailable, type OpenEntry, PaymentEntry } from './payment-entry';
import {
  ChargeDifferenceSection,
  DraftWording,
  HoldRaiseSection,
  type Notice,
  NoticeView,
  RereadingNote,
  NoCardSection,
  OfferSection,
  PaymentInactive,
  PastPaymentSection,
  StaleNote,
  UnfinishedChargeSection,
  PaymentNoWorkOrder,
  PaymentNotOffered,
  PaymentUnreadable,
  ScopeSection,
  StatusSection,
  StepUp,
} from './payment-view';

type EntryPurpose = 'first_hold' | 'new_hold';

/**
 * `/service/[requestId]/payment` (FIX-HO-013): what the request's creator authorizes and the payment
 * status Fixora's server confirms. The status is read, never inferred: the authorization's 202 is
 * "asked the card provider", and a return from the provider's page only makes the page read again
 * (D-7). One send per intent (D-8), nothing sent offline (D-12), a stale sign-in asks for a new one
 * and the person sends again (D-9). Polled while the payment can move (D-11). Part 2 (P2-2): card
 * entry is opened only with the server's own entry for the payment; the development fixture stands
 * in only where the server says no provider is configured.
 */
function PaymentScreen({ requestId }: { readonly requestId: string }) {
  const { api, settings } = useServices();
  const status = useSessionStatus();
  const { state, retry, reread, reading } = useRevalidatingLoad(
    (correlationId, signal) => loadServicePayment(api, requestId, correlationId, signal),
    `service-payment:${requestId}`,
  );
  // after a refusal as out of date the buttons stay off until the new read is in (G-COM-005-33)
  const commands = useCommandBook(reread);
  const opened = usePaymentFunnel();
  const sending = useRef(false);
  const [tries] = useState(createOpenTries);
  const [busy, setBusy] = useState(false);
  // D-7: a return from the provider's page is announced from the first render (no result is read)
  const [notice, setNotice] = useState<Notice>(() =>
    typeof window !== 'undefined' && isProviderReturn(window.location.search)
      ? { kind: 'returned' }
      : undefined,
  );
  const [unsettled, setUnsettled] = useState<Unsettled | undefined>(undefined);
  // the payment the card entry is open for (in memory only)
  const [entering, setEntering] = useState<
    | {
        readonly target: Target;
        readonly entry: OpenEntry;
        /** What the entered card is for: the first hold, or a new one in its place (G-HO-013-H5-1). */
        readonly purpose: EntryPurpose;
      }
    | undefined
  >(undefined);
  // Part 2 (P2-6): card entry asked for a recent sign-in; the person opens it again afterwards
  const [entryStepUp, setEntryStepUp] = useState<
    { readonly target: Target; readonly purpose: EntryPurpose } | undefined
  >(undefined);
  // H-5: the raise asked for a recent sign-in, or was offline with another card entered: which payment and
  // version, and that card's reference, in memory only
  const [raiseStepUp, setRaiseStepUp] = useState<
    | {
        readonly target: Target;
        readonly reference?: string;
        readonly reason: 'sign_in' | 'offline';
      }
    | undefined
  >(undefined);
  // after a stale sign-in: the entered reference, kept in memory to send once more (ADR-0014)
  const [stepUp, setStepUp] = useState<
    | {
        readonly target: Target;
        readonly reference: string;
        /** The approved scope whose price the person saw when the card was entered (G-COM-005-33). */
        readonly seen: string;
        /** Why the send waits: a stale sign-in, or the device was offline before it (MINOR-5). */
        readonly reason: 'sign_in' | 'offline';
      }
    | undefined
  >(undefined);
  const entryHeading = useRef<HTMLHeadingElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const noCardText = useRef<HTMLParagraphElement>(null);
  const wasEntering = useRef(false);
  const entryOffer = entryOfferFor(settings.appEnv);

  // MAJOR-1: an unsettled send is live while the read still shows what it showed before the send;
  // any change the server reads back settles it (its notice goes with it)
  const live =
    unsettled !== undefined && state.phase === 'success' && stillUnsettled(state.data, unsettled)
      ? unsettled
      : undefined;
  // "asked, nothing is confirmed yet" goes once the page shows the answer
  const answered =
    (notice?.kind === 'sent' || notice?.kind === 'raise_sent') &&
    state.phase === 'success' &&
    isAnswered(state.data, notice.target);
  // "nothing was charged" goes once the page shows more than at the press
  const outdated =
    (notice?.kind === 'not_available' || notice?.kind === 'entry_unavailable') &&
    state.phase === 'success' &&
    hasMoved(state.data, notice.pressed);
  const shownNotice =
    answered || outdated || (notice?.kind === 'unsettled' && live === undefined)
      ? undefined
      : notice;
  // a kept reference waits only while the read still shows its payment as it was (review MINOR-5):
  // once Fixora shows anything else, there is nothing left to send
  const waiting =
    stepUp !== undefined &&
    (state.phase !== 'success' ||
      stillUnsettled(state.data, {
        step: 'authorize',
        target: stepUp.target,
        reference: stepUp.reference,
        seen: stepUp.seen,
      }))
      ? stepUp
      : undefined;
  const raise =
    state.phase === 'success' && state.data.kind === 'payment' ? state.data.raise : null;
  const raiseWaiting =
    raiseStepUp !== undefined &&
    raise?.paymentId === raiseStepUp.target.paymentId &&
    raise.version === raiseStepUp.target.version
      ? raiseStepUp
      : undefined;

  // while a try without an answer may still be recorded no other card is asked for it: first the page reads
  const readSinceRaise = useReadSince(live?.step === 'raise' ? live : undefined, {
    failed: state.phase === 'error' || (state.phase === 'success' && state.stale),
    running: reading || busy,
  });

  // The page can learn while a card is entered, or waits to be sent, that none is taken now: the form closes, so
  // the page says why instead and goes on reading. For good: the change may bring another price
  const why = state.phase === 'success' ? noCardWhy(state.data) : null;
  const [closedByNews, setClosedByNews] = useState(false);
  const isCardOpen = entering !== undefined || waiting !== undefined || entryStepUp !== undefined;
  if (why !== null && isCardOpen) {
    setEntering(undefined);
    setStepUp(undefined);
    setEntryStepUp(undefined);
    setClosedByNews(true);
  } else if (why === null && closedByNews) setClosedByNews(false);
  useEffect(() => {
    // only a focus that went with the form: never away from something else on the page
    if (closedByNews && document.activeElement === document.body) noCardText.current?.focus();
  }, [closedByNews]);

  // Part 2 review MAJOR-1: the card provider's frames are allowed by the headers of the loaded
  // document, so a page reached by a client-side route change is loaded again as a document
  useEffect(() => {
    if (entryOffer === 'unavailable') return;
    if (loadedAsPaymentPage(window.performance.getEntriesByType('navigation'))) return;
    window.location.replace(window.location.pathname);
  }, [entryOffer]);

  // D-7: a return from the provider's page is the browser's word: removed from the address, never
  // read; the page's own read (this mount's load) is what it shows
  useEffect(() => {
    if (!isProviderReturn(window.location.search)) return;
    window.history.replaceState(null, '', addressWithoutReturn(window.location.pathname));
  }, []);

  // focus moves to the card entry when it opens, and back to the offer when it closes
  useEffect(() => {
    if (entering !== undefined) {
      wasEntering.current = true;
      entryHeading.current?.focus();
    } else if (wasEntering.current) {
      wasEntering.current = false;
      startButton.current?.focus();
    }
  }, [entering]);

  // D-13: `payment_ui_opened` once per mount, when the page shows the payment of a work order
  const shown = state.phase === 'success' && state.data.kind === 'payment';
  const reported = useRef(false);
  useEffect(() => {
    if (!shown || reported.current) return;
    reported.current = true;
    opened();
  }, [shown, opened]);

  // the time runs from the answer: a read that takes longer than the delay is not given up for the next one
  const delay =
    !reading &&
    state.phase === 'success' &&
    !busy &&
    entering === undefined &&
    entryStepUp === undefined &&
    // a card that waits has nothing to read for, unless a try of it is open: then the page reads on
    ((waiting === undefined && raiseWaiting === undefined) ||
      (live !== undefined && status !== 'session_expired'))
      ? refreshDelay(state.data, live !== undefined)
      : undefined;
  useEffect(() => {
    if (delay === undefined) return;
    const loop = createRefreshLoop({
      delayMs: delay,
      isVisible: () => document.visibilityState === 'visible',
      refresh: retry,
      setTimer: (run, ms) => window.setTimeout(run, ms),
      clearTimer: (handle) => {
        window.clearTimeout(handle as number);
      },
    });
    const onVisible = (): void => {
      loop.onVisibilityChange();
    };
    document.addEventListener('visibilitychange', onVisible);
    loop.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      loop.stop();
    };
  }, [delay, retry]);

  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  const data = state.data;
  const deps = {
    api,
    online: () => navigator.onLine,
    run: commands.run,
    tries,
    reread,
  };
  /** What the page shows now of the approved scope: a hold is asked for exactly that. */
  const seen = data.kind === 'payment' ? data.scope?.id : undefined;

  /** MAJOR-1: it may have reached Fixora: never "nothing was sent". */
  function keepOpen(sent: Unsettled, reference: string | undefined): void {
    setUnsettled(sent);
    setNotice({
      kind: 'unsettled',
      step: sent.step,
      ...(reference === undefined ? {} : { reference }),
    });
  }

  /** Said of this press only, unless a try without an answer is open: then that is what the page says. */
  function say(said: Notice): void {
    setNotice(live === undefined ? said : { kind: 'unsettled', step: live.step });
  }

  /** Every answer but the 202/201 is shown here; none of them is ever a payment result. */
  function settle(result: CommandResult, sent: Unsettled): void {
    setUnsettled(undefined);
    if (result.kind === 'conflict') setNotice({ kind: 'conflict' });
    else if (result.kind === 'refused') setNotice({ kind: 'refused' });
    else if (result.kind === 'not_available') {
      setNotice({
        ...result,
        raise: sent.step === 'raise',
        pressed: sent.step === 'create' ? { after: sent.after } : sent.target,
      });
      retry(); // what it says holds only as long as Fixora shows the same
    } else if (result.kind === 'offline') setNotice({ kind: 'offline' });
    else if (result.kind === 'unsettled') {
      keepOpen(sent, result.reference);
      retry(); // read Fixora again now
    }
  }

  /**
   * Part 2 (P2-2): asks the server for the provider's card entry of this payment and opens what it
   * answers. No provider configured: the development fixture, or nothing. Nothing here is a result.
   */
  async function openEntry(target: Target, purpose: EntryPurpose): Promise<void> {
    if (sending.current || entryOffer === 'unavailable') return;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    const result = await attemptEntry(deps, target);
    const raise = purpose === 'new_hold';
    sending.current = false;
    setBusy(false);
    if (result.kind === 'step_up') {
      setEntryStepUp({ target, purpose });
      return;
    }
    setEntryStepUp(undefined);
    if (result.kind === 'answered') {
      const answer = readEntryAnswer(result.data, target.paymentId, Date.now());
      if (answer.kind === 'provider') setEntering({ target, entry: answer, purpose });
      else if (answer.kind === 'expired') say({ kind: 'entry_try_again' });
      else say({ kind: 'entry_unavailable', raise, pressed: target });
      return;
    }
    if (result.kind === 'not_configured') {
      if (fallbackKindFor(settings.appEnv) === 'fixture') {
        setEntering({ target, entry: { kind: 'fixture' }, purpose });
      } else say({ kind: 'entry_unavailable', raise, pressed: target });
      return;
    }
    if (result.kind === 'try_again') {
      say({
        kind: 'entry_try_again',
        ...(result.reference === undefined ? {} : { reference: result.reference }),
      });
      return;
    }
    say(result.kind === 'not_available' ? { ...result, raise, pressed: target } : result);
  }

  async function start(): Promise<void> {
    // D-8: a second tap in the same tick, or while a send is in flight, sends nothing
    if (sending.current || data.kind !== 'payment' || entryOffer === 'unavailable') return;
    const offer = offerOf(data);
    if (offer === 'none') return;
    // MINOR-3: after an unsettled authorization the same reference is sent again (the same key)
    if (live?.step === 'authorize') {
      void send(live.target, live.reference);
      return;
    }
    setNotice(undefined);
    if (offer === 'authorize' && data.payment !== null) {
      await openEntry({ paymentId: data.payment.id, version: data.payment.version }, 'first_hold');
      return;
    }
    sending.current = true;
    setBusy(true);
    const after = offer === 'retry' && data.payment !== null ? data.payment.id : null;
    const result = await attemptCreate(deps, data.workOrderId, after);
    sending.current = false;
    setBusy(false);
    if (result.kind === 'step_up') {
      // a create needs no recent sign-in; an ended session is the protected screen's in-place sign-in
      return;
    }
    if (result.kind !== 'accepted') {
      settle(result, { step: 'create', after });
      return;
    }
    setUnsettled(undefined);
    const target = createdTarget(result.data, data.workOrderId);
    if (target === undefined) {
      // an answer this app cannot read whole: show what Fixora holds, never a guess
      retry();
      return;
    }
    retry();
    await openEntry(target, 'first_hold');
  }

  async function send(target: Target, reference: string): Promise<void> {
    if (sending.current) return;
    if (seen === undefined) {
      // no approved scope is shown any more, so there is no price to agree to
      setEntering(undefined);
      say({ kind: 'not_available', pressed: target });
      return;
    }
    // the same card waiting once more: the price that was seen first still counts
    const before = stepUp ?? (live?.step === 'authorize' ? live : undefined);
    const seenFirst = before?.reference === reference ? before.seen : seen;
    const sent = { step: 'authorize', target, reference, seen: seenFirst } as const;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    const result = await attemptAuthorize(deps, target, seen, reference);
    sending.current = false;
    setBusy(false);
    if (result.kind === 'step_up') {
      setEntering(undefined);
      setStepUp({ target, reference, seen: seenFirst, reason: 'sign_in' });
      if (result.open !== undefined) keepOpen(sent, result.open.reference);
      return;
    }
    if (result.kind === 'offline') {
      // review MINOR-5: nothing was sent; the entered reference is kept for the person's own send
      setEntering(undefined);
      setStepUp({ target, reference, seen: seenFirst, reason: 'offline' });
      return;
    }
    setStepUp(undefined);
    setEntering(undefined);
    if (result.kind === 'accepted') {
      // the 202: recorded and asked, NOT authorized; the page reads what Fixora holds
      setUnsettled(undefined);
      setNotice({ kind: 'sent', target });
      retry();
      return;
    }
    settle(result, sent);
  }

  /**
   * H-5: asks for the hold the server states, at the version it states; no amount is sent. `reference`: another
   * card, entered just before (G-HO-013-H5-1).
   */
  async function askRaise(target: Target, reference?: string): Promise<void> {
    if (sending.current || entryOffer === 'unavailable') return;
    if (seen === undefined) {
      // as in `send`: without an approved scope on the page there is no price to agree to
      setEntering(undefined);
      say({ kind: 'not_available', raise: true, pressed: target });
      return;
    }
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    const result = await attemptRaise(deps, target, seen, reference);
    sending.current = false;
    setBusy(false);
    setEntering(undefined);
    const card = reference === undefined ? {} : { reference };
    const sent = { step: 'raise', target, ...card } as const;
    if (result.kind === 'step_up') {
      setRaiseStepUp({ target, ...card, reason: 'sign_in' });
      if (result.open !== undefined) keepOpen(sent, result.open.reference);
      return;
    }
    if (result.kind === 'offline' && reference !== undefined) {
      // nothing was sent; the entered reference is kept for the person's own send
      setRaiseStepUp({ target, ...card, reason: 'offline' });
      return;
    }
    setRaiseStepUp(undefined);
    if (result.kind === 'accepted') {
      setUnsettled(undefined);
      setNotice({ kind: 'raise_sent', target });
      retry();
      return;
    }
    if (result.kind === 'offline') {
      setNotice({ kind: 'raise_offline' });
      return;
    }
    settle(result, sent);
  }

  function entered(result: EntryResult): void {
    const target = entering?.target;
    if (target === undefined) return;
    if (result.kind === 'cancelled' || !isMethodReference(result.reference)) {
      setEntering(undefined);
      setNotice({ kind: 'cancelled' });
      return;
    }
    if (entering?.purpose === 'new_hold') void askRaise(target, result.reference);
    else void send(target, result.reference);
  }

  return (
    <>
      {waiting === undefined ? null : (
        <StepUp
          step={waiting.reason === 'offline' ? 'offline' : 'authorize'}
          priceChanged={seen !== undefined && seen !== waiting.seen}
          busy={busy || status === 'session_expired'}
          onResend={() => {
            void send(waiting.target, waiting.reference);
          }}
        />
      )}
      {entryStepUp === undefined || waiting !== undefined ? null : (
        <StepUp
          step="entry"
          busy={busy || status === 'session_expired'}
          onResend={() => {
            void openEntry(entryStepUp.target, entryStepUp.purpose);
          }}
        />
      )}
      {raiseWaiting === undefined ? null : (
        <StepUp
          step={raiseWaiting.reason === 'offline' ? 'offline' : 'raise'}
          busy={busy || status === 'session_expired'}
          onResend={() => {
            void askRaise(raiseWaiting.target, raiseWaiting.reference);
          }}
        />
      )}
      <RereadingNote on={commands.rereading !== undefined} />
      <NoticeView notice={shownNotice} />
      {data.kind === 'inactive' ? <PaymentInactive requestId={requestId} /> : null}
      {data.kind === 'ended' ? (
        <>
          {data.past.map((payment) => (
            <PastPaymentSection key={payment.id} payment={payment} />
          ))}
          {state.stale ? <StaleNote onRetry={retry} /> : null}
          <DraftWording />
        </>
      ) : null}
      {data.kind === 'none' ? <PaymentNoWorkOrder /> : null}
      {data.kind === 'unreadable' ? <PaymentUnreadable onRetry={retry} /> : null}
      {data.kind === 'payment' ? (
        <>
          <ScopeSection scope={data.scope} toAuthorize={isToAuthorize(data)} />
          <StatusSection
            payment={data.payment}
            ranOut={isHoldRanOut(data.raise, data.payment)}
            mayHaveRunOut={mayHoldHaveRunOut(data.raise, data.payment)}
            owedBeside={besideOwed(data)}
            next={nextStep(data)}
            stale={state.stale}
            onRetry={retry}
          />
          {data.payment === null ? null : (
            <>
              <UnfinishedChargeSection payment={data.payment} />
              <ChargeDifferenceSection payment={data.payment} />
            </>
          )}
          {data.beside.map((payment) => (
            <PastPaymentSection key={payment.id} payment={payment} />
          ))}
          {data.earlier.map((payment) => (
            <PastPaymentSection key={payment.id} payment={payment} />
          ))}
          {/* a hold that may have been charged is not raised (G-COM-005-24) */}
          {data.raise === null || data.payment?.chargeInDoubt === true ? null : (
            <HoldRaiseSection
              raise={data.raise}
              offered={
                raiseWaiting === undefined &&
                entryStepUp === undefined &&
                entering === undefined &&
                entryOffer !== 'unavailable'
              }
              otherCardOffered={live?.step !== 'raise' || readSinceRaise === 'landed'}
              busy={busy || commands.pending !== undefined}
              onAsk={() => {
                if (data.raise === null) return;
                // an unsettled request is sent again as it was, with the card that was entered for it
                void askRaise(data.raise, live?.step === 'raise' ? live.reference : undefined);
              }}
              onOtherCard={() => {
                if (data.raise !== null) void openEntry(data.raise, 'new_hold');
              }}
              otherCardButton={startButton}
            />
          )}
          {why === null ? null : (
            <NoCardSection why={why} requestId={requestId} text={noCardText} />
          )}
          {entering === undefined && entryOffer === 'unavailable' && offerOf(data) !== 'none' ? (
            // MINOR-4: no card entry here, so nothing is offered and nothing is sent
            <EntryUnavailable />
          ) : entering === undefined ? (
            <OfferSection
              offer={
                waiting === undefined && entryStepUp === undefined && entryOffer !== 'unavailable'
                  ? offerOf(data)
                  : 'none'
              }
              resend={live?.step === 'authorize'}
              priceChanged={live?.step === 'authorize' && seen !== live.seen}
              busy={busy || commands.pending !== undefined}
              onStart={() => {
                void start();
              }}
              startButton={startButton}
            />
          ) : (
            <PaymentEntry
              entry={entering.entry}
              busy={busy}
              onResult={entered}
              heading={entryHeading}
            />
          )}
          <DraftWording />
        </>
      ) : null}
      <p className="foot-links">
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </>
  );
}

export function ServicePaymentPage({ requestId }: { readonly requestId: string }) {
  const { settings } = useServices();
  return (
    <Protected>
      <h1>Payment</h1>
      {!paymentWordingShown(settings.appEnv) ? (
        <PaymentNotOffered />
      ) : isUuid(requestId) ? (
        <>
          <PaymentScreen key={requestId} requestId={requestId} />
          <p className="foot-links">
            <Link href={ROUTES.diagnoseRequest(requestId)}>Back to your request</Link>
          </p>
        </>
      ) : (
        <StateView state="not_found" />
      )}
    </Protected>
  );
}
