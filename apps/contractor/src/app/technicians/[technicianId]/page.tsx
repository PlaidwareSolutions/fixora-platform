'use client';

import { useParams } from 'next/navigation';

import { Protected } from '../../../components/protected';
import { DetailScreen } from '../../../components/roster';

/** `/technicians/[technicianId]`: one technician of the company (FIX-CON-003). */
export default function TechnicianPage() {
  const params = useParams<{ technicianId: string }>();
  return (
    <Protected>
      <DetailScreen technicianId={params.technicianId} />
    </Protected>
  );
}
