import { randomUUID } from 'node:crypto';

import { API_ORIGIN } from './ports.js';
import {
  type TestPrincipal,
  addHouseholdMember,
  drainOutbox,
  grantPlatformAdmin,
  mintPrincipal,
} from './control.js';

/**
 * API-side helpers of the property-onboarding suites (FIX-HO-002 D11; FIX-HO-003 reuses them). Every
 * helper goes through the real HTTP API with the principal's own token, never a table write:
 * the only seeded rows are the two control-server fixtures (`platform_admin` assignment, household
 * member) documented in `control.ts`. Fixture ZIP codes are the three FIX-HOME-006 already uses; the
 * fixture addresses use invented street names and no corridor place name.
 */

/** The fixture ZIPs: two inside the opened fixture zone, one covered by no region. */
export const FIXTURE_ZIPS = Object.freeze({
  open: Object.freeze(['99701', '99702'] as const),
  uncovered: '99799',
});

/** An invented in-zone address (the payload shape of `PropertyAddressRequest`). */
export const FIXTURE_ADDRESS = Object.freeze({
  line1: '100 Fixture Row',
  line2: null,
  city: 'Fixtureville',
  region_code: 'XX',
  postal_code: FIXTURE_ZIPS.open[0],
  country_code: 'US',
});

export interface ApiAnswer<T = unknown> {
  readonly status: number;
  readonly body: { readonly data?: T; readonly error?: { readonly code?: string } };
}

/** One call to the API with a principal's token; mutations carry a fresh idempotency key. */
export async function api<T = unknown>(
  principal: TestPrincipal,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
  idempotencyKey: string = randomUUID(),
): Promise<ApiAnswer<T>> {
  const response = await fetch(`${API_ORIGIN}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${principal.token}`,
      'content-type': 'application/json',
      ...(method !== 'GET' ? { 'idempotency-key': idempotencyKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text === '' ? {} : (JSON.parse(text) as ApiAnswer<T>['body']),
  };
}

function expectStatus(answer: ApiAnswer, allowed: readonly number[], what: string): void {
  if (!allowed.includes(answer.status)) {
    throw new Error(`${what} answered ${String(answer.status)}`);
  }
}

/** Registers the principal's account and lets the API verify it (`GET /me` runs the verifier). */
export async function registerFor(principal: TestPrincipal): Promise<void> {
  expectStatus(await api(principal, 'POST', '/registrations'), [200, 201], 'registerUser');
  expectStatus(await api(principal, 'GET', '/me'), [200], 'getCurrentUserContext');
}

/** Registers, accepts the placeholder terms and creates the household; returns its id. */
export async function createHouseholdFor(principal: TestPrincipal): Promise<string> {
  await registerFor(principal);
  expectStatus(
    await api(principal, 'POST', '/me/terms-acceptances', {
      document_type: 'terms_of_service',
      version: 'placeholder-1-not-for-release',
    }),
    [200, 201],
    'acceptTerms',
  );
  const created = await api<{ household_id: string }>(principal, 'POST', '/households');
  expectStatus(created, [200, 201], 'createHousehold');
  const id = created.body.data?.household_id;
  if (id === undefined) throw new Error('createHousehold returned no household');
  return id;
}

/** A registered `platform-admin` principal holding the platform_admin role. */
export async function mintPlatformAdmin(): Promise<TestPrincipal> {
  const principal = await mintPrincipal('platform-admin');
  await registerFor(principal);
  await grantPlatformAdmin(principal);
  return principal;
}

/** A registered homeowner added to `householdId` as a plain member (no invitation; see control.ts). */
export async function mintMember(householdId: string): Promise<TestPrincipal> {
  const member = await mintPrincipal('homeowner');
  await registerFor(member);
  await addHouseholdMember(householdId, member);
  return member;
}

interface RegionRow {
  readonly service_region_id: string;
  readonly status: string;
  readonly version: number;
  readonly postal_codes: readonly string[];
}

async function readRegion(admin: TestPrincipal): Promise<RegionRow> {
  const markets = await api<{
    markets: readonly { readonly service_regions: readonly RegionRow[] }[];
  }>(admin, 'GET', '/manage/markets');
  expectStatus(markets, [200], 'listMarkets');
  const region = markets.body.data?.markets[0]?.service_regions[0];
  if (region === undefined) throw new Error('the seeded placeholder service region is missing');
  return region;
}

/**
 * Opens the fixture zone through the FIX-HOME-006 privileged commands, idempotently: the seeded
 * placeholder region gets the two fixture ZIPs and is opened. Safe to call from every spec's
 * `beforeAll`; a region already open with that coverage is left alone. (The seeded community keeps
 * its name: no contract operation attributes ZIPs to a community, only renames it.)
 */
export async function ensureFixtureZone(): Promise<void> {
  const admin = await mintPlatformAdmin();
  let region = await readRegion(admin);
  const covered = [...FIXTURE_ZIPS.open];
  const sameCoverage =
    region.postal_codes.length === covered.length &&
    covered.every((zip) => region.postal_codes.includes(zip));
  if (!sameCoverage) {
    expectStatus(
      await api(admin, 'POST', `/manage/service-regions/${region.service_region_id}/coverage`, {
        expected_version: region.version,
        postal_codes: covered,
      }),
      [200],
      'updateServiceRegionCoverage',
    );
    region = await readRegion(admin);
  }
  if (region.status !== 'OPEN') {
    expectStatus(
      await api(admin, 'POST', `/manage/service-regions/${region.service_region_id}/open`, {
        expected_version: region.version,
      }),
      [200],
      'openServiceRegion',
    );
  }
}

/** Creates a property through the API, then drains the outbox so the real consumer grants access. */
export async function createPropertyFor(
  principal: TestPrincipal,
  householdId: string,
  address: typeof FIXTURE_ADDRESS | null = FIXTURE_ADDRESS,
): Promise<string> {
  const created = await api<{ property_id: string }>(principal, 'POST', '/properties', {
    household_id: householdId,
    address,
  });
  expectStatus(created, [201], 'createProperty');
  const id = created.body.data?.property_id;
  if (id === undefined) throw new Error('createProperty returned no property');
  await drainOutbox();
  return id;
}

/** The effective consent statuses of the principal (`getEffectiveConsent`). */
export async function getEffectiveConsent(
  principal: TestPrincipal,
): Promise<readonly { consent_type: string; scope: string; status: string }[]> {
  const answer = await api<{
    consents: readonly { consent_type: string; scope: string; status: string }[];
  }>(principal, 'GET', '/me/consents');
  expectStatus(answer, [200], 'getEffectiveConsent');
  return answer.body.data?.consents ?? [];
}
