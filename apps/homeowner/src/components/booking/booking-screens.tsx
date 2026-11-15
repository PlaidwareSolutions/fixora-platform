'use client';

import { isUuid } from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { type BookingOffer, readBookingOffer, sortedChoice } from '../../lib/booking/offer';
import { refusalOf } from '../../lib/booking/refusal';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { changes, readRequest } from '../../lib/booking/request-view';
import { useSend } from '../../lib/booking/use-booking';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { loadResult } from '../../lib/result/load';
import { ROUTES } from '../../lib/routes';
import { POLL } from '../../lib/status/polling';
import { viewOf } from '../../lib/status/steps';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import {
  BookingForm,
  NoOfferView,
  RefusalView,
  RequestOutcomeView,
  SentView,
} from './booking-views';

/**
 * `/diagnose/book?case=<uuid>` (FIX-HO-008): the offer is read from the server's result, never
 * inferred; the choice, the review and the send follow. Thin glue over the views and `useSend`.
 */
function BookScreen({ caseId }: { readonly caseId: string }) {
  const { api, reporter } = useServices();
  const router = useRouter();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => loadResult(api, caseId, correlationId),
    `book:${caseId}`,
  );
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [step, setStep] = useState<'choose' | 'review'>('choose');
  const offer =
    state.phase === 'success' &&
    state.data.kind === 'result' &&
    viewOf(state.data.status.step).kind !== 'stop'
      ? readBookingOffer(state.data.result)
      : undefined;
  const shown = useRef(false);
  useEffect(() => {
    if (offer === undefined || shown.current) return;
    shown.current = true;
    reporter.report({
      kind: 'funnel',
      name: 'booking_offer_viewed',
      route: window.location.pathname,
      state: 'offered',
    });
  }, [offer, reporter]);
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  if (offer === undefined) return <NoOfferView caseId={caseId} />;
  return (
    <Booking
      caseId={caseId}
      offer={offer}
      chosen={chosen}
      step={step}
      setChosen={setChosen}
      setStep={setStep}
      reload={retry}
      go={(id) => {
        router.push(ROUTES.diagnoseRequest(id));
      }}
    />
  );
}

function Booking({
  caseId,
  offer,
  chosen,
  step,
  setChosen,
  setStep,
  reload,
  go,
}: {
  readonly caseId: string;
  readonly offer: BookingOffer;
  readonly chosen: ReadonlySet<string>;
  readonly step: 'choose' | 'review';
  readonly setChosen: (next: ReadonlySet<string>) => void;
  readonly setStep: (next: 'choose' | 'review') => void;
  readonly reload: () => void;
  readonly go: (requestId: string) => void;
}) {
  const { state, send, reset } = useSend(caseId, offer);
  const [sent, setSent] = useState<string | undefined>(undefined);
  const windows = sortedChoice(offer, chosen);
  const submit = async (): Promise<void> => {
    const created = await send(windows);
    // only a server answer moves on: the id is the server's
    if (created === undefined) return;
    setSent(created.request.id);
    go(created.request.id);
  };
  if (sent !== undefined) return <SentView requestId={sent} />;
  if (state.phase === 'failed') {
    const refusal = refusalOf(state.outcome.failure);
    if (refusal === undefined) {
      return (
        <StateView
          state={state.outcome.state}
          reference={state.outcome.failure.correlationId}
          alwaysRetry
          onRetry={reset}
          retryAfterMs={state.outcome.retryAfterMs}
        />
      );
    }
    return (
      <RefusalView
        refusal={refusal}
        onChooseAgain={() => {
          reset();
          setChosen(new Set());
          setStep('choose');
          reload();
        }}
        onRetry={reset}
      />
    );
  }
  return (
    <BookingForm
      caseId={caseId}
      offer={offer}
      chosen={chosen}
      step={step}
      sending={state.phase === 'sending'}
      onToggle={(id) => {
        const next = new Set(chosen);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setChosen(next);
      }}
      onReview={() => {
        if (windows.length > 0) setStep('review');
      }}
      onBack={() => {
        setStep('choose');
      }}
      onSend={() => {
        void submit();
      }}
    />
  );
}

function BookEntry() {
  const caseId = useSearchParams().get('case');
  if (caseId === null || !isUuid(caseId)) return <StateView state="not_found" />;
  return <BookScreen caseId={caseId} />;
}

export function BookPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <BookEntry />
      </Suspense>
    </Protected>
  );
}

/** `/diagnose/request?request=<uuid>`: the server's state of one request, polled only while it can change. */
function RequestScreen({ requestId }: { readonly requestId: string }) {
  const { api, reporter } = useServices();
  const { state, retry } = useRevalidatingLoad(async (correlationId) => {
    const answer = await api.call('getServiceRequest', {
      params: { requestId },
      correlationId,
    });
    if (!answer.ok) return answer;
    // the allowlist: only the id and the state's outcome leave this function
    const view = readRequest(answer.data);
    return {
      ok: true,
      data: view ?? { id: requestId, state: '', outcome: 'neutral' as const },
    } as const;
  }, `request:${requestId}`);
  const reported = useRef<string | undefined>(undefined);
  const outcome = state.phase === 'success' ? state.data.outcome : undefined;
  useEffect(() => {
    if (outcome === undefined || state.phase !== 'success' || state.stale) return;
    if (reported.current === outcome) return;
    reported.current = outcome;
    reporter.report({
      kind: 'funnel',
      name: 'booking_outcome_viewed',
      route: window.location.pathname,
      state: outcome,
    });
  }, [outcome, state, reporter]);
  useEffect(() => {
    // refresh only while the outcome can still change; a non-matching terminal outcome stops it
    if (outcome === undefined || !changes(outcome)) return;
    const loop = createRefreshLoop({
      delayMs: POLL.ceilingMs,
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
  }, [outcome, state, retry]);
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  return <RequestOutcomeView outcome={state.data.outcome} stale={state.stale} onRetry={retry} />;
}

function RequestEntry() {
  const requestId = useSearchParams().get('request');
  if (requestId === null || !isUuid(requestId)) return <StateView state="not_found" />;
  return <RequestScreen requestId={requestId} />;
}

export function RequestPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <RequestEntry />
      </Suspense>
    </Protected>
  );
}
