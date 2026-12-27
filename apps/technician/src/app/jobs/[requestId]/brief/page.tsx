'use client';

import { useParams } from 'next/navigation';

import { BriefScreen } from '../../../../components/brief';
import { JobSteps } from '../../../../components/job-steps';
import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/brief`: the diagnostic brief of an assigned request, read-only, protected. */
export default function BriefPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead
        title="Diagnostic brief"
        lead="What Fixora knows about the problem before you arrive."
      />
      <JobSteps requestId={params.requestId} current="brief" />
      <BriefScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
