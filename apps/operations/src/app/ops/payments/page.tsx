'use client';

import { PaymentList } from '../../../components/payments/payment-list';
import { PaymentsOnly } from '../../../components/require-permission';

/**
 * `/ops/payments`: the payment exceptions (FIX-OPSW-008). A client component with no data; everything is
 * read through the API by the component. The page mounts its screen only for a holder of its own key
 * (founder round 32, `PaymentsOnly`).
 */
export default function PaymentsPage() {
  return (
    <PaymentsOnly>
      <PaymentList />
    </PaymentsOnly>
  );
}
