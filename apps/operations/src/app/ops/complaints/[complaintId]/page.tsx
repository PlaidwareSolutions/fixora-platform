'use client';

import { useParams } from 'next/navigation';

import { ComplaintWorkbench } from '../../../../components/complaints/complaint-workbench';
import { ComplaintsOnly } from '../../../../components/require-permission';

/**
 * `/ops/complaints/{complaintId}`: one complaint's workbench (FIX-OPSW-009 Part 2). A client component
 * with no data; the complaint is read through the API by the component. The page mounts its screen
 * only for a holder of its own key (`ComplaintsOnly`).
 */
export default function ComplaintWorkbenchPage() {
  const params = useParams<{ complaintId: string }>();
  return (
    <ComplaintsOnly>
      <ComplaintWorkbench complaintId={params.complaintId} />
    </ComplaintsOnly>
  );
}
