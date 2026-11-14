'use client';

import { InsuranceScreen } from '../../components/insurance';
import { Protected } from '../../components/protected';

/** `/insurance`: the company's insurance records and their certificates (FIX-CON-006). */
export default function InsurancePage() {
  return (
    <Protected>
      <InsuranceScreen />
    </Protected>
  );
}
