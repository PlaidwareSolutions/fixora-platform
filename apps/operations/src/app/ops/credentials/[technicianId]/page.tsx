'use client';

import { useParams } from 'next/navigation';

import { TechnicianWorkbench } from '../../../../components/credentials/technician-workbench';

/**
 * `/ops/credentials/{technicianId}`: one technician's credential review workbench (FIX-OPSW-007). A
 * client component with no data; the record is read through the API by the component.
 */
export default function TechnicianWorkbenchPage() {
  const params = useParams<{ technicianId: string }>();
  return <TechnicianWorkbench technicianId={params.technicianId} />;
}
