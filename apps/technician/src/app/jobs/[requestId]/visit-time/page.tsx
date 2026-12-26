'use client';

import { useParams } from 'next/navigation';

import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';
import { VisitTimeScreen } from '../../../../components/visit-time';

/** `/jobs/[requestId]/visit-time`: set the arrival window of one of my jobs (FIX-TECH-020), protected. */
export default function VisitTimePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead title="Set the visit time" lead="A time the homeowner and you both have free." />
      <VisitTimeScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
