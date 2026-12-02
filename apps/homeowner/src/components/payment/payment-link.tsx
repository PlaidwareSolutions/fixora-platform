import Link from 'next/link';

import { useServices } from '../../lib/app-context';
import { paymentWordingShown } from '../../lib/payment/status';
import { ROUTES } from '../../lib/routes';

/**
 * FIX-HO-013 D-1: the request page's entry to the payment page, shown under the work card while a
 * work order exists. It reads nothing: who may see the payment is the server's answer on that page.
 * OD-W6-12 (review round 2026-12-01, MINOR-5): where the payment wording is not shown (production),
 * there is no link either.
 */
export function PaymentLink({ requestId }: { readonly requestId: string }) {
  const { settings } = useServices();
  if (!paymentWordingShown(settings.appEnv)) return null;
  return (
    <p>
      <Link href={ROUTES.servicePayment(requestId)} data-testid="service-payment-link">
        Payment for this work
      </Link>
    </p>
  );
}
