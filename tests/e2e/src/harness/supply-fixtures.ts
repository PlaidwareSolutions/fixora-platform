import {
  type ApiAnswer,
  FIXTURE_ZIPS,
  api,
  ensureFixtureZone,
  mintPlatformAdmin,
  registerFor,
} from './home-fixtures.js';
import { type TestPrincipal, emailOf, mintPrincipal } from './control.js';
import { CONTROL_ORIGIN } from './ports.js';

/**
 * Fixtures of the technician onboarding browser journey (FIX-VS-003 part 2a; closes FIX-CON-004
 * hand-off H-D, the harness gap the G-4 lane recorded). Every helper goes through the REAL HTTP
 * API with a principal's own token and the real authoriser, exactly as the Part 1 integration suite
 * does: a platform-admin principal (the control server's one seeded row, as `mintPlatformAdmin`)
 * creates a company through `createContractor`, invites its administrator through
 * `inviteToOrganization`, and the administrator accepts the link through
 * `acceptOrganizationInvitation`. No membership, company or invitation row is written by the
 * harness. The only control-server fixtures are the two test-only ones the E2E composition adds:
 * `activateFixturePolicy` (a FIXTURE technician compliance version authored through Trust & Risk's
 * own commands; opaque codes, no founder value) and `placeBlock` (one staff block).
 */

// the caller names the shape of the answer it reads, as `api<T>` does for its own callers
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function data<T>(answer: ApiAnswer, status: number | readonly number[], what: string): T {
  const allowed = typeof status === 'number' ? [status] : status;
  if (!allowed.includes(answer.status)) {
    throw new Error(
      `${what} answered ${String(answer.status)} ${answer.body.error?.code ?? ''}`.trim(),
    );
  }
  return answer.body.data as T;
}

export interface Company {
  /** Platform staff: independent of the company (invariant 4). */
  readonly staff: TestPrincipal;
  /** The company's administrator, a registered account holding `contractor_admin`. */
  readonly admin: TestPrincipal;
  readonly organizationId: string;
}

/** The token of a one-time link `/organization-invitations/accept#token=...`. */
export function tokenOf(link: string): string {
  const marker = '#token=';
  const at = link.indexOf(marker);
  if (at < 0) throw new Error('not an invitation link');
  return link.slice(at + marker.length);
}

/**
 * Seeds a contractor administrator: staff creates the company and issues the administrator's link,
 * the administrator (a registered, email-verified account) accepts it. Returns the three principals'
 * facts; the staff principal stays signed in for the later decisions.
 */
export async function seedContractorAdmin(legalName = 'Fixture Heating LLC'): Promise<Company> {
  const staff = await mintPlatformAdmin();
  const created = data<{ id: string }>(
    await api(staff, 'POST', '/manage/contractors', { legal_name: legalName }),
    201,
    'createContractor',
  );
  const admin = await mintPrincipal('homeowner');
  await registerFor(admin);
  const issued = data<{ acceptance_link: string }>(
    await api(staff, 'POST', `/organizations/${created.id}/invitations`, {
      role_keys: ['contractor_admin'],
      invited_email: emailOf(admin),
    }),
    201,
    'inviteToOrganization',
  );
  data(
    await api(admin, 'POST', '/organization-invitations/accept', {
      token: tokenOf(issued.acceptance_link),
    }),
    200,
    'acceptOrganizationInvitation',
  );
  return { staff, admin, organizationId: created.id };
}

/** Opens the fixture region, then confirms the company's service zone (geography by route). */
export async function confirmServiceZone(company: Company): Promise<void> {
  await ensureFixtureZone();
  const markets = data<{
    markets: readonly { service_regions: readonly { service_region_id: string }[] }[];
  }>(await api(company.staff, 'GET', '/manage/markets'), 200, 'listMarkets');
  const region = markets.markets[0]?.service_regions[0]?.service_region_id;
  if (region === undefined) throw new Error('the seeded placeholder region is missing');
  const before = data<{ version: number }>(
    await api(company.admin, 'GET', `/contractors/${company.organizationId}/service-zones`),
    200,
    'getContractorServiceZones',
  );
  data(
    await api(company.admin, 'POST', `/contractors/${company.organizationId}/service-zones`, {
      expected_version: before.version,
      zones: [{ service_region_id: region, postal_code: FIXTURE_ZIPS.open[0] }],
    }),
    200,
    'setContractorServiceZones',
  );
}

/** A FIXTURE technician compliance version with these opaque codes (control server; no real value). */
export async function activateFixturePolicy(codes: readonly string[]): Promise<void> {
  const response = await fetch(`${CONTROL_ORIGIN}/supply/fixture-policy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ codes }),
  });
  if (response.status !== 204)
    throw new Error(`fixture policy answered ${String(response.status)}`);
}

/** One staff block on a technician, recorded by the staff principal; returns the block id. */
export async function placeBlock(staff: TestPrincipal, technicianId: string): Promise<string> {
  const response = await fetch(`${CONTROL_ORIGIN}/supply/blocks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: staff.token, technician_id: technicianId }),
  });
  if (response.status !== 201) throw new Error(`block answered ${String(response.status)}`);
  return ((await response.json()) as { block_id: string }).block_id;
}

/**
 * The onboarding step gate: the real gate fails closed (the step policies are OD-W3-10, undefined);
 * `true` switches the E2E composition to a fixture "allow", as the Part 1 suite's harness gate does.
 */
export async function setStepGateFixture(allow: boolean): Promise<void> {
  const response = await fetch(`${CONTROL_ORIGIN}/supply/step-gate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ allow }),
  });
  if (response.status !== 204) throw new Error(`step gate answered ${String(response.status)}`);
}
