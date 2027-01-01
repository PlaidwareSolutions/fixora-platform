import type { ApiClient } from '@fixora/api-client';

import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { type BookingOffer, readBookingOffer } from './offer';

/**
 * What the result page and the booking page read about booking (FIX-FUL-006 D-6, D-8, D-9): the
 * case's property (the household's own case read), then the server's booking offer and the
 * caller's own requests of the case, both from Fulfillment's routes on that property. The result's
 * own response is not read for booking: Diagnosis does not carry Fulfillment's answer.
 */
export interface CaseRequest {
  readonly id: string;
  readonly state: string;
}

export interface BookingRead {
  readonly offer: BookingOffer | undefined;
  readonly requests: readonly CaseRequest[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATE = /^[A-Z_]{1,40}$/;

/** The listed requests through an allowlist: an id and a state word, nothing else is kept. */
export function readCaseRequests(data: unknown): readonly CaseRequest[] {
  if (typeof data !== 'object' || data === null) return [];
  const list = (data as { service_requests?: unknown }).service_requests;
  if (!Array.isArray(list)) return [];
  const out: CaseRequest[] = [];
  for (const item of list as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, state } = item as { id?: unknown; state?: unknown };
    if (typeof id === 'string' && UUID.test(id) && typeof state === 'string' && STATE.test(state)) {
      out.push(Object.freeze({ id, state }));
    }
  }
  return Object.freeze(out);
}

/** An open request the server named in its refusal; what the list does not say of it is not guessed. */
export interface OpenRequest {
  readonly id: string;
  readonly state: string | undefined;
  /** Since when it is in that state. */
  readonly since: string | undefined;
}

/** The person's own open requests of the case, by the ids the server named, from the same list. */
export async function loadOpenRequests(
  api: Pick<ApiClient, 'call'>,
  of: { readonly propertyId: string; readonly caseId: string; readonly ids: readonly string[] },
  correlationId: string,
): Promise<LoadAnswer<readonly OpenRequest[]>> {
  const listed = await api.call('listCaseServiceRequests', {
    query: { property_id: of.propertyId, diagnostic_case_id: of.caseId },
    correlationId,
  });
  if (!listed.ok) return listed;
  const states = new Map(readCaseRequests(listed.data).map((one) => [one.id, one.state]));
  const since = new Map(
    listed.data.service_requests.map((one) => [one.id, one.state_changed_at] as const),
  );
  return {
    ok: true,
    data: Object.freeze(
      of.ids.map((id) => Object.freeze({ id, state: states.get(id), since: since.get(id) })),
    ),
  };
}

export async function loadBooking(
  api: Pick<ApiClient, 'call'>,
  caseId: string,
  correlationId: string,
): Promise<LoadAnswer<BookingRead>> {
  const found = await api.call('getDiagnosticCase', {
    params: { diagnosticId: caseId },
    correlationId,
  });
  if (!found.ok) return found;
  const query = { property_id: found.data.property_id, diagnostic_case_id: caseId };
  const offer = await api.call('getBookingOffer', { query, correlationId });
  if (!offer.ok) return offer;
  const requests = await api.call('listCaseServiceRequests', { query, correlationId });
  if (!requests.ok) return requests;
  return {
    ok: true,
    data: { offer: readBookingOffer(offer.data), requests: readCaseRequests(requests.data) },
  };
}
