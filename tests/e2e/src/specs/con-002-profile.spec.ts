import type { Page, Route } from '@playwright/test';

import { API_ORIGIN, CONTRACTOR_ORIGIN, expect, mintPrincipal, test } from '../harness/index.js';

/**
 * FIX-CON-002 in a browser: the company profile and the agreement of the contractor app.
 *
 * Limitation, stated once: the E2E composition of the API stubs every Marketplace Supply route
 * (`stubSupplyRoutes`, refusing database) and has no control to seed a membership or a company, so
 * the profile and the agreement run against a MOCKED API origin that keeps the company's state
 * between calls (the precedent of `con-001-context.spec.ts` and `con-003-roster.spec.ts`). Only the
 * signed-out redirect runs on the real API. What the app decides is a display of the server's
 * answers (the form, the status copy, the role-aware menu); the server's own authorization, version
 * check and fail-closed agreement are proven by `supply-matrix.integration.test.ts`.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const meta = { request_id: '66666666-6666-4666-8666-666666666666' };

// the acceptance is shown in the viewer's own zone
test.use({ timezoneId: 'UTC' });

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const refusal = (code: string, details: Record<string, unknown> = {}) => ({
  error: { code, message: 'x', retryable: false, details },
  meta,
});

interface Agreement {
  status: 'NOT_AVAILABLE' | 'PENDING' | 'ACCEPTED';
  active_version_label: string | null;
  acceptance: { version_label: string; accepted_at: string } | null;
}

/** A company whose state the mock keeps: a save survives a reload, as it does on the server. */
interface World {
  company: { id: string; legal_name: string; version: number };
  agreement: Agreement;
  saves: { body: unknown; key: string | undefined }[];
  accepts: unknown[];
  /** The next save is refused with this status and body instead of applied. */
  refuseSave?: { status: number; body: unknown } | undefined;
}

function newWorld(agreement: Agreement): World {
  return {
    company: { id: ORG, legal_name: 'Acme Plumbing LLC', version: 4 },
    agreement,
    saves: [],
    accepts: [],
  };
}

