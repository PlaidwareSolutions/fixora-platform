'use client';

import { isUuid } from '@fixora/api-client';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { useServices } from '../../lib/app-context';
import { useResult } from '../../lib/result/use-result';
import { Protected } from '../protected';
import { BookingEntry } from '../booking/booking-entry';
import { StateView } from '../state-view';
import { type NextStep, ResultScreenView } from './result-views';
import { CaseState } from '../diagnose/case-state';

/** `/diagnose/result?case=<uuid>`: the preliminary result (FIX-HO-007). Thin glue over the hook and the views. */
function ResultScreen({ caseId }: { readonly caseId: string }) {
  const { state, retry } = useResult(caseId);
  const { reporter } = useServices();
  const onNext = (choice: NextStep) => {
    reporter.report({
      kind: 'funnel',
      name: 'diagnostic_result_next_step',
      route: window.location.pathname,
      state: choice,
    });
  };
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <CaseState
        state={state.state}
        reference={state.failure.correlationId}
        onRetry={retry}
        pageHeading="Your result"
      />
    );
  }
  return (
    <ResultScreenView
      caseId={caseId}
      loaded={state.data}
      stale={state.stale}
      onRetry={retry}
      onNext={onNext}
      booking={(notice) => <BookingEntry caseId={caseId} notice={notice} />}
    />
  );
}

function ResultEntry() {
  const caseId = useSearchParams().get('case');
  // an id that is not a uuid is the same not-found state as one the server does not know
  if (caseId === null || !isUuid(caseId))
    return <CaseState state="not_found" pageHeading="Your result" />;
  return <ResultScreen caseId={caseId} />;
}

export function ResultPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <ResultEntry />
      </Suspense>
    </Protected>
  );
}
