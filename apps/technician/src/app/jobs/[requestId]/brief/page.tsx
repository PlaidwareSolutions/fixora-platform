'use client';

import { useParams } from 'next/navigation';

import { BriefScreen } from '../../../../components/brief';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/brief`: the diagnostic brief of an assigned request, read-only, protected. */
export default function BriefPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <h1>Diagnostic brief</h1>
      <BriefScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
