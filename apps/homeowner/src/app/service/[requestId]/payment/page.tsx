'use client';

import { useParams } from 'next/navigation';

import { ServicePaymentPage } from '../../../../components/payment/payment-screen';

/** `/service/[requestId]/payment`: the payment of the current work order (FIX-HO-013), protected. */
export default function Page() {
  const params = useParams<{ requestId: string }>();
  return <ServicePaymentPage requestId={params.requestId} />;
}
