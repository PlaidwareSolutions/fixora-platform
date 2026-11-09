'use client';

import { AvailabilityScreen } from '../../components/availability';
import { Protected } from '../../components/protected';

/** `/availability`: the availability of the company's technicians, read-only (FIX-CON-008). */
export default function AvailabilityPage() {
  return (
    <Protected>
      <AvailabilityScreen />
    </Protected>
  );
}
