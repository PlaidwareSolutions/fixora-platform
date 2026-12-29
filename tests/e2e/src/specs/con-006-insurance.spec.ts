import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  STORAGE_ORIGIN,
  expect,
  expectPickerFocus,
  mintPrincipal,
  test,
} from '../harness/index.js';

/**
 * FIX-CON-006 in a browser: the insurance screen of the contractor app.
 *
 * Limitation, stated once (as `con-003-roster.spec.ts`): the E2E composition of the API stubs every
 * Marketplace Supply route and has no control to seed a membership or a credential, so the screens
 * run against a MOCKED API origin and a mocked storage origin. Only the signed-out redirect runs on
 * the real API. What the app decides is a display of those answers; organization scoping, refusal,
 * the upload limits and the status are the server's and are proven by the API suites
 * (`supply-matrix.integration.test.ts` carries `listContractorCredentials`).
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const C1 = '88888888-8888-4888-8888-888888888888';
const C2 = '99999999-9999-4999-8999-999999999999';
const EVIDENCE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const meta = { request_id: '66666666-6666-4666-8666-666666666666' };
const LIST = `${API_ORIGIN}/api/v1/contractors/${ORG}/credentials`;
const RECORD = `${API_ORIGIN}/api/v1/contractors/${ORG}/insurance`;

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

const credential = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  contractor_id: ORG,
  technician_id: null,
  kind: 'INSURANCE',
  credential_code: 'FIXTURE_POLICY',
  status: 'SUBMITTED',
  expires_at: '2031-02-03T00:00:00.000Z',
  decision_reason_code: null,
  version: 1,
  ...over,
});

/** The company's credentials, as a mutable server of the spec. */
async function mockList(page: Page, rows: unknown[]): Promise<void> {
  await page.route(LIST, async (route) => {
    return answer(route, 200, { data: { contractor_id: ORG, credentials: rows }, meta });
  });
}

async function mockRecord(page: Page, rows: unknown[]): Promise<void> {
  await page.route(RECORD, async (route) => {
    const body = route.request().postDataJSON() as { credential_code: string };
    const added = credential(C2, { credential_code: body.credential_code, expires_at: null });
    rows.push(added);
    return answer(route, 201, { data: added, meta });
  });
}

async function mockStorage(page: Page, puts: string[]): Promise<void> {
  await page.route(`${STORAGE_ORIGIN}/**`, async (route) => {
    const cors = {
      'access-control-allow-origin': CONTRACTOR_ORIGIN,
      'access-control-allow-methods': 'PUT',
      'access-control-allow-headers': '*',
    };
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: cors });
    }
    puts.push(route.request().method());
    return route.fulfill({ status: 200, headers: cors, body: '' });
  });
}

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const FILE = {
  name: 'certificate.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4 x'),
};

/** The form is closed until asked for, so the list is what the page shows. */
const openForm = (page: Page) => page.getByTestId('add-panel').locator('summary').click();

test('AC: signed out, the insurance page redirects to sign-in and calls nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/insurance');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]);
});