async function mockServer(page: Page, world: World, role: string): Promise<void> {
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
  await page.route(new RegExp(`${API_ORIGIN}/api/v1/contractors/${ORG}(/.*)?$`), (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/v1/contractors/${ORG}`, '');
    if (request.method() === 'GET' && path === '') {
      return answer(route, 200, { data: world.company, meta });
    }
    if (request.method() === 'GET' && path === '/agreement') {
      return answer(route, 200, {
        data: { contractor_id: ORG, ...world.agreement },
        meta,
      });
    }
    if (request.method() === 'POST' && path === '/profile') {
      const body = request.postDataJSON() as { expected_version: number; legal_name: string };
      world.saves.push({ body, key: request.headers()['idempotency-key'] });
      if (world.refuseSave !== undefined) {
        const refused = world.refuseSave;
        world.refuseSave = undefined;
        return answer(route, refused.status, refused.body);
      }
      if (body.expected_version !== world.company.version) {
        return answer(
          route,
          409,
          refusal('VERSION_CONFLICT', { current_version: world.company.version }),
        );
      }
      world.company = {
        ...world.company,
        legal_name: body.legal_name,
        version: world.company.version + 1,
      };
      return answer(route, 200, { data: world.company, meta });
    }
    if (request.method() === 'POST' && path === '/agreement/acceptance') {
      const body = request.postDataJSON() as { version_label: string };
      world.accepts.push(body);
      if (world.agreement.active_version_label === null) {
        return answer(route, 422, refusal('SUPPLY_AGREEMENT_NOT_AVAILABLE'));
      }
      world.agreement = {
        status: 'ACCEPTED',
        active_version_label: world.agreement.active_version_label,
        acceptance: { version_label: body.version_label, accepted_at: '2026-11-09T15:30:00.000Z' },
      };
      return answer(route, 201, { data: { contractor_id: ORG, ...world.agreement }, meta });
    }
    return route.continue();
  });
}

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function openProfile(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Company profile' })
    .click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole('heading', { name: 'Company profile', level: 1 })).toBeVisible();
}

const NOT_AVAILABLE: Agreement = {
  status: 'NOT_AVAILABLE',
  active_version_label: null,
  acceptance: null,
};

test('AC: signed out, the profile redirects to sign-in and calls nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/profile');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]);
});

test('AC: an administrator edits the profile; the saved name survives a reload', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld(NOT_AVAILABLE);
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openProfile(page);
  const name = page.getByLabel('Legal name of the company');
  await expect(name).toHaveValue('Acme Plumbing LLC');
  await checkAccessibility();
  await name.fill('Acme Plumbing and Heating LLC');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByTestId('profile-saved')).toBeVisible();
  // the save names the version the person read, the new name, and carries an idempotency key
  expect(world.saves).toHaveLength(1);
  expect(world.saves[0]?.body).toEqual({
    expected_version: 4,
    legal_name: 'Acme Plumbing and Heating LLC',
  });
  expect(world.saves[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  await expect(name).toHaveValue('Acme Plumbing and Heating LLC');
  // "Name saved." is not said beside a name that is not saved
  await name.fill('Acme Typed Later LLC');
  await expect(page.getByTestId('profile-saved')).toHaveCount(0);
  // a reload reads the server again and the person is still signed in on the same session storage
  await page.reload();
  await expect(page.getByLabel('Legal name of the company')).toHaveValue(
    'Acme Plumbing and Heating LLC',
  );
  await checkAccessibility();
});

test('AC: a blank name is not sent', async ({ page }) => {
  const world = newWorld(NOT_AVAILABLE);
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openProfile(page);
  await page.getByLabel('Legal name of the company').fill('   ');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByTestId('profile-problem')).toHaveText(
    'Enter the legal name of your company.',
  );
  expect(world.saves).toEqual([]);
});

test('AC: a stale version is not overwritten; the latest is shown with a conflict notice', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld(NOT_AVAILABLE);
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openProfile(page);
  // someone else saved in the meantime
  world.company = { ...world.company, legal_name: 'Acme Renamed Elsewhere LLC', version: 5 };
  await page.getByLabel('Legal name of the company').fill('Acme Mine LLC');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.locator('[data-state="conflict"]')).toBeVisible();
  await checkAccessibility();
  await expect(page.getByLabel('Legal name of the company')).toHaveValue(
    'Acme Renamed Elsewhere LLC',
  );
  expect(world.company.legal_name).toBe('Acme Renamed Elsewhere LLC');
  // what the person typed is not lost
  await expect(page.getByTestId('profile-sent')).toHaveText('You entered: Acme Mine LLC');
});

test('AC: the server refusing the save shows the forbidden state and nothing as saved', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld(NOT_AVAILABLE);
  world.refuseSave = { status: 403, body: refusal('AUTH_FORBIDDEN') };
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openProfile(page);
  await page.getByLabel('Legal name of the company').fill('Acme Other LLC');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.locator('[data-state="forbidden"]')).toContainText(
    'You cannot make this change',
  );
  await expect(page.getByTestId('command-failure')).toBeFocused();
  await expect(page.getByTestId('profile-saved')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: with no agreement version the screen says it is not available and offers nothing to accept', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld(NOT_AVAILABLE);
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openProfile(page);
  const agreement = page.getByTestId('agreement');
  await expect(agreement).toHaveAttribute('data-status', 'NOT_AVAILABLE');
  await expect(agreement.getByText('The agreement is not available yet')).toBeVisible();
  await expect(agreement.getByRole('button')).toHaveCount(0);
  await checkAccessibility();
  expect(world.accepts).toEqual([]);
});

test('AC: an acceptance names its version and when; reloading shows it accepted', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld({
    status: 'PENDING',
    active_version_label: 'FIXTURE-V1',
    acceptance: null,
  });
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openProfile(page);
  const agreement = page.getByTestId('agreement');
  await expect(agreement.getByTestId('agreement-version')).toHaveText('FIXTURE-V1');
  await checkAccessibility();
  await agreement.getByRole('button', { name: 'Accept version FIXTURE-V1' }).click();
  await expect(agreement).toHaveAttribute('data-status', 'ACCEPTED');
  await expect(agreement.getByTestId('agreement-acceptance')).toHaveText(
    'Accepted version FIXTURE-V1 on Nov 9, 2026, 3:30 PM UTC.',
  );
  await expect(agreement.getByRole('button')).toHaveCount(0);
  expect(world.accepts).toEqual([{ version_label: 'FIXTURE-V1' }]);
  await page.reload();
  await expect(page.getByTestId('agreement')).toHaveAttribute('data-status', 'ACCEPTED');
  await checkAccessibility();
});

test('AC: a technician has no profile entry and the page shows the forbidden state without reading the company profile or agreement', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld(NOT_AVAILABLE);
  await mockServer(page, world, 'technician');
  const reads: string[] = [];
  const contractorReads: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(`${API_ORIGIN}/api/`)) return;
    const path = new URL(request.url()).pathname;
    if (path.includes('/contractors/')) contractorReads.push(path);
    if (path.endsWith('/agreement') || path.endsWith('/profile')) reads.push(path);
  });
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Company profile' })).toHaveCount(0);
  // the organization context reads the company once at sign-in; navigating adds no contractor read
  const afterSignIn = contractorReads.length;
  await page.goto('/profile');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  expect(reads).toEqual([]);
  await checkAccessibility();
  // a full page load signs in again from the stored session, so the shell's own context read may
  // repeat; the profile screen itself reads none beyond the one-per-load context reads
  expect(contractorReads.filter((path) => path !== `/api/v1/contractors/${ORG}`)).toEqual([]);
  expect(contractorReads.length - afterSignIn).toBeLessThanOrEqual(1);
});
