'use client';

import { useParams } from 'next/navigation';

import { EvidenceScreen } from '../../../../components/evidence';
import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/evidence`: the photos of the job and adding one (FIX-TECH-010), protected. */
export default function EvidencePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead title="Photos" lead="Photos that show the work, confirmed by Fixora." />
      <EvidenceScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
