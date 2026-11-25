'use client';

import { useParams } from 'next/navigation';

import { FindingsScreen } from '../../../../components/findings';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/findings`: the technician's own findings of a job and recording one (FIX-TECH-007), protected. */
export default function FindingsPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <h1>Findings</h1>
      <FindingsScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
