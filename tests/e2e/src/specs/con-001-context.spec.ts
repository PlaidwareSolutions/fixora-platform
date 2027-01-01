import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  expect,
  mintPrincipal,
  registerFor,
  TECHNICIAN_WEB_ORIGIN,
  test,
} from '../harness/index.js';

/**
 * FIX-CON-001 in a browser: the contractor app signs a person in through the fixture adapter (the
 * email-code screen is proven by its unit tests and the provider composition) and lands in the
 * organization context the SERVER answers.
 *
 * Real API and database: signed out, a person with no account, a registered person with no
 * membership. Mocked API origin for the two reads the E2E composition cannot produce yet
 * (`getOrganizationMemberships` for a member, `getContractor`: the composition stubs the Supply
 * routes and has no control to seed a membership; the precedent is `ho-003-mocked.spec.ts`).
 * Everything the app decides is a derivation of those answers, so the mocked cases prove it; the
 * server's own authorization is proven by the API suites.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};

const ORG = '33333333-3333-4333-8333-333333333333';
const OTHER_ORG = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

const meta = { request_id: '66666666-6666-4666-8666-666666666666' };

async function mockMemberships(page: Page, memberships: readonly unknown[]): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return answer(route, 200, { data: { user_id: USER, memberships }, meta });
  });
}

const membership = (organization: string, ...roles: string[]) => ({
  organization_membership_id: '77777777-7777-4777-8777-777777777777',
  organization_id: organization,
  started_at: '2026-11-01T00:00:00.000Z',
  role_keys: roles,
});

async function mockCompany(page: Page, legalName: string): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/contractors/*`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const id = route.request().url().split('/').pop() ?? '';
    return answer(route, 200, { data: { id, legal_name: legalName, version: 1 }, meta });
  });
}

async function signInThroughScreen(page: Page, token: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('AC: signed out, a contractor screen redirects to sign-in and calls nothing; the destination is kept', async ({
  page,
  checkAccessibility,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
  await checkAccessibility();
  expect(apiCalls).toEqual([]);
  // signing in takes the person to the screen they asked for
  const principal = await mintPrincipal('homeowner');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('AC: a person with no Fixora account sees the no-organization state, not an error', async ({
  page,
  checkAccessibility,
}) => {
  const principal = await mintPrincipal('homeowner'); // minted, never registered
  await signInThroughScreen(page, principal.token);
  await expect(
    page.getByRole('heading', { name: 'You are not part of a company yet' }),
  ).toBeVisible();
  await expect(page.locator('main [role="alert"]')).toHaveCount(0);
  await expect(page.getByTestId('organization-name')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Dashboard' })).toHaveCount(0);
  // the support link belongs to its sentence: words that flow with it, not a button in the middle
  const support = page.getByRole('main').getByRole('link', { name: 'contact Fixora support' });
  await expect(support).toHaveCSS('display', 'inline');
  await expect(support).toHaveCSS('border-top-width', '0px');
  await checkAccessibility();
});

test('AC: a registered person with no membership sees the no-organization state on the real API', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await registerFor(principal);
  await signInThroughScreen(page, principal.token);
  await expect(
    page.getByRole('heading', { name: 'You are not part of a company yet' }),
  ).toBeVisible();
  await expect(page.getByTestId('organization-name')).toHaveCount(0);
});

test('AC: a contractor administrator lands in their organization, with the role and the navigation', async ({
  page,
  checkAccessibility,
}) => {
  await mockMemberships(page, [membership(ORG, 'contractor_admin')]);
  await mockCompany(page, 'Acme Plumbing LLC');
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('organization-name')).toHaveText('Acme Plumbing LLC');
  await expect(page.getByTestId('organization-role')).toHaveText('Administrator');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link')).toHaveText([
    'Dashboard',
    'Notifications',
    'Jobs', // FIX-CON-009
    'Payouts', // FIX-CON-010
    'Availability', // FIX-CON-008
    'Technicians', // FIX-CON-003
    'Team and roles', // FIX-CON-011
    'Company profile', // FIX-CON-002
    'Service areas', // FIX-CON-007
    'Credentials', // FIX-CON-005
    'Insurance', // FIX-CON-006
    'Support',
  ]);
  await checkAccessibility();
});

test('AC: a technician member sees the role and is pointed to the technician app', async ({
  page,
}) => {
  await mockMemberships(page, [membership(ORG, 'technician')]);
  await mockCompany(page, 'Acme Plumbing LLC');
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await expect(page.getByTestId('organization-role')).toHaveText('Technician');
  await expect(page.getByText('Technician work is in the Fixora technician app.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the technician app' })).toHaveAttribute(
    'href',
    TECHNICIAN_WEB_ORIGIN,
  );
  // the to-do list reads the company's records, so it is the administrator's only
  await expect(page.getByTestId('to-do')).toHaveCount(0);
});

test('the to-do list never says that nothing is waiting while a read failed, and "Try again" reads it', async ({
  page,
  checkAccessibility,
}) => {
  await mockMemberships(page, [membership(ORG, 'contractor_admin')]);
  await mockCompany(page, 'Acme Plumbing LLC');
  const credential = (id: string, kind: string) => ({
    id,
    contractor_id: ORG,
    technician_id: null,
    kind,
    credential_code: `FIXTURE_${kind}`,
    status: 'VERIFIED',
    expires_at: null,
    decision_reason_code: null,
    version: 1,
  });
  const reads: Record<string, unknown> = {
    agreement: {
      contractor_id: ORG,
      status: 'ACCEPTED',
      active_version_label: 'v1',
      acceptance: { version_label: 'v1', accepted_at: '2026-11-09T15:30:00.000Z' },
    },
    credentials: {
      contractor_id: ORG,
      credentials: [credential(USER, 'LICENSE'), credential(OTHER_ORG, 'INSURANCE')],
    },
    'service-zones': {
      contractor_id: ORG,
      zones: [{ trade_id: null, service_region_id: USER, postal_code: null }],
    },
    technicians: {
      contractor_id: ORG,
      technicians: [
        {
          id: USER,
          contractor_id: ORG,
          status: 'ACTIVE',
          created_at: '2026-10-28T18:00:00.000Z',
          profile_started_at: '2026-10-30T18:00:00.000Z',
          status_changed_at: '2026-11-02T10:00:00.000Z',
          version: 2,
          service_profile_approved: true,
        },
      ],
      next_after: null,
    },
    'payment-setup': {
      contractor_id: ORG,
      state: 'READY',
      provider_answered_at: '2026-11-09T15:30:00.000Z',
      next_step: null,
    },
  };
  let failing = true;
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}/*`, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    if (name === 'credentials' && failing) {
      return answer(route, 503, {
        error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
        meta,
      });
    }
    return answer(route, 200, { data: reads[name], meta });
  });
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  const list = page.getByTestId('to-do');
  await expect(list).toHaveAttribute('data-phase', 'incomplete');
  await expect(list).toContainText('We could not check everything just now.');
  await expect(list).not.toContainText('Nothing is waiting');
  await expect(page.getByTestId('to-do-item')).toHaveCount(0);
  failing = false;
  await list.getByRole('button', { name: 'Try again' }).click();
  await expect(list).toHaveAttribute('data-phase', 'complete');
  await expect(list).toContainText('Nothing is waiting for your company');
  await expect(list.getByRole('link', { name: 'See your technicians' })).toHaveAttribute(
    'href',
    '/technicians',
  );
  await checkAccessibility();
});

test('AC: a technician at one company and an administrator at another lands in the administrator company', async ({
  page,
}) => {
  await mockMemberships(page, [
    membership(OTHER_ORG, 'technician'),
    membership(ORG, 'contractor_admin'),
  ]);
  const companyReads: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/contractors/')) companyReads.push(request.url());
  });
  await mockCompany(page, 'Beta Heating LLC');
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await expect(page.getByTestId('organization-name')).toHaveText('Beta Heating LLC');
  await expect(page.getByTestId('organization-role')).toHaveText('Administrator');
  // the dashboard also reads the pages of the company it chose, and never anything of the other one
  expect(companyReads.length).toBeGreaterThan(0);
  expect(
    companyReads.filter((url) => !new RegExp(`/api/v1/contractors/${ORG}(/|\\?|$)`).test(url)),
  ).toEqual([]);
});

test('AC: a membership without a contractor role shows no organization, whatever the organization', async ({
  page,
}) => {
  await mockMemberships(page, [membership(OTHER_ORG, 'homeowner')]);
  const principal = await mintPrincipal('homeowner');
  const companyReads: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/contractors/')) companyReads.push(request.url());
  });
  await signInThroughScreen(page, principal.token);
  await expect(
    page.getByRole('heading', { name: 'You are not part of a company yet' }),
  ).toBeVisible();
  expect(companyReads).toEqual([]);
  // asked again with the same answer: the page says so, and the button keeps the focus
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByTestId('no-org-still')).toContainText('still not part of a company');
  await expect(page.getByRole('button', { name: 'Check again' })).toBeFocused();
  // invited in the meantime: the page can be asked again, without a reload
  await page.unroute(`${API_ORIGIN}/api/v1/me/organization-memberships`);
  await mockMemberships(page, [membership(ORG, 'contractor_admin')]);
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(
    page.getByRole('heading', { name: 'You are not part of a company yet' }),
  ).toHaveCount(0);
});

test('AC: the server refusing the company (not a member of it) shows no organization data', async ({
  page,
}) => {
  await mockMemberships(page, [membership(ORG, 'contractor_admin')]);
  await page.route(`${API_ORIGIN}/api/v1/contractors/*`, (route) =>
    route.request().method() === 'GET'
      ? answer(route, 403, {
          error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} },
        })
      : route.continue(),
  );
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('organization-name')).toHaveCount(0);
  await expect(page.getByTestId('shell-role')).toHaveCount(0);
});

test('a page that could not be read leads to support, also for a technician', async ({ page }) => {
  await mockMemberships(page, [membership(ORG, 'technician')]);
  await page.route(`${API_ORIGIN}/api/v1/contractors/*`, (route) =>
    answer(route, 503, {
      error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
    }),
  );
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await page.getByRole('link', { name: 'contact Fixora support' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Support' })).toBeVisible();
  await expect(page.getByText('The support line is not open yet.')).toBeVisible();
  // a technician is not offered pages they may not open, nor a list their dashboard does not have
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What you can do now' })).toHaveCount(0);
});

test('AC: sign-out ends the session here, and the next person on the tab does not inherit the organization', async ({
  page,
}) => {
  await mockMemberships(page, [membership(ORG, 'contractor_admin')]);
  await mockCompany(page, 'Acme Plumbing LLC');
  const first = await mintPrincipal('homeowner');
  await signInThroughScreen(page, first.token);
  await expect(page.getByTestId('organization-name')).toHaveText('Acme Plumbing LLC');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Acme Plumbing LLC')).toHaveCount(0);
  // a protected screen is no longer reachable
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/sign-in$/);
  // another person, who has no membership, signs in on the same tab
  await page.unroute(`${API_ORIGIN}/api/v1/me/organization-memberships`);
  await mockMemberships(page, []);
  const second = await mintPrincipal('homeowner');
  await page.getByLabel('Test sign-in token (development only)').fill(second.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(
    page.getByRole('heading', { name: 'You are not part of a company yet' }),
  ).toBeVisible();
  await expect(page.getByText('Acme Plumbing LLC')).toHaveCount(0);
});
