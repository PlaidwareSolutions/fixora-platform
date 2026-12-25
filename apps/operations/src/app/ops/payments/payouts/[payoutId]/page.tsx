'use client';

import { useParams } from 'next/navigation';

import { PayoutWorkbench } from '../../../../../components/payments/payout-workbench';
import { PaymentsOnly } from '../../../../../components/require-permission';

/** `/ops/payments/payouts/{payoutId}`: one payout's workbench (FIX-OPSW-008), behind its own key. */
export default function PayoutWorkbenchPage() {
  const params = useParams<{ payoutId: string }>();
  return (
    <PaymentsOnly>
      <PayoutWorkbench payoutId={params.payoutId} />
    </PaymentsOnly>
  );
}
