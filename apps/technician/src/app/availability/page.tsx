'use client';

import { AvailabilityScreen } from '../../components/availability';
import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';

/** `/availability`: my own availability, protected. */
export default function AvailabilityPage() {
  return (
    <Protected>
      <PageHead title="Availability" lead="The times you want to work." />
      <AvailabilityScreen />
    </Protected>
  );
}
