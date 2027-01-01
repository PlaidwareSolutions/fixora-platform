import type { Page, Route } from '@playwright/test';

import { API_ORIGIN, CONTRACTOR_ORIGIN, expect, mintPrincipal, test } from '../harness/index.js';

/**
 * FIX-CON-003 in a browser: the technician roster and detail of the contractor app.
 *
 * Limitation, stated once: the E2E composition of the API stubs every Marketplace Supply route
 * (`stubSupplyRoutes`, refusing database) and has no control to seed a membership or a technician,
 * so the roster, the detail and the membership reads run against a MOCKED API origin, the precedent
 * of `ho-003-mocked.spec.ts` and `con-001-context.spec.ts`. Only the signed-out redirect runs on
 * the real API. What the app decides is a display of those answers (status copy, empty and error
 * states, the role-aware menu); organization scoping and refusal are the server's and are proven by
 * the API suites (`supply-matrix.integration.test.ts`, which now carries `listTechnicians`).
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const T1 = '0a1b2c3d-1111-4111-8111-111111111111';
const T2 = '9f8e7d6c-2222-4222-8222-222222222222';
const meta = { request_id: '66666666-6666-4666-8666-666666666666' };

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const refusal = (code: string) => ({
  error: { code, message: 'x', retryable: false, details: {} },
  meta,
});

async function mockContext(page: Page, role: string): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, (route) =>
    answer(route, 200, {
      data: {
        user_id: USER,
        memberships: [
          {
            organization_membership_id: '77777777-7777-4777-8777-777777777777',
            organization_id: ORG,
            started_at: '2026-11-01T00:00:00.000Z',
            role_keys: [role],
          },
        ],
      },
      meta,
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}`, (route) =>
    answer(route, 200, { data: { id: ORG, legal_name: 'Acme Plumbing LLC', version: 1 }, meta }),
  );
}

const technician = (id: string, status: string, approved = false) => ({
  id,
  contractor_id: ORG,
  status,
  created_at: '2026-10-28T18:00:00.000Z',
  profile_started_at: status === 'INVITED' ? null : '2026-10-30T18:00:00.000Z',
  status_changed_at: '2026-11-02T10:00:00.000Z',
  version: 2,
  service_profile_approved: approved,
});

const LIST = new RegExp(`${API_ORIGIN}/api/v1/contractors/${ORG}/technicians(\\?.*)?$`);

async function mockRoster(
  page: Page,
  pages: readonly { technicians: unknown[]; next_after: string | null }[],
  seen: string[] = [],
): Promise<void> {
  await page.route(LIST, (route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    const index = url.searchParams.has('after') ? 1 : 0;
    return answer(route, 200, {
      data: { contractor_id: ORG, ...pages[Math.min(index, pages.length - 1)] },
      meta,
    });
  });
}

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('AC: signed out, the roster redirects to sign-in and calls nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/technicians');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]);
});

test('AC: an administrator sees the roster with server-reported status, and pages it', async ({
  page,
  checkAccessibility,
}) => {
  const seen: string[] = [];
  await mockContext(page, 'contractor_admin');
  await mockRoster(
    page,
    [
      {
        technicians: [technician(T1, 'DOCUMENTS_PENDING'), technician(T2, 'ACTIVE', true)],
        next_after: T2,
      },
      {
        technicians: [technician('1b2c3d4e-3333-4333-8333-333333333333', 'SUSPENDED')],
        next_after: null,
      },
    ],
    seen,
  );
  await signIn(page);
  // the dashboard reads the first technicians too: only what this page asks for is counted
  await expect(page.getByTestId('to-do')).toHaveAttribute('data-phase', /^(complete|incomplete)$/);
  seen.length = 0;
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Technicians' })
    .click();
  await expect(page).toHaveURL(/\/technicians$/);
  await expect(page.getByRole('heading', { name: 'Technicians', level: 1 })).toBeVisible();
  const rows = page.getByTestId('roster-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByTestId('technician-status')).toHaveText('Documents pending');
  await expect(rows.nth(1).getByTestId('technician-status')).toHaveText('Active');
  // the name and its code are two words to the eye as well
  const gap = await rows
    .nth(0)
    .locator('.row-title')
    .evaluate((title) => {
      const name = document.createRange();
      name.selectNodeContents(title.firstChild ?? title);
      const code = title.querySelector('.ref');
      return (code?.getBoundingClientRect().left ?? 0) - name.getBoundingClientRect().right;
    });
  expect(gap).toBeGreaterThan(3);
  await checkAccessibility();
  // the next page is requested with the cursor the server gave, and appended
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(2).getByTestId('technician-status')).toHaveText('Suspended');
  expect(seen[1]).toBe(`?after=${T2}`);
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
});

test('AC: the detail shows status, eligibility and credentials as reported; one section failing leaves the rest', async ({
  page,
  checkAccessibility,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockRoster(page, [{ technicians: [technician(T1, 'REVIEW')], next_after: null }]);
  await page.route(`${API_ORIGIN}/api/v1/technicians/${T1}`, (route) =>
    answer(route, 200, { data: technician(T1, 'REVIEW'), meta }),
  );
  await page.route(`${API_ORIGIN}/api/v1/technicians/${T1}/eligibility`, (route) =>
    answer(route, 200, {
      data: {
        technician_id: T1,
        eligible: false,
        reason_codes: ['NO_ACTIVE_POLICY'],
        policy_name: null,
        policy_version: null,
      },
      meta,
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/technicians/${T1}/credentials`, (route) =>
    answer(route, 200, {
      data: {
        technician_id: T1,
        credentials: [
          {
            id: '88888888-8888-4888-8888-888888888888',
            contractor_id: ORG,
            technician_id: T1,
            kind: 'LICENSE',
            credential_code: 'TRADE_LICENSE',
            status: 'VERIFYING',
            expires_at: null,
            decision_reason_code: null,
            version: 1,
          },
        ],
      },
      meta,
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/technicians/${T1}/skills`, (route) =>
    answer(route, 503, refusal('DATABASE_UNAVAILABLE')),
  );
  await signIn(page);
  await page.goto('/technicians');
  const name = 'Profile started Oct 30, 2026 0a1b2c3d';
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page.getByTestId('technician-status').first()).toHaveText('In review');
  await expect(page.getByTestId('eligibility')).toContainText('Cannot take jobs');
  await expect(page.getByTestId('eligibility')).toContainText('No active policy');
  await expect(page.getByTestId('credential-row')).toContainText('Being checked');
  await expect(
    page.locator('section[aria-label="Skills"] [data-state="unavailable"]'),
  ).toBeVisible();
  await checkAccessibility();
});

test('AC: an empty roster is a calm empty state, not an error', async ({
  page,
  checkAccessibility,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockRoster(page, [{ technicians: [], next_after: null }]);
  await signIn(page);
  await page.goto('/technicians');
  await expect(page.getByRole('heading', { name: 'No technicians yet' })).toBeVisible();
  await expect(page.locator('main [role="alert"]')).toHaveCount(0);
  await expect(page.getByTestId('roster-row')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: a technician-role member has no roster entry, sees the forbidden state and the roster is never requested', async ({
  page,
  checkAccessibility,
}) => {
  const listed: string[] = [];
  page.on('request', (request) => {
    if (LIST.test(request.url())) listed.push(request.url());
  });
  await mockContext(page, 'technician');
  await mockRoster(page, [{ technicians: [technician(T1, 'ACTIVE')], next_after: null }]);
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Technicians' })).toHaveCount(0);
  await page.goto('/technicians');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('roster-row')).toHaveCount(0);
  expect(listed).toEqual([]);
  await checkAccessibility();
});

test('AC: when the server refuses the roster the screen says so calmly and lists nothing', async ({
  page,
}) => {
  await mockContext(page, 'contractor_admin');
  await page.route(LIST, (route) => answer(route, 403, refusal('AUTH_FORBIDDEN')));
  await signIn(page);
  await page.goto('/technicians');
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('roster-row')).toHaveCount(0);
});

test('AC: a failed roster read offers a retry that works', async ({ page }) => {
  await mockContext(page, 'contractor_admin');
  // the dashboard after the sign-in reads the roster too, so it fails until the page has said so
  let down = true;
  await page.route(LIST, (route) => {
    return down
      ? answer(route, 503, refusal('DATABASE_UNAVAILABLE'))
      : answer(route, 200, {
          data: { contractor_id: ORG, technicians: [technician(T1, 'INVITED')], next_after: null },
          meta,
        });
  });
  await signIn(page);
  await page.goto('/technicians');
  await expect(page.locator('main [data-state="unavailable"]')).toBeVisible();
  down = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('technician-status')).toHaveText('Invited');
});

test('a broken technician link says the technician was not found and leads back to the list', async ({
  page,
  checkAccessibility,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockRoster(page, [{ technicians: [technician(T1, 'ACTIVE')], next_after: null }]);
  await page.route(`${API_ORIGIN}/api/v1/technicians/not-an-id**`, (route) =>
    answer(route, 400, refusal('VALIDATION_FAILED')),
  );
  await signIn(page);
  await page.goto('/technicians/not-an-id');
  await expect(page.getByRole('heading', { level: 1, name: 'Technician not found' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Check what you entered');
  await checkAccessibility();
  await page.getByRole('link', { name: 'Back to technicians' }).click();
  await expect(page.getByTestId('roster-row')).toHaveCount(1);
});
