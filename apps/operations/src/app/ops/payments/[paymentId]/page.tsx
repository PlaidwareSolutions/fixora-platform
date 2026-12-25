'use client';

import { useParams } from 'next/navigation';

import { PaymentWorkbench } from '../../../../components/payments/payment-workbench';
import { PaymentsOnly } from '../../../../components/require-permission';

/** `/ops/payments/{paymentId}`: one payment's workbench (FIX-OPSW-008), behind its own key. */
export default function PaymentWorkbenchPage() {
  const params = useParams<{ paymentId: string }>();
  return (
    <PaymentsOnly>
      <PaymentWorkbench paymentId={params.paymentId} />
    </PaymentsOnly>
  );
}
