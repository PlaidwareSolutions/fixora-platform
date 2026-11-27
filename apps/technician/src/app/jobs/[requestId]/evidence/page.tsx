'use client';

import { useParams } from 'next/navigation';

import { EvidenceScreen } from '../../../../components/evidence';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/evidence`: the photos of the job and adding one (FIX-TECH-010), protected. */
export default function EvidencePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <h1>Photos</h1>
      <EvidenceScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
