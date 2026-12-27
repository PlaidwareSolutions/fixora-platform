'use client';

import { useParams } from 'next/navigation';

import { JobSteps } from '../../../../components/job-steps';
import { PageHead } from '../../../../components/page-head';
import { Protected } from '../../../../components/protected';
import { TasksScreen } from '../../../../components/tasks';

/** `/jobs/[requestId]/tasks`: the tasks recorded on the job and recording one (FIX-TECH-022), protected. */
export default function TasksPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <PageHead title="Tasks" lead="What was done on this job." />
      <JobSteps requestId={params.requestId} current="tasks" />
      <TasksScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
