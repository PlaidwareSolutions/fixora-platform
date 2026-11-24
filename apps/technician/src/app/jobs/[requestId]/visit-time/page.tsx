'use client';

import { useParams } from 'next/navigation';

import { Protected } from '../../../../components/protected';
import { VisitTimeScreen } from '../../../../components/visit-time';

/** `/jobs/[requestId]/visit-time`: set the arrival window of one of my jobs (FIX-TECH-020), protected. */
export default function VisitTimePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <h1>Set the visit time</h1>
      <VisitTimeScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
