'use client';

import { useParams } from 'next/navigation';

import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';
import { ScopeChangeScreen } from '../../../../components/scope-change';

/** `/jobs/[requestId]/scope-change`: request a scope change and see the decision (FIX-TECH-009), protected. */
export default function ScopeChangePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead
        title="Scope change"
        lead="Changes to the agreed work, for the homeowner to decide."
      />
      <ScopeChangeScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
