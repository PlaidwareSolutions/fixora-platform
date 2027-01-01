import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-TECH-014: the states of the credential screens that the real server cannot be driven to on
 * demand (an expired credential, an EXPIRING one under the OD-W5-13 placeholder, every alert at
 * once, an unknown reason, a failed read, a failed re-read after a good one, a refusal, 360 px).
 * Every one runs against a MOCKED API origin and every 2xx body served is held to the published
 * contract by the E2E control server (`checkMockedAnswer`; the spec fails on any violation). The
 * journey itself runs UNMOCKED in `tech-014-credentials.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string) => ({
  error: { code, message: 'x', retryable: false, details: {} },
});

const credential = (
  status: string,
  id: string,
  expiresAt: string | null = '2030-01-05T00:00:00Z',
) => ({
  id,
  contractor_id: CONTRACTOR,
  technician_id: TECHNICIAN,
  kind: 'LICENSE',
  credential_code: 'FIXTURE_CODE',
  status,
  expires_at: expiresAt,
  decision_reason_code: null,
  version: 2,
});
const snapshot = (
  over: {
    technician_status?: string;
    credentials?: unknown[];
    eligible?: boolean;
    reason_codes?: string[];
  } = {},
) => ({
  data: {
    technician_id: TECHNICIAN,
    technician_status: over.technician_status ?? 'ACTIVE',
    credentials: over.credentials ?? [
      credential('VERIFIED', 'c0c0c0c0-0000-4000-8000-000000000001'),
    ],
    eligibility: {
      technician_id: TECHNICIAN,
      eligible: over.eligible ?? true,
      reason_codes: over.reason_codes ?? [],
      policy_name: 'supply.technician-compliance',
      policy_version: 1,
    },
  },
});

interface Seen {
  reads: number;
  methods: string[];
}

async function mock(
  page: Page,
  status: (route: Route, read: number) => Promise<void>,
  technicianStatus = 'ACTIVE',
): Promise<Seen> {
  const seen: Seen = { reads: 0, methods: [] };
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    seen.methods.push(method);
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      return answer(route, 200, {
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
      });
    }
    if (/^\/contractors\/[^/]+\/technicians\/me$/.test(path)) {
      return answer(route, 200, {
        data: {
          id: TECHNICIAN,
          contractor_id: CONTRACTOR,
          status: technicianStatus,
          created_at: '2026-10-28T18:00:00.000Z',
          profile_started_at: '2026-10-30T18:00:00.000Z',
          status_changed_at: '2026-11-02T00:00:00Z',
          version: 3,
          service_profile_approved: true,
        },
      });
    }
    if (/^\/contractors\/[^/]+$/.test(path)) {
      return answer(route, 200, {
        data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 },
      });
    }
    if (path === `/technicians/${TECHNICIAN}/my-credential-status` && method === 'GET') {
      seen.reads += 1;
      return status(route, seen.reads);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
  return seen;
}

test('signed-out access to /credentials redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto('/credentials');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Credential alerts (mocked states)', () => {
  test('AC-1 expired: a credential the server says is EXPIRED raises its alert on Today and /credentials', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const seen = await mock(page, (route) =>
      answer(
        route,
        200,
        snapshot({
          credentials: [
            credential('EXPIRED', 'c0c0c0c0-0000-4000-8000-000000000002', '2026-01-01T00:00:00Z'),
          ],
          eligible: false,
          reason_codes: ['CREDENTIAL_NOT_CURRENT'],
        }),
      ),
    );
    for (const route of ['/home', '/credentials']) {
      await page.goto(route);
      const alert = page.getByTestId('credential-alert');
      await expect(alert).toHaveCount(1);
      await expect(alert).toHaveAttribute('data-alert', 'expired');
      await expect(alert).toContainText('Your licence Fixture code has expired.');
      await expect(page.getByTestId('eligibility-answer')).toHaveAttribute(
        'data-eligible',
        'false',
      );
      await checkAccessibility();
    }
    await expect(page.getByTestId('credential-state')).toHaveText('Expired');
    expect(seen.methods.every((m) => m === 'GET')).toBe(true);
  });

  for (const at of ['/home', '/credentials'] as const) {
    test(`the account refused by the credential reading on ${at}: no company is shown; "Try again" reads all`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      let refused = false;
      await mock(page, (route) =>
        refused
          ? answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'))
          : answer(route, 200, snapshot()),
      );
      await page.goto(at);
      await expect(page.getByTestId('credential-status')).toContainText('Can you take new work?');
      await expect(page.locator('main')).toContainText('Acme Heating LLC');
      refused = true;
      await page.getByTestId('credential-refresh').click();
      await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
      await expect(page.locator('main')).not.toContainText('Acme Heating LLC');
      refused = false;
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByTestId('credential-status')).toContainText('Can you take new work?');
      await expect(page.locator('main')).toContainText('Acme Heating LLC');
    });
  }

  test('the account refused by the company reading: said so, not a company without a name', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, (route) => answer(route, 200, snapshot()));
    await page.route(`${API_ORIGIN}/api/v1/contractors/${CONTRACTOR}`, (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
    );
    await page.goto('/credentials');
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('credential-status')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('AC-2: an EXPIRING credential (the server window) shows no alert, no warning, and reads Verified', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, (route) =>
      answer(
        route,
        200,
        snapshot({
          credentials: [
            credential('EXPIRING', 'c0c0c0c0-0000-4000-8000-000000000003', '2026-11-28T00:00:00Z'),
          ],
        }),
      ),
    );
    await page.goto('/credentials');
    const panel = page.getByTestId('credential-status');
    await expect(panel).toHaveAttribute('data-phase', 'success');
    await expect(panel.getByTestId('credential-alerts')).toHaveCount(0);
    await expect(panel.getByTestId('credential-state')).toHaveText('Verified');
    await expect(panel).not.toContainText('EXPIRING');
    await expect(panel).not.toContainText(/soon|days|expiring/i);
    await expect(panel.getByTestId('eligibility-answer')).toHaveAttribute('data-eligible', 'true');
    await checkAccessibility();
    await page.goto('/home');
    await expect(page.getByTestId('credential-status')).toHaveAttribute('data-phase', 'success');
    await expect(page.getByTestId('credential-alerts')).toHaveCount(0);
  });

  test('every alert at once, an unknown reason kept, and the layout holds at 360 px', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await signInAs('homeowner');
    await mock(
      page,
      (route) =>
        answer(
          route,
          200,
          snapshot({
            technician_status: 'SUSPENDED',
            credentials: [
              credential('EXPIRED', 'c0c0c0c0-0000-4000-8000-000000000004'),
              credential('VERIFIED', 'c0c0c0c0-0000-4000-8000-000000000005'),
            ],
            eligible: false,
            reason_codes: ['TECHNICIAN_NOT_ACTIVE', 'ELIGIBILITY_BLOCKED', 'SOMETHING_NEW'],
          }),
        ),
      'SUSPENDED',
    );
    await page.goto('/credentials');
    const alerts = page.getByTestId('credential-alert');
    await expect(alerts).toHaveCount(3);
    expect(await alerts.evaluateAll((els) => els.map((e) => e.getAttribute('data-alert')))).toEqual(
      ['suspended', 'blocked', 'expired'],
    );
    await expect(page.getByRole('heading', { name: 'Needs your attention' })).toBeVisible();
    await expect(page.getByTestId('eligibility-reason')).toHaveCount(3);
    await expect(
      page.locator('[data-testid="eligibility-reason"][data-reason="SOMETHING_NEW"]'),
    ).toHaveText('A reason this app does not recognise. SOMETHING_NEW');
    await expect(page.getByTestId('eligibility-reason-code')).toHaveText('SOMETHING_NEW');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
    await checkAccessibility();
  });

  test('a failed read shows the error with its reference and no state; Check again shows the answer', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const seen = await mock(page, (route, read) =>
      read === 1
        ? answer(route, 503, error('DATABASE_UNAVAILABLE'))
        : answer(route, 200, snapshot()),
    );
    await page.goto('/home');
    const panel = page.getByTestId('credential-status');
    await expect(panel.getByTestId('credential-status-error')).toBeVisible();
    await expect(panel.getByTestId('eligibility-answer')).toHaveCount(0);
    await expect(panel.getByTestId('credential-alerts')).toHaveCount(0);
    await checkAccessibility();
    await panel.getByRole('button', { name: 'Try again' }).click();
    await expect(panel.getByTestId('eligibility-answer')).toHaveAttribute('data-eligible', 'true');
    expect(seen.reads).toBe(2);
  });

  test('a failed re-read after a good one shows no stale "Yes" and no stale alert', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, (route, read) =>
      read === 1
        ? answer(
            route,
            200,
            snapshot({
              credentials: [credential('EXPIRED', 'c0c0c0c0-0000-4000-8000-000000000006')],
            }),
          )
        : answer(route, 503, error('DATABASE_UNAVAILABLE')),
    );
    await page.goto('/credentials');
    const panel = page.getByTestId('credential-status');
    await expect(panel.getByTestId('credential-alert')).toHaveCount(1);
    await expect(panel.getByTestId('eligibility-answer')).toHaveAttribute('data-eligible', 'true');
    await panel.getByTestId('credential-refresh').click();
    await expect(panel.getByTestId('credential-status-error')).toBeVisible();
    await expect(panel.getByTestId('eligibility-answer')).toHaveCount(0);
    await expect(panel.getByTestId('credential-alert')).toHaveCount(0);
    await expect(panel.getByTestId('credential-row')).toHaveCount(0);
    await expect(page.getByTestId('credential-live')).toHaveText('');
  });

  test('a refusal is "not available", never an all-clear', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, (route) => answer(route, 403, error('AUTH_FORBIDDEN')));
    await page.goto('/home');
    const panel = page.getByTestId('credential-status');
    await expect(panel.getByTestId('credential-status-unavailable')).toBeVisible();
    await expect(panel.getByTestId('eligibility-answer')).toHaveCount(0);
    // the profile card is unaffected: it comes from its own read
    await expect(page.getByTestId('technician-status')).toHaveAttribute('data-status', 'ACTIVE');
    await checkAccessibility();
  });
});