test('AC: expiry shows from the server, only insurance is listed, and a recorded policy starts as the server says', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [
    credential(C1, { expires_at: '2001-01-01T00:00:00.000Z' }),
    credential('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', {
      kind: 'LICENSE',
      credential_code: 'OTHER_ROW',
    }),
  ];
  const posted: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === RECORD)
      posted.push(request.postDataJSON());
  });
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await mockRecord(page, rows);
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Insurance' })
    .click();
  await expect(page).toHaveURL(/\/insurance$/);
  await expect(page.getByRole('heading', { name: 'Insurance', level: 1 })).toBeVisible();
  await expect(page.getByTestId('insurance-row')).toHaveCount(1);
  await expect(page.getByTestId('insurance-expiry')).toHaveText('Expires Jan 1, 2001');
  // the app computes no expiry state: the status is the server's
  await expect(page.getByTestId('insurance-status')).toHaveText('Waiting for review');
  // in the open: a person sees it without opening anything
  await expect(page.getByTestId('insurance-note')).toBeVisible();
  await expect(page.getByTestId('insurance-note')).toContainText('has not published');
  await checkAccessibility();

  await openForm(page);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Record insurance' }).click();
  await expect(page.getByTestId('problem-carrier')).toBeVisible();
  expect(posted).toEqual([]);

  await page.getByLabel('Insurance code').fill('FIXTURE_POLICY_2');
  await page.getByLabel('Insurance company').fill('Fixture Mutual');
  await page.getByLabel('Policy number').fill('FX-1');
  await page.getByLabel('Policy starts on').fill('2026-01-01');
  await page.getByRole('button', { name: 'Record insurance' }).click();
  await expect(page.getByTestId('insurance-row')).toHaveCount(2);
  await expect(page.getByTestId('insurance-expiry').nth(1)).toHaveText('No expiry date recorded');
  expect(posted).toHaveLength(1);
  expect(Object.keys(posted[0] as object).sort()).toEqual([
    'carrier_name',
    'credential_code',
    'effective_at',
    'expires_at',
    'issued_at',
    'policy_number',
  ]);
  await expect(page.getByText(/\bapproved\b|minimum/i)).toHaveCount(0);
  await checkAccessibility();
});

test('insurance whose answer is lost: the list is read again and shows it, and the page says to look there first', async ({
  page,
}) => {
  const rows: unknown[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await page.route(RECORD, async (route) => {
    rows.push(credential(C2));
    return answer(route, 500, {
      error: { code: 'INTERNAL_UNEXPECTED', message: 'x', retryable: false, details: {} },
      meta,
    });
  });
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Insurance' })
    .click();
  await openForm(page);
  await page.getByLabel('Insurance code').fill('FIXTURE_POLICY');
  await page.getByLabel('Insurance company').fill('Fixture Mutual');
  await page.getByLabel('Policy number').fill('FX-1');
  await page.getByLabel('Policy starts on').fill('2026-01-01');
  await page.getByRole('button', { name: 'Record insurance' }).click();
  const said = page.getByTestId('command-failure');
  await expect(said).toContainText('We could not confirm whether this was added');
  await expect(said).toContainText('Check the list above before you send it again.');
  await expect(page.getByTestId('insurance-row')).toHaveCount(1);
  await expect(page.getByLabel('Policy number')).toHaveValue('FX-1');
});

test('a policy is renewed with its own code sent unchanged; Cancel gives the focus back', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [credential(C1, { status: 'EXPIRING' })];
  const posted: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === RECORD)
      posted.push(request.postDataJSON());
  });
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await mockRecord(page, rows);
  await signIn(page);
  await page.goto('/insurance');
  await openForm(page);
  await page.getByLabel('Insurance company').fill('Draft Mutual');
  const renew = page.getByRole('button', { name: 'Renew Fixture policy' });
  await renew.press('Enter');
  const form = page.getByRole('form', { name: 'Renew Fixture policy' });
  await expect(form.getByLabel('Insurance company')).toBeFocused();
  await expect(form.getByLabel('Insurance code')).toHaveCount(0);
  await checkAccessibility();
  await form.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(renew).toBeFocused();

  await renew.click();
  await form.getByLabel('Insurance company').fill('Fixture Mutual');
  await form.getByLabel('Policy number').fill('FX-2');
  await form.getByLabel('Policy starts on').fill('2027-01-01');
  await form.getByRole('button', { name: 'Record insurance' }).click();
  await expect(page.getByTestId('insurance-row')).toHaveCount(2);
  await expect(page.getByTestId('saved')).toBeFocused();
  await expect(page.getByLabel('Insurance company')).toHaveValue('Draft Mutual');
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ credential_code: 'FIXTURE_POLICY', policy_number: 'FX-2' });
});

