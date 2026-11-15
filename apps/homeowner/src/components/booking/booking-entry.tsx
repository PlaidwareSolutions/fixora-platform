import Link from 'next/link';

import { readBookingOffer } from '../../lib/booking/offer';
import { ROUTES } from '../../lib/routes';

/**
 * The one action the result screen adds (FIX-HO-008 D1): a link to the request screen, shown only
 * when the server's response carries a valid booking offer. The client never infers eligibility;
 * with no offer nothing is rendered.
 */
export function BookingEntry({
  caseId,
  result,
}: {
  readonly caseId: string;
  readonly result: unknown;
}) {
  if (readBookingOffer(result) === undefined) return null;
  return (
    <p>
      <Link href={ROUTES.diagnoseBook(caseId)} data-testid="booking-entry">
        Request a technician
      </Link>
    </p>
  );
}
