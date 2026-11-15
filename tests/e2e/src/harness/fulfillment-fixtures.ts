import { type TestPrincipal, mintPrincipal } from './control.js';
import { api, mintPlatformAdmin, registerFor } from './home-fixtures.js';
import { CONTROL_ORIGIN } from './ports.js';
import { activateFixturePolicy, data } from './supply-fixtures.js';

/**
 * Fixtures of the real-composition Fulfillment browser suites (FIX-TECH-003; the TECH-002 hand-off
 * F-1). The E2E API now serves the REAL Fulfillment routes; what no route creates yet is seeded by
 * the control server (`apps/api/src/test-support/e2e-fulfillment.ts`): one service request, its
 * technicians' Supply facts and one open offer per technician. Everything a test asserts on is read
 * back through the real routes or counted by `fulfillmentRows`. Fixture codes only, no founder value.
 */
export const FULFILLMENT_CREDENTIAL = 'FIXTURE_TRADE_LICENCE';

async function post(path: string, body?: unknown): Promise<Response> {
  const response = await fetch(`${CONTROL_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`control ${path} answered ${String(response.status)}`);
  return response;
}

/** The FIXTURE eligibility-freshness version (the shape OD-W4-14 decided) and the compliance fixture. */
export async function activateFulfillmentPolicies(): Promise<void> {
  await activateFixturePolicy([FULFILLMENT_CREDENTIAL]);
  await post('/fulfillment/policy');
}

export interface SeededOffer {
  readonly offerId: string;
  readonly technician: TestPrincipal;
  readonly technicianId: string;
}

export interface SeededRequest {
  readonly requestId: string;
  readonly contractorId: string;
  readonly offers: readonly SeededOffer[];
}

/**
 * One company, one service request and an open offer for each of `count` technicians (each a
 * registered account in the company with the technician role and every Supply fact eligibility needs).
 */
export async function seedOffers(
  count: number,
  options: { readonly expiresInSeconds?: number } = {},
): Promise<SeededRequest> {
  const staff = await mintPlatformAdmin();
  const created = data<{ id: string }>(
    await api(staff, 'POST', '/manage/contractors', { legal_name: 'Fixture Plumbing LLC' }),
    201,
    'createContractor',
  );
  const technicians: TestPrincipal[] = [];
  for (let i = 0; i < count; i += 1) {
    const technician = await mintPrincipal('homeowner');
    await registerFor(technician);
    technicians.push(technician);
  }
  const response = await post('/fulfillment/offers', {
    contractor_id: created.id,
    tokens: technicians.map((t) => t.token),
    credential_code: FULFILLMENT_CREDENTIAL,
    ...(options.expiresInSeconds === undefined
      ? {}
      : { expires_in_seconds: options.expiresInSeconds }),
  });
  const world = (await response.json()) as {
    request_id: string;
    offers: { offer_id: string; technician_id: string }[];
  };
  return {
    requestId: world.request_id,
    contractorId: created.id,
    offers: world.offers.map((offer, i) => {
      const technician = technicians[i];
      if (technician === undefined) throw new Error('the control server returned an extra offer');
      return { offerId: offer.offer_id, technicianId: offer.technician_id, technician };
    }),
  };
}

export interface FulfillmentRows {
  readonly assignments: number;
  readonly offers: readonly { readonly id: string; readonly state: string }[];
  readonly request_state: string;
}

/** The assignment rows and offer states of a request, straight from the database (counts only). */
export async function fulfillmentRows(requestId: string): Promise<FulfillmentRows> {
  const response = await fetch(
    `${CONTROL_ORIGIN}/fulfillment/rows?request_id=${encodeURIComponent(requestId)}`,
  );
  if (!response.ok) throw new Error(`rows answered ${String(response.status)}`);
  return (await response.json()) as FulfillmentRows;
}
