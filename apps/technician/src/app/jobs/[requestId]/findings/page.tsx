'use client';

import { useParams } from 'next/navigation';

import { FindingsScreen } from '../../../../components/findings';
import { JobSteps } from '../../../../components/job-steps';
import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';

/** `/jobs/[requestId]/findings`: the technician's own findings of a job and recording one (FIX-TECH-007), protected. */
export default function FindingsPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead title="Findings" lead="What you saw on site, in your own words." />
      <JobSteps requestId={params.requestId} current="findings" />
      <FindingsScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
