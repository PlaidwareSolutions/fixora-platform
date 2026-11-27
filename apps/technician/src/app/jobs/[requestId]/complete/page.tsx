'use client';

import { useParams } from 'next/navigation';

import { CompletionScreen } from '../../../../components/completion';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/complete`: what completion needs and completing the work (FIX-TECH-012), protected. */
export default function CompletePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <h1>Complete the work</h1>
      <CompletionScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
