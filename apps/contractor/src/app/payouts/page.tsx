'use client';

import { PayoutsScreen } from '../../components/payouts';
import { Protected } from '../../components/protected';

/** `/payouts`: the company's payouts, amounts and statuses, with a CSV export (FIX-CON-010). */
export default function PayoutsPage() {
  return (
    <Protected>
      <PayoutsScreen />
    </Protected>
  );
}
