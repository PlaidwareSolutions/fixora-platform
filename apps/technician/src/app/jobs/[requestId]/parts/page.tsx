'use client';

import { useParams } from 'next/navigation';

import { PartsScreen } from '../../../../components/parts';
import { JobSteps } from '../../../../components/job-steps';
import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/parts`: the parts recorded on the job and recording one (FIX-TECH-011), protected. */
export default function PartsPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead title="Parts" lead="What you installed on this job." />
      <JobSteps requestId={params.requestId} current="parts" />
      <PartsScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
