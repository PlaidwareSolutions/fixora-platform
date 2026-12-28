'use client';

import type { PropertyResponse } from '@fixora/api-client';
import { useState } from 'react';

import { useServices } from '../../lib/app-context';
import { calendarVisits } from '../../lib/calendar/days';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { type SettledCases, loadServices, serviceHomes } from '../../lib/services/load';

/**
 * Whether a visit the person booked at this home is still open. The change is not blocked: whether
 * it should be is an open decision (OD-HO-ADDRESS-1). The server lists the person's own requests
 * only, and a read may fail, so the page's own sentence about a booked visit stays in every case.
 */
export function OpenVisitNotice({ property }: { readonly property: PropertyResponse }) {
  const { api } = useServices();
  const [settled] = useState<SettledCases>(() => new Map());
  const { state } = useRevalidatingLoad(
    (correlationId, signal) =>
      loadServices(api, serviceHomes([property]), correlationId, signal, settled),
    `address-visits:${property.property_id}`,
  );
  if (state.phase !== 'success' || calendarVisits(state.data).length === 0) return null;
  return (
    <p role="status" className="notice" data-testid="open-visit">
      <strong>A visit is booked at this home.</strong> The technician may still go to the address
      the visit was booked with.
    </p>
  );
}
