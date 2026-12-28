'use client';

import { useParams } from 'next/navigation';

import { JobSteps } from '../../../../components/job-steps';
import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';
import { ScopeScreen } from '../../../../components/scope';

/** `/jobs/[requestId]/scope`: the job's scope, confirming it and starting work (FIX-TECH-008), protected. */
export default function ScopePage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead title="Scope" lead="The work and its price, as Fixora holds them." />
      <JobSteps requestId={params.requestId} current="scope" />
      <ScopeScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