test('a renewed policy whose answer is lost: the list is read again and shows it, and the form stays as it was', async ({
  page,
}) => {
  const rows: unknown[] = [credential(C1, { status: 'EXPIRING' })];
  const keys: (string | undefined)[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await page.route(RECORD, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    // carried out, its answer lost
    if (keys.length > 1) return answer(route, 201, { data: rows[1], meta });
    rows.push(credential(C2));
    return answer(route, 500, refusal('INTERNAL_UNEXPECTED'));
  });
  await signIn(page);
  await page.goto('/insurance');
  await page.getByRole('button', { name: 'Renew Fixture policy' }).first().click();
  const form = page.getByRole('form', { name: 'Renew Fixture policy' });
  await form.getByLabel('Insurance company').fill('Fixture Mutual');
  await form.getByLabel('Policy number').fill('FX-2');
  await form.getByLabel('Policy starts on').fill('2027-01-01');
  await form.getByRole('button', { name: 'Record insurance' }).click();
  const said = page.getByTestId('command-failure');
  await expect(said).toContainText('We could not confirm whether this was added');
  await expect(said).toContainText('Check the list above before you send it again.');
  await expect(page.getByTestId('insurance-row')).toHaveCount(2);
  await expect(form.getByLabel('Policy number')).toHaveValue('FX-2');
  await form.getByRole('button', { name: 'Record insurance' }).click();
  await expect(page.getByTestId('saved')).toBeVisible();
  await expect(page.getByTestId('insurance-row')).toHaveCount(2);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test('every keyboard stop inside a date field shows the focus, the calendar button included', async ({
  page,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockList(page, []);
  await signIn(page);
  await page.goto('/insurance');
  await openForm(page);
  await expectPickerFocus(page.getByLabel('Policy starts on'));
});

test('AC: a certificate upload ends at received, never approved; unset limits say not available yet', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [credential(C1)];
  const puts: string[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await mockStorage(page, puts);
  let limited = false;
  await page.route(`${API_ORIGIN}/api/v1/credentials/${C1}/evidence-uploads`, (route) => {
    if (limited) return answer(route, 422, refusal('SUPPLY_EVIDENCE_LIMITS_NOT_SET'));
    return answer(route, 201, {
      data: {
        evidence_id: EVIDENCE,
        credential_id: C1,
        upload_url: `${STORAGE_ORIGIN}/bucket/object-one?sig=zq-secret`,
        method: 'PUT',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        required_headers: { 'content-type': 'application/pdf' },
      },
      meta,
    });
  });
  await page.route(
    `${API_ORIGIN}/api/v1/credentials/${C1}/evidence-uploads/${EVIDENCE}/confirm`,
    (route) =>
      answer(route, 200, {
        data: {
          evidence_id: EVIDENCE,
          credential_id: C1,
          processing_status: 'PROCESSED',
          verified: true,
        },
        meta,
      }),
  );
  await signIn(page);
  await page.goto('/insurance');
  await page.getByLabel('Upload a document for Fixture policy').setInputFiles(FILE);
  await expect(page.getByTestId('upload-received')).toHaveText(
    'Document received. It has not been reviewed.',
  );
  expect(puts).toEqual(['PUT']);
  await expect(page.getByTestId('insurance-status')).toHaveAttribute('data-status', 'SUBMITTED');
  await expect(page.getByText(/\bapproved\b/i)).toHaveCount(0);
  expect(page.url()).not.toContain('zq-secret');
  await checkAccessibility();

  limited = true;
  await page.getByLabel('Upload a document for Fixture policy').setInputFiles(FILE);
  await expect(page.getByTestId('upload-problem')).toHaveAttribute('data-problem', 'not_available');
  await expect(page.getByTestId('insurance-row')).toHaveCount(1);
});

test('AC: a technician-role member has no insurance entry, sees the forbidden state and the list is never requested', async ({
  page,
  checkAccessibility,
}) => {
  const listed: string[] = [];
  page.on('request', (request) => {
    if (request.url() === LIST) listed.push(request.url());
  });
  await mockContext(page, 'technician');
  await mockList(page, [credential(C1)]);
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Insurance' })).toHaveCount(0);
  await page.goto('/insurance');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('insurance-row')).toHaveCount(0);
  expect(listed).toEqual([]);
  await checkAccessibility();
});
