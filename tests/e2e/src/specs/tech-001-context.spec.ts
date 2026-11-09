import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  expect,
  mintPrincipal,
  registerFor,
  test,
} from '../harness/index.js';

/**
 * FIX-TECH-001 in the browser. The sign-in, the signed-out redirect, the unregistered state and the
 * "no technician profile" state run against the real API pipeline and PostgreSQL (a registered
 * person who belongs to no organization). The profile states run against a MOCKED API origin for
 * the three self reads (the `ho-003-mocked` precedent): the E2E authorizer cannot seed a Supply
 * technician yet, and the real-data journey belongs to FIX-VS-003's browser half.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';

const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

const memberships = {
  data: {
    user_id: '44444444-4444-4444-8444-444444444444',
    memberships: [
      {
        organization_membership_id: '55555555-5555-4555-8555-555555555555',
        organization_id: CONTRACTOR,
        started_at: '2026-11-01T00:00:00Z',
        role_keys: ['opaque'],
      },
    ],
  },
};

const technician = (status: string, approved = false) => ({
  data: {
    id: TECHNICIAN,
    contractor_id: CONTRACTOR,
    status,
    status_changed_at: '2026-11-02T00:00:00Z',
    version: 3,
    service_profile_approved: approved,
  },
});

interface Mocks {
  readonly self: (route: Route) => Promise<void>;
}

/** Mocks the three self reads; only GET is answered here, a preflight reaches the real API. */
async function mockContext(page: Page, mocks: Mocks): Promise<string[]> {
  const seen: string[] = [];
  const only = (handler: (route: Route) => Promise<void>) => async (route: Route) => {
    if (route.request().method() !== 'GET') return route.continue();
    seen.push(new URL(route.request().url()).pathname);
    return handler(route);
  };
  await page.route(
    `${API_ORIGIN}/api/v1/me/organization-memberships`,
    only((route) => answer(route, 200, memberships)),
  );
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/me`, only(mocks.self));
  await page.route(
    `${API_ORIGIN}/api/v1/contractors/*`,
    only((route) =>
      answer(route, 200, { data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 } }),
    ),
  );
  return seen;
}

test('AC-3: signed-out access redirects to sign-in and calls no API', async ({
  page,
  checkAccessibility,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto('/home');
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible();
  await checkAccessibility();
  expect(calls).toEqual([]);
});

test('the entry screen offers sign-in and is accessible', async ({ page, checkAccessibility }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Fixora for technicians' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await checkAccessibility();
});

test('AC-4: a signed-in person with no technician profile sees a clear state, and only the self reads are called', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  await registerFor(principal);
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`) && request.method() !== 'OPTIONS')
      calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.goto('/home');
  const state = page.locator('[data-state="no_technician_profile"]');
  await expect(state).toBeVisible();
  await expect(state.getByRole('heading', { name: 'No technician profile' })).toBeVisible();
  await expect(page.locator('[data-state="unexpected"], [data-state="forbidden"]')).toHaveCount(0);
  await checkAccessibility();
  expect(calls).toEqual(['GET /api/v1/me/organization-memberships']);
});

test('an unregistered account sees "finish setting up", not an error page', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner'); // minted, never registered
  await page.goto('/home');
  await expect(page.locator('[data-state="not_registered"]')).toBeVisible();
  await expect(page.getByText('Open the invitation your company sent you')).toBeVisible();
  await checkAccessibility();
});

test('AC-1: a signed-in technician sees their company and the status the server reports', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const seen = await mockContext(page, {
    self: (route) => answer(route, 200, technician('DOCUMENTS_PENDING')),
  });
  await page.goto('/home');
  await expect(page.getByRole('heading', { name: 'Acme Heating LLC' })).toBeVisible();
  await expect(page.getByTestId('technician-status')).toHaveText('Documents pending');
  await expect(page.getByTestId('technician-status-code')).toHaveText('DOCUMENTS_PENDING');
  await expect(page.getByTestId('service-profile')).toHaveText('Not approved yet');
  await expect(page.getByTestId('technician-reference')).toHaveText('abcdef12');
  await expect(page.getByRole('list', { name: 'Onboarding progress' })).toBeVisible();
  await expect(page.locator('[aria-current="step"]')).toContainText('Documents pending');
  await checkAccessibility();
  expect(seen).toEqual([
    '/api/v1/me/organization-memberships',
    `/api/v1/contractors/${CONTRACTOR}/technicians/me`,
    `/api/v1/contractors/${CONTRACTOR}`,
  ]);
});

for (const [status, heading] of [
  ['SUSPENDED', 'Suspended'],
  ['REJECTED', 'Not approved'],
] as const) {
  test(`AC-2 (partial): a ${status} technician sees the closed status code and what it means`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mockContext(page, { self: (route) => answer(route, 200, technician(status)) });
    await page.goto('/home');
    await expect(page.getByTestId('technician-status')).toHaveText(heading);
    await expect(page.getByTestId('technician-status')).toHaveAttribute('data-tone', 'blocked');
    await expect(page.getByTestId('technician-status-code')).toHaveText(status);
    await expect(page.getByTestId('technician-status-meaning')).toContainText('Ask your company');
    await checkAccessibility();
  });
}

test('an outage on the self read is a retryable error, never "no technician profile"', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let calls = 0;
  await mockContext(page, {
    self: (route) => {
      calls += 1;
      return calls === 1
        ? answer(route, 503, error('DATABASE_UNAVAILABLE'))
        : answer(route, 200, technician('ACTIVE', true));
    },
  });
  await page.goto('/home');
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible();
  await expect(page.locator('[data-state="no_technician_profile"]')).toHaveCount(0);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('technician-status')).toHaveText('Active');
  await expect(page.getByTestId('service-profile')).toHaveText('Approved');
});

test('a technician not found (unclaimed slot) in an organization is the "no profile" state', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  await page.goto('/home');
  await expect(page.locator('[data-state="no_technician_profile"]')).toBeVisible();
});

test('sign-in through the screen lands on the profile, and sign-out returns to the entry', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await registerFor(principal);
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.locator('[data-state="no_technician_profile"]')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${TECHNICIAN_WEB_ORIGIN}/`);
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await page.goto('/home');
  await expect(page).toHaveURL(/\/sign-in$/);
});
