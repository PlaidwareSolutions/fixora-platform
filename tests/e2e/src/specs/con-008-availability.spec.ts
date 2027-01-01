import type { Page, Route } from '@playwright/test';

import { API_ORIGIN, CONTRACTOR_ORIGIN, expect, mintPrincipal, test } from '../harness/index.js';

/**
 * FIX-CON-008 in a browser: the availability overview of the contractor app (read-only).
 *
 * Limitation, stated once: the E2E composition of the API stubs every Marketplace Supply route
 * (`stubSupplyRoutes`, refusing database) and has no control to seed a membership or a technician,
 * so the roster, the availability and the membership reads run against a MOCKED API origin, the precedent
 * of `ho-003-mocked.spec.ts` and `con-001-context.spec.ts`. Only the signed-out redirect runs on
 * the real API. What the app decides is a display of those answers (window text, empty and error
 * states, the role-aware menu); organization scoping and refusal are the server's and are proven by
 * the API suites (`supply-matrix.integration.test.ts`, which carries `getTechnicianAvailability` and `listTechnicians`).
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
const T3 = '1b2c3d4e-3333-4333-8333-333333333333';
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

const technician = (id: string, status: string) => ({
  id,
  contractor_id: ORG,
  status,
  created_at: '2026-10-28T18:00:00.000Z',
  profile_started_at: '2026-10-30T18:00:00.000Z',
  status_changed_at: '2026-11-02T10:00:00.000Z',
  version: 2,
  service_profile_approved: false,
});

const LIST = new RegExp(`${API_ORIGIN}/api/v1/contractors/${ORG}/technicians(\\?.*)?$`);
const AVAILABILITY = new RegExp(`${API_ORIGIN}/api/v1/technicians/([0-9a-f-]+)/availability$`);

async function mockRoster(page: Page, seen: string[] = []): Promise<void> {
  await page.route(LIST, (route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    return url.searchParams.has('after')
      ? answer(route, 200, {
          data: {
            contractor_id: ORG,
            technicians: [technician(T3, 'SUSPENDED')],
            next_after: null,
          },
          meta,
        })
      : answer(route, 200, {
          data: {
            contractor_id: ORG,
            technicians: [technician(T1, 'ACTIVE'), technician(T2, 'APPROVED')],
            next_after: T2,
          },
          meta,
        });
  });
}

const windows = (id: string, list: { starts_at: string; ends_at: string }[]) => ({
  technician_id: id,
  version: 1,
  windows: list,
});

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// times are shown in the viewer's own zone; these steps read them in one
test.use({ timezoneId: 'UTC' });

test('AC: signed out, availability redirects to sign-in and calls nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/availability');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]);
});

test('AC: an administrator sees each technician windows as supply intent, read-only, and pages', async ({
  page,
  checkAccessibility,
}) => {
  const seen: string[] = [];
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN) && request.method() !== 'GET') {
      if (request.method() !== 'OPTIONS') writes.push(request.url());
    }
  });
  await mockContext(page, 'contractor_admin');
  await mockRoster(page, seen);
  await page.route(AVAILABILITY, (route) => {
    const id = AVAILABILITY.exec(route.request().url())?.[1] ?? '';
    if (id === T1) {
      return answer(route, 200, {
        data: windows(T1, [
          { starts_at: '2026-11-12T08:00:00.000Z', ends_at: '2026-11-12T12:00:00.000Z' },
          { starts_at: '2026-11-10T08:00:00.000Z', ends_at: '2026-11-10T17:00:00.000Z' },
        ]),
        meta,
      });
    }
    return answer(route, 200, { data: windows(id, []), meta });
  });
  await signIn(page);
  // the dashboard reads the first technicians too: only what this page asks for is counted
  await expect(page.getByTestId('to-do')).toHaveAttribute('data-phase', /^(complete|incomplete)$/);
  seen.length = 0;
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Availability' })
    .click();
  await expect(page).toHaveURL(/\/availability$/);
  await expect(page.getByRole('heading', { name: 'Availability', level: 1 })).toBeVisible();
  await expect(page.getByText('It is not a job assignment or a booking.')).toBeVisible();
  const rows = page.getByTestId('availability-row');
  await expect(rows).toHaveCount(2);
  const first = rows.nth(0).getByTestId('window');
  await expect(first).toHaveCount(2);
  await expect(first.nth(0)).toHaveText('Nov 10, 2026, 8:00 AM to 5:00 PM UTC');
  await expect(first.nth(1)).toHaveText('Nov 12, 2026, 8:00 AM to 12:00 PM UTC');
  await expect(rows.nth(1).getByTestId('no-windows')).toBeVisible();
  // read-only: no control that sets anything
  await expect(page.locator('main input, main form, main textarea')).toHaveCount(0);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows).toHaveCount(3);
  expect(seen[0]).toBe('?limit=10');
  expect(seen[1]).toBe(`?limit=10&after=${T2}`);
  expect(writes).toEqual([]);
});

test('AC: one technician failing to load leaves the others, and retry works', async ({
  page,
  checkAccessibility,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockRoster(page);
  let t2 = 0;
  await page.route(AVAILABILITY, (route) => {
    const id = AVAILABILITY.exec(route.request().url())?.[1] ?? '';
    if (id === T2) {
      t2 += 1;
      if (t2 === 1) return answer(route, 503, refusal('DATABASE_UNAVAILABLE'));
    }
    return answer(route, 200, {
      data: windows(id, [
        { starts_at: '2026-11-10T08:00:00.000Z', ends_at: '2026-11-10T17:00:00.000Z' },
      ]),
      meta,
    });
  });
  await signIn(page);
  await page.goto('/availability');
  const rows = page.getByTestId('availability-row');
  await expect(rows.nth(0).getByTestId('window')).toHaveCount(1);
  await expect(rows.nth(1).locator('[data-state="unavailable"]')).toBeVisible();
  await checkAccessibility();
  await rows.nth(1).getByRole('button', { name: 'Try again' }).click();
  await expect(rows.nth(1).getByTestId('window')).toHaveCount(1);
});

test('AC: a company with no technicians sees a calm empty state', async ({
  page,
  checkAccessibility,
}) => {
  await mockContext(page, 'contractor_admin');
  await page.route(LIST, (route) =>
    answer(route, 200, { data: { contractor_id: ORG, technicians: [], next_after: null }, meta }),
  );
  await signIn(page);
  await page.goto('/availability');
  await expect(page.getByRole('heading', { name: 'No technicians yet' })).toBeVisible();
  await expect(page.locator('main [role="alert"]')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: a technician-role member has no entry, sees forbidden, and nothing is requested', async ({
  page,
  checkAccessibility,
}) => {
  const requested: string[] = [];
  page.on('request', (request) => {
    if (LIST.test(request.url()) || AVAILABILITY.test(request.url())) {
      requested.push(request.url());
    }
  });
  await mockContext(page, 'technician');
  await mockRoster(page);
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Availability' })).toHaveCount(0);
  await page.goto('/availability');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('availability-row')).toHaveCount(0);
  expect(requested).toEqual([]);
  await checkAccessibility();
});

test('AC: when the server refuses one technician availability the row says so calmly', async ({
  page,
  checkAccessibility,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockRoster(page);
  await page.route(AVAILABILITY, (route) => answer(route, 403, refusal('AUTH_FORBIDDEN')));
  await signIn(page);
  await page.goto('/availability');
  await expect(
    page.getByTestId('availability-row').first().locator('[data-state="forbidden"]'),
  ).toBeVisible();
  await expect(page.getByTestId('window')).toHaveCount(0);
  await expect(page.getByText("cannot see this technician's availability").first()).toBeVisible();
  await checkAccessibility();
});
