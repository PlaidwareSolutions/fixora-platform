'use client';

import { isUuid } from '@fixora/api-client';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { useStatus } from '../../lib/status/use-status';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import { StatusView } from './status-views';
import { CaseState } from '../diagnose/case-state';

/** `/diagnose/status?case=<uuid>`: where the case is (FIX-HO-006). Thin glue over the hook and the views. */
function StatusScreen({ caseId }: { readonly caseId: string }) {
  const { state, retry } = useStatus(caseId);
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <CaseState
        state={state.state}
        reference={state.failure.correlationId}
        onRetry={retry}
        pageHeading="Progress"
      />
    );
  }
  return (
    <StatusView
      caseId={caseId}
      data={state.data.current}
      stale={state.stale}
      updatedAt={state.data.at}
      onRetry={retry}
    />
  );
}

function StatusEntry() {
  const caseId = useSearchParams().get('case');
  // an id that is not a uuid is the same not-found state as one the server does not know
  if (caseId === null || !isUuid(caseId))
    return <CaseState state="not_found" pageHeading="Progress" />;
  return <StatusScreen caseId={caseId} />;
}

export function StatusPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <StatusEntry />
      </Suspense>
    </Protected>
  );
}
