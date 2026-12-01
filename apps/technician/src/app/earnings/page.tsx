'use client';

import { EarningsScreen } from '../../components/earnings';
import { Protected } from '../../components/protected';

/** `/earnings`: the payout status of my completed jobs, protected (FIX-TECH-013). */
export default function EarningsPage() {
  return (
    <Protected>
      <h1>Earnings</h1>
      <EarningsScreen />
    </Protected>
  );
}
