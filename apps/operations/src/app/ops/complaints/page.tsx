'use client';

import { ComplaintList } from '../../../components/complaints/complaint-list';
import { ComplaintsOnly } from '../../../components/require-permission';

/**
 * `/ops/complaints`: the complaints of one work order and the open form (FIX-OPSW-009 Part 2). A
 * client component with no data; the complaints are read through the API by the component. The page
 * mounts its screen only for a holder of its own key (`ComplaintsOnly`).
 */
export default function ComplaintsPage() {
  return (
    <ComplaintsOnly>
      <ComplaintList />
    </ComplaintsOnly>
  );
}
