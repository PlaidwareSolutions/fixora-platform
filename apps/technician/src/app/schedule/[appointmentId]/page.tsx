'use client';

import { useParams } from 'next/navigation';

import { AppointmentDetailScreen } from '../../../components/appointment-detail';
import { PageHead } from '../../../components/page-head';
import { Protected } from '../../../components/protected';

/** `/schedule/[appointmentId]`: one appointment, with the actions the server allows, protected. */
export default function AppointmentDetailPage() {
  const params = useParams<{ appointmentId: string }>();
  return (
    <Protected>
      <PageHead title="Appointment" lead="The visit, and what you can do with it now." />
      <AppointmentDetailScreen key={params.appointmentId} appointmentId={params.appointmentId} />
    </Protected>
  );
}
