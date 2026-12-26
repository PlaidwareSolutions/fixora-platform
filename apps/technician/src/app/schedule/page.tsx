'use client';

import { AppointmentsScreen } from '../../components/appointments';
import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';

/** `/schedule`: my upcoming appointments, protected (signed-out access goes to sign-in). */
export default function SchedulePage() {
  return (
    <Protected>
      <PageHead title="Schedule" lead="Your appointments and where each one stands." />
      <AppointmentsScreen />
    </Protected>
  );
}
