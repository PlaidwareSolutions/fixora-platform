'use client';

import { isUuid } from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { loadBooking, loadOpenRequests } from '../../lib/booking/load';
import { type AllowedWindow, type BookingOffer, sortedChoice } from '../../lib/booking/offer';
import { openRequestIdsOf, refusalOf } from '../../lib/booking/refusal';
import { useSend } from '../../lib/booking/use-booking';
import { stateToSay } from '../../lib/commands';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import { BookingForm, NoOfferView, OpenRequestView, RefusalView, SentView } from './booking-views';
import { CaseState } from '../diagnose/case-state';

/**
 * `/diagnose/book?case=<uuid>` (FIX-HO-008; FIX-FUL-006): the offer is read from Fulfillment's
 * booking-offer route, never inferred; the choice, the review and the send follow. Thin glue over the views and `useSend`.
 */
function BookScreen({ caseId }: { readonly caseId: string }) {
  const { api, reporter } = useServices();
  const router = useRouter();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => loadBooking(api, caseId, correlationId),
    `book:${caseId}`,
  );
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [step, setStep] = useState<'choose' | 'review'>('choose');
  // FIX-FUL-006: the offer is Fulfillment's answer; a stopped or unready case has none (the server's rule)
  const offer = state.phase === 'success' ? state.data.offer : undefined;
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
      <CaseState
        state={state.state}
        reference={state.failure.correlationId}
        onRetry={retry}
        pageHeading="Request a technician"
      />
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
  // back from an answer to the form: the pressed button is gone, so the form takes the focus
  const [returned, setReturned] = useState(false);
  const back = (): void => {
    reset();
    setReturned(true);
  };
  const windows = sortedChoice(offer, chosen);
  // the open requests the person was shown here and wants another one beside
  const [named, setNamed] = useState<readonly string[]>([]);
  const submit = async (known: readonly string[]): Promise<void> => {
    const created = await send(windows, known);
    // only a server answer moves on: the id is the server's
    if (created === undefined) return;
    setSent(created.request.id);
    go(created.request.id);
  };
  if (sent !== undefined) return <SentView requestId={sent} />;
  if (state.phase === 'failed') {
    const open = openRequestIdsOf(state.outcome.failure);
    if (open.length > 0) {
      return (
        <OpenRequests
          key={open.join()}
          ids={open}
          caseId={caseId}
          offer={offer}
          windows={windows}
          onAnother={() => {
            const known = [...named, ...open];
            setNamed(known);
            void submit(known);
          }}
          // the times stay ticked, and only what the person asked for beside an open request is
          // named: other times alone are no wish for a second one
          onChooseAgain={() => {
            back();
            setStep('choose');
          }}
        />
      );
    }
    const refusal = refusalOf(state.outcome.failure);
    if (refusal === undefined) {
      return (
        <StateView
          state={stateToSay(state.outcome)}
          change
          reference={state.outcome.failure.correlationId}
          alwaysRetry
          onRetry={back}
          pageHeading="Request a technician"
          retryAfterMs={state.outcome.retryAfterMs}
        />
      );
    }
    return (
      <RefusalView
        refusal={refusal}
        onChooseAgain={() => {
          back();
          setChosen(new Set());
          setStep('choose');
          reload();
        }}
        onRetry={back}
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
      returned={returned}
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
        void submit(named);
      }}
    />
  );
}

/** What the open requests are now, read afresh; when that fails they can still be opened. */
function OpenRequests({
  ids,
  caseId,
  offer,
  windows,
  onAnother,
  onChooseAgain,
}: {
  readonly ids: readonly string[];
  readonly caseId: string;
  readonly offer: BookingOffer;
  readonly windows: readonly AllowedWindow[];
  readonly onAnother: () => void;
  readonly onChooseAgain: () => void;
}) {
  const { api } = useServices();
  const { state } = useRevalidatingLoad(
    (correlationId) =>
      loadOpenRequests(api, { propertyId: offer.propertyId, caseId, ids }, correlationId),
    `open:${ids.join()}`,
  );
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  return (
    <OpenRequestView
      requests={
        state.phase === 'success'
          ? state.data
          : ids.map((id) => ({ id, state: undefined, since: undefined }))
      }
      windows={windows}
      zone={offer.timeZone}
      onAnother={onAnother}
      onChooseAgain={onChooseAgain}
    />
  );
}

function BookEntry() {
  const caseId = useSearchParams().get('case');
  if (caseId === null || !isUuid(caseId))
    return <CaseState state="not_found" pageHeading="Request a technician" />;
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
