'use client';

import { AvailabilityScreen } from '../../components/availability';
import { Protected } from '../../components/protected';

/** `/availability`: my own availability, protected. */
export default function AvailabilityPage() {
  return (
    <Protected>
      <h1>Availability</h1>
      <AvailabilityScreen />
    </Protected>
  );
}
