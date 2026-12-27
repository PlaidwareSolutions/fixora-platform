'use client';

import { useParams } from 'next/navigation';

import { CompletionScreen } from '../../../../components/completion';
import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/complete`: what completion needs and completing the work (FIX-TECH-012), protected. */
export default function CompletePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead title="Complete the work" lead="Check what Fixora needs, then finish the job." />
      <CompletionScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
