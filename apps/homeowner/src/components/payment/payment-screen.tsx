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
  attemptAuthorize,
  attemptCreate,
  createdTarget,
} from '../../lib/payment/commands';
import { type EntryResult, entryKindFor, isMethodReference } from '../../lib/payment/entry';
import { usePaymentFunnel } from '../../lib/payment/funnel';
import { loadServicePayment } from '../../lib/payment/load';
import { addressWithoutReturn, isProviderReturn } from '../../lib/payment/provider-return';
import { offerOf, paymentWordingShown, refreshDelay } from '../../lib/payment/status';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { Protected } from '../protected';
import { StateView, type ViewState } from '../state-view';
import { PaymentEntry } from './payment-entry';
import {
  type Notice,
  NoticeView,
  NotForRelease,
  OfferSection,
  PaymentInactive,
  PaymentNoWorkOrder,
  PaymentNotOffered,
  PaymentUnreadable,
  ScopeSection,
  StatusSection,
  StepUp,
} from './payment-view';

/**
 * `/service/[requestId]/payment` (FIX-HO-013): what the request's creator authorizes and the payment
 * status Fixora's server confirms. The status is read, never inferred: the authorization's 202 is
 * "asked the card provider", and a return from the provider's page only makes the page read again
 * (D-7). One send per intent (D-8), nothing sent offline (D-12), a stale sign-in asks for a new one
 * and the person sends again (D-9). Polled while the payment can move (D-11).
 */
function PaymentScreen({ requestId }: { readonly requestId: string }) {
  const { api, settings } = useServices();
  const status = useSessionStatus();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServicePayment(api, requestId, correlationId, signal),
    `service-payment:${requestId}`,
  );
  const commands = useCommandBook(retry);
  const opened = usePaymentFunnel();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  // D-7: a return from the provider's page is announced from the first render (no result is read)
  const [notice, setNotice] = useState<Notice>(() =>
    typeof window !== 'undefined' && isProviderReturn(window.location.search)
      ? { kind: 'returned' }
      : undefined,
  );
  const [failure, setFailure] = useState<
    { readonly state: ViewState; readonly reference?: string } | undefined
  >(undefined);
  // the payment the card entry is open for (in memory only)
  const [entering, setEntering] = useState<Target | undefined>(undefined);
  // after a stale sign-in: the entered reference, kept in memory to send once more (ADR-0014)
  const [stepUp, setStepUp] = useState<
    { readonly target: Target; readonly reference: string } | undefined
  >(undefined);
  const entryHeading = useRef<HTMLHeadingElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const wasEntering = useRef(false);
  const entryKind = entryKindFor(settings.appEnv);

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

  const delay =
    state.phase === 'success' && !busy && entering === undefined && stepUp === undefined
      ? refreshDelay(state.data)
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
  const deps = { api, online: () => navigator.onLine, run: commands.run };

  /** Every answer but the 202/201 is shown here; none of them is ever a payment result. */
  function settle(result: CommandResult): void {
    if (result.kind === 'conflict') setNotice({ kind: 'conflict' });
    else if (result.kind === 'refused') setNotice({ kind: 'refused' });
    else if (result.kind === 'not_available') setNotice({ kind: 'not_available' });
    else if (result.kind === 'offline') setNotice({ kind: 'offline' });
    else if (result.kind === 'failed') {
      setFailure({
        state: result.state,
        ...(result.reference === undefined ? {} : { reference: result.reference }),
      });
    }
  }

  async function start(): Promise<void> {
    // D-8: a second tap in the same tick, or while a send is in flight, sends nothing
    if (sending.current || data.kind !== 'payment') return;
    const offer = offerOf(data);
    if (offer === 'none') return;
    setNotice(undefined);
    setFailure(undefined);
    if (offer === 'authorize' && data.payment !== null) {
      setEntering({ paymentId: data.payment.id, version: data.payment.version });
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
      settle(result);
      return;
    }
    const target = createdTarget(result.data, data.workOrderId);
    if (target === undefined) {
      // an answer this app cannot read whole: show what Fixora holds, never a guess
      retry();
      return;
    }
    setEntering(target);
    retry();
  }

  async function send(target: Target, reference: string): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    setFailure(undefined);
    const result = await attemptAuthorize(deps, target, reference);
    sending.current = false;
    setBusy(false);
    if (result.kind === 'step_up') {
      setEntering(undefined);
      setStepUp({ target, reference });
      return;
    }
    setStepUp(undefined);
    setEntering(undefined);
    if (result.kind === 'accepted') {
      // the 202: recorded and asked, NOT authorized; the page reads what Fixora holds
      setNotice({ kind: 'sent' });
      retry();
      return;
    }
    settle(result);
  }

  function entered(result: EntryResult): void {
    const target = entering;
    if (target === undefined) return;
    if (result.kind === 'cancelled' || !isMethodReference(result.reference)) {
      setEntering(undefined);
      setNotice({ kind: 'cancelled' });
      return;
    }
    void send(target, result.reference);
  }

  return (
    <>
      {stepUp === undefined ? null : (
        <StepUp
          busy={busy || status === 'session_expired'}
          onResend={() => {
            void send(stepUp.target, stepUp.reference);
          }}
        />
      )}
      <NoticeView notice={notice} />
      {failure === undefined ? null : (
        <StateView
          state={failure.state}
          {...(failure.reference === undefined ? {} : { reference: failure.reference })}
        />
      )}
      {data.kind === 'inactive' ? <PaymentInactive requestId={requestId} /> : null}
      {data.kind === 'none' ? <PaymentNoWorkOrder /> : null}
      {data.kind === 'unreadable' ? <PaymentUnreadable onRetry={retry} /> : null}
      {data.kind === 'payment' ? (
        <>
          <NotForRelease />
          <ScopeSection scope={data.scope} />
          <StatusSection payment={data.payment} stale={state.stale} onRetry={retry} />
          {entering === undefined ? (
            <OfferSection
              offer={stepUp === undefined ? offerOf(data) : 'none'}
              busy={busy || commands.pending !== undefined}
              onStart={() => {
                void start();
              }}
              startButton={startButton}
            />
          ) : (
            <PaymentEntry kind={entryKind} busy={busy} onResult={entered} heading={entryHeading} />
          )}
        </>
      ) : null}
      <p>
        <Link href={ROUTES.diagnoseRequest(requestId)}>Back to your request</Link> ·{' '}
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
        <PaymentScreen key={requestId} requestId={requestId} />
      ) : (
        <StateView state="not_found" />
      )}
    </Protected>
  );
}
