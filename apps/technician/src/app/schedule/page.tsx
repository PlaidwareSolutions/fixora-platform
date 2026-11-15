'use client';

import { AppointmentsScreen } from '../../components/appointments';
import { Protected } from '../../components/protected';

/** `/schedule`: my upcoming appointments, protected (signed-out access goes to sign-in). */
export default function SchedulePage() {
  return (
    <Protected>
      <h1>Schedule</h1>
      <AppointmentsScreen />
    </Protected>
  );
}
