'use client';

import { Protected } from '../../components/protected';
import { ServiceZonesScreen } from '../../components/service-zones';

/** `/service-zones`: the company's and technicians' service areas (FIX-CON-007). */
export default function ServiceZonesPage() {
  return (
    <Protected>
      <ServiceZonesScreen />
    </Protected>
  );
}
