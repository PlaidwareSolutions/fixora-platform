import Link from 'next/link';

import { ROUTES } from '../../lib/routes';

/**
 * FIX-HO-013 D-1: the request page's entry to the payment page, shown under the work card while a
 * work order exists. It reads nothing: who may see the payment is the server's answer on that page.
 */
export function PaymentLink({ requestId }: { readonly requestId: string }) {
  return (
    <p>
      <Link href={ROUTES.servicePayment(requestId)} data-testid="service-payment-link">
        Payment for this work
      </Link>
    </p>
  );
}
