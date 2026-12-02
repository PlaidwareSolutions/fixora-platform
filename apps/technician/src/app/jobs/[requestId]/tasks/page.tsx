'use client';

import { useParams } from 'next/navigation';

import { Protected } from '../../../../components/protected';
import { TasksScreen } from '../../../../components/tasks';

/** `/jobs/[requestId]/tasks`: the tasks recorded on the job and recording one (FIX-TECH-022), protected. */
export default function TasksPage() {
  const params = useParams<{ requestId: string }>();
  return (
    <Protected>
      <h1>Tasks</h1>
      <TasksScreen key={params.requestId} requestId={params.requestId} />
    </Protected>
  );
}
