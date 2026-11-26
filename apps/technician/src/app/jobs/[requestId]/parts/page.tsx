'use client';

import { useParams } from 'next/navigation';

import { PartsScreen } from '../../../../components/parts';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/parts`: the parts recorded on the job and recording one (FIX-TECH-011), protected. */
export default function PartsPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <h1>Parts</h1>
      <PartsScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
