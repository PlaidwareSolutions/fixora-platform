'use client';

import { useParams } from 'next/navigation';

import { TechnicianWorkbench } from '../../../../components/credentials/technician-workbench';
import { CredentialReviewOnly } from '../../../../components/require-permission';

/**
 * `/ops/credentials/{technicianId}`: one technician's credential review workbench (FIX-OPSW-007). A
 * client component with no data; the record is read through the API by the component.
 * The page mounts its screen only for a holder of its own key (founder round 32, `CredentialReviewOnly`).
 */
export default function TechnicianWorkbenchPage() {
  const params = useParams<{ technicianId: string }>();
  return (
    <CredentialReviewOnly>
      <TechnicianWorkbench technicianId={params.technicianId} />
    </CredentialReviewOnly>
  );
}
