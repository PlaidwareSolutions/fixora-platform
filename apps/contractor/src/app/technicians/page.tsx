'use client';

import { Protected } from '../../components/protected';
import { RosterScreen } from '../../components/roster';

/** `/technicians`: the company's technician roster (FIX-CON-003). */
export default function TechniciansPage() {
  return (
    <Protected>
      <RosterScreen />
    </Protected>
  );
}
