'use client';

import { EarningsScreen } from '../../components/earnings';
import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';

/** `/earnings`: the payout status of my completed jobs, protected (FIX-TECH-013). */
export default function EarningsPage() {
  return (
    <Protected>
      <PageHead title="Earnings" lead="The jobs you completed and where each payout stands." />
      <EarningsScreen />
    </Protected>
  );
}
