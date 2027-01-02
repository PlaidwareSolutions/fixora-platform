'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { useServices } from '../../lib/app-context';
import { type BookingRead, loadBooking } from '../../lib/booking/load';
import { type Outcome, outcomeOf } from '../../lib/booking/request-view';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';

/**
 * What the result screen adds for booking (FIX-HO-008 D1; FIX-FUL-006 D-8, D-9): "Request a
 * technician" exactly when the server's booking offer exists, and the caller's own requests of this
 * result, each linked to its tracking page (no per-result limit: a request already made does not
 * hide the action). Both come from Fulfillment's routes, never from the result response. The client
 * never infers eligibility: no offer, or a failed read, shows no action.
 * `notice` is the result's own sentence about booking ("if a visit can be booked, you will see it here"):
 * shown in place of the action, never beside it, and not before the offer was read.
 */
export const STATE_WORDS: Readonly<Record<Outcome, string>> = {
  matching: 'looking for a technician',
  manual: 'waiting for a person at Fixora',
  none: 'no technician available',
  cancelled: 'cancelled',
  assigned: 'a technician is assigned',
  scheduled: 'appointment scheduled',
  neutral: 'see the request',
};

export function BookingEntryView({
  caseId,
  read,
  notice = null,
}: {
  readonly caseId: string;
  readonly read: BookingRead;
  readonly notice?: ReactNode;
}) {
  return (
    <>
      {read.offer === undefined ? (
        notice
      ) : (
        <p>
          <Link href={ROUTES.diagnoseBook(caseId)} className="button" data-testid="booking-entry">
            Request a technician
          </Link>
        </p>
      )}
      {read.requests.length === 0 ? null : (
        <div data-testid="booking-requests">
          <h3>Your requests for this result</h3>
          <ul className="entries">
            {read.requests.map((request, index) => (
              <li key={request.id}>
                <Link
                  className="in-text"
                  href={ROUTES.diagnoseRequest(request.id)}
                  data-testid="booking-request-link"
                >
                  Request {read.requests.length - index}
                </Link>
                : {STATE_WORDS[outcomeOf(request.state)]}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function BookingEntry({
  caseId,
  notice,
}: {
  readonly caseId: string;
  readonly notice: ReactNode;
}) {
  const { api } = useServices();
  const { state } = useRevalidatingLoad(
    (correlationId) => loadBooking(api, caseId, correlationId),
    `booking-entry:${caseId}`,
  );
  if (state.phase === 'error') return notice;
  if (state.phase !== 'success') return null;
  return <BookingEntryView caseId={caseId} read={state.data} notice={notice} />;
}
