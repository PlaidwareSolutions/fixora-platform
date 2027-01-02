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
 * FIX-CON-005 in a browser: the credential screens of the contractor app.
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
const C3 = '77777777-7777-4777-8777-777777777777';
const EVIDENCE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const meta = { request_id: '66666666-6666-4666-8666-666666666666' };
const LIST = `${API_ORIGIN}/api/v1/contractors/${ORG}/credentials`;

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
  kind: 'LICENSE',
  credential_code: 'FIXTURE_LICENCE',
  status: 'SUBMITTED',
  expires_at: '2031-02-03T00:00:00.000Z',
  decision_reason_code: null,
  version: 1,
  ...over,
});

/** The company's credentials, as a mutable server of the spec. */
async function mockList(page: Page, rows: unknown[]): Promise<void> {
  await page.route(LIST, async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { credential_code: string; kind: string };
      const added = credential(C2, { credential_code: body.credential_code, kind: body.kind });
      rows.push(added);
      return answer(route, 201, { data: added, meta });
    }
    return answer(route, 200, { data: { contractor_id: ORG, credentials: rows }, meta });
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
  name: 'license.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4 x'),
};

/** The form is closed until asked for, so the list is what the page shows. */
const openForm = (page: Page) => page.getByTestId('add-panel').locator('summary').click();

test('AC: signed out, the credentials page redirects to sign-in and calls nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/credentials');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]);
});

test('AC: the list shows the server status words, a rejected credential shows its reason code only, and a renewal is a new credential', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [
    credential(C1, { status: 'REJECTED', decision_reason_code: 'DOCUMENT_UNREADABLE' }),
  ];
  const posted: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === LIST) posted.push(request.postDataJSON());
  });
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Credentials' })
    .click();
  await expect(page).toHaveURL(/\/credentials$/);
  await expect(page.getByRole('heading', { name: 'Credentials', level: 1 })).toBeVisible();
  const first = page.getByTestId('credential-row').first();
  await expect(first.getByTestId('credential-status')).toHaveText('Not accepted');
  await expect(first.getByTestId('rejection-code')).toHaveText('Reason: Document unreadable');
  await expect(first.getByTestId('rejection-code')).toHaveAttribute(
    'data-code',
    'DOCUMENT_UNREADABLE',
  );
  await expect(page.getByTestId('code-hint')).toContainText('has not been published');
  await checkAccessibility();

  // a blank form sends nothing
  await openForm(page);
  await expect(page.getByTestId('code-hint')).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Submit credential' }).click();
  await expect(page.getByTestId('problem-code')).toBeVisible();
  expect(posted).toEqual([]);

  await page.getByLabel('Credential code').fill('FIXTURE_LICENCE');
  await page.getByLabel('License number').fill('N-1');
  await page.getByLabel('Issued by').fill('Fixture board');
  await page.getByLabel(/Country and state/).fill('XX-YY');
  await page.getByRole('button', { name: 'Submit credential' }).click();
  await expect(page.getByTestId('credential-row')).toHaveCount(2);
  await expect(page.getByTestId('saved')).toBeFocused();
  // the new one is the server's SUBMITTED: nothing in the app made it anything else
  await expect(
    page.getByTestId('credential-row').nth(1).getByTestId('credential-status'),
  ).toHaveText('Waiting for review');
  expect(posted).toHaveLength(1);
  // the holder is the path, never a field
  expect(Object.keys(posted[0] as object).sort()).toEqual([
    'credential_code',
    'expires_at',
    'issued_at',
    'kind',
    'license',
  ]);
  await expect(page.getByText(/\bapproved\b/i)).toHaveCount(0);
  await checkAccessibility();
});

test('a credential whose answer is lost: the list is read again and shows it, and the page says to look there first', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [];
  const keys: (string | undefined)[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await page.route(LIST, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const key = route.request().headers()['idempotency-key'];
    keys.push(key);
    // carried out, its answer lost
    if (keys.length > 1) return answer(route, 201, { data: rows[0], meta });
    rows.push(credential(C2));
    return answer(route, 500, refusal('INTERNAL_UNEXPECTED'));
  });
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Credentials' })
    .click();
  await openForm(page);
  await page.getByLabel('Credential code').fill('FIXTURE_LICENCE');
  await page.getByLabel('License number').fill('N-1');
  await page.getByLabel('Issued by').fill('Fixture board');
  await page.getByLabel(/Country and state/).fill('XX-YY');
  await page.getByRole('button', { name: 'Submit credential' }).click();
  const said = page.getByTestId('command-failure');
  await expect(said).toContainText('We could not confirm whether this was added');
  await expect(said).toContainText('Check the list above before you send it again.');
  await expect(page.getByTestId('credential-row')).toHaveCount(1);
  await expect(page.getByLabel('License number')).toHaveValue('N-1');
  await checkAccessibility();
  // the very same one, sent again all the same, is the same request
  await page.getByRole('button', { name: 'Submit credential' }).click();
  await expect(page.getByTestId('saved')).toBeVisible();
  await expect(page.getByTestId('credential-row')).toHaveCount(1);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test('a row is renewed with its own kind and code sent unchanged; Cancel gives the focus back; an open draft is kept', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [
    credential(C1, { status: 'EXPIRING', credential_code: 'FIXTURE_TRADE_LICENSE_9' }),
  ];
  const posted: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === LIST) posted.push(request.postDataJSON());
  });
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await signIn(page);
  await page.goto('/credentials');
  await openForm(page);
  await page.getByLabel('Credential code').fill('FIXTURE_DRAFT');

  const renew = page.getByRole('button', { name: 'Renew Fixture trade license 9' });
  await renew.press('Enter');
  const form = page.getByRole('form', { name: 'Renew Fixture trade license 9' });
  await expect(form.getByLabel('License number')).toBeFocused();
  await expect(page.getByTestId('add-panel')).toBeHidden();
  await expect(form.getByLabel('Credential code')).toHaveCount(0);
  await checkAccessibility();

  await form.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(form).toHaveCount(0);
  await expect(renew).toBeFocused();
  await expect(page.getByLabel('Credential code')).toHaveValue('FIXTURE_DRAFT');
  expect(posted).toEqual([]);

  await renew.click();
  await form.getByLabel('License number').fill('N-2');
  await form.getByLabel('Issued by').fill('Fixture board');
  await form.getByLabel(/Country and state/).fill('XX-YY');
  await form.getByRole('button', { name: 'Submit credential' }).click();
  // a new credential beside the earlier one, which stays as it was
  await expect(page.getByTestId('credential-row')).toHaveCount(2);
  await expect(page.getByTestId('credential-status')).toHaveText([
    'Expires soon',
    'Waiting for review',
  ]);
  await expect(form).toHaveCount(0);
  // the result has the focus, and the draft of the other form is still there
  await expect(page.getByTestId('saved')).toBeFocused();
  await expect(page.getByTestId('saved')).toHaveText(
    'Fixture trade license 9 is recorded. It has not been reviewed.',
  );
  await expect(page.getByLabel('Credential code')).toHaveValue('FIXTURE_DRAFT');
  await checkAccessibility();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ kind: 'LICENSE', credential_code: 'FIXTURE_TRADE_LICENSE_9' });
});

test('a renewal whose answer is lost: the list is read again and shows it, and the form stays as it was', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [
    credential(C1, { status: 'EXPIRING', credential_code: 'FIXTURE_TRADE_LICENSE_9' }),
  ];
  const keys: (string | undefined)[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await page.route(LIST, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    // carried out, its answer lost
    if (keys.length > 1) return answer(route, 201, { data: rows[1], meta });
    rows.push(credential(C2, { credential_code: 'FIXTURE_TRADE_LICENSE_9' }));
    return answer(route, 500, refusal('INTERNAL_UNEXPECTED'));
  });
  await signIn(page);
  await page.goto('/credentials');
  await page.getByRole('button', { name: 'Renew Fixture trade license 9' }).first().click();
  const form = page.getByRole('form', { name: 'Renew Fixture trade license 9' });
  await form.getByLabel('License number').fill('N-2');
  await form.getByLabel('Issued by').fill('Fixture board');
  await form.getByLabel(/Country and state/).fill('XX-YY');
  await form.getByRole('button', { name: 'Submit credential' }).click();
  const said = page.getByTestId('command-failure');
  await expect(said).toContainText('We could not confirm whether this was added');
  await expect(said).toContainText('Check the list above before you send it again.');
  await expect(page.getByTestId('credential-row')).toHaveCount(2);
  await expect(form.getByLabel('License number')).toHaveValue('N-2');
  await checkAccessibility();
  // the very same one, sent again all the same, is the same request
  await form.getByRole('button', { name: 'Submit credential' }).click();
  await expect(page.getByTestId('saved')).toBeVisible();
  await expect(page.getByTestId('credential-row')).toHaveCount(2);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test('a renewal whose answer was lost stays the same request after another one was sent', async ({
  page,
}) => {
  const rows: unknown[] = [
    credential(C1, { status: 'EXPIRING', credential_code: 'FIXTURE_TRADE_LICENSE_9' }),
  ];
  const keys: (string | undefined)[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await page.route(LIST, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const key = route.request().headers()['idempotency-key'];
    const known = keys.indexOf(key);
    if (known >= 0) return answer(route, 201, { data: rows[known + 1], meta });
    keys.push(key);
    const added = credential(keys.length === 1 ? C2 : C3, {
      credential_code: 'FIXTURE_TRADE_LICENSE_9',
    });
    rows.push(added);
    // the first one is carried out, its answer lost
    return keys.length === 1
      ? answer(route, 500, refusal('INTERNAL_UNEXPECTED'))
      : answer(route, 201, { data: added, meta });
  });
  await signIn(page);
  await page.goto('/credentials');
  const form = page.getByRole('form', { name: 'Renew Fixture trade license 9' });
  const send = async (license: string) => {
    await page.getByRole('button', { name: 'Renew Fixture trade license 9' }).first().click();
    await form.getByLabel('License number').fill(license);
    await form.getByLabel('Issued by').fill('Fixture board');
    await form.getByLabel(/Country and state/).fill('XX-YY');
    await form.getByRole('button', { name: 'Submit credential' }).click();
  };
  await send('N-2');
  await expect(page.getByTestId('command-failure')).toBeVisible();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await send('N-3');
  await expect(page.getByTestId('saved')).toBeVisible();
  await expect(page.getByTestId('credential-row')).toHaveCount(3);
  await send('N-2');
  await expect(form).toHaveCount(0);
  await expect(page.getByTestId('saved')).toBeVisible();
  await expect(page.getByTestId('credential-row')).toHaveCount(3);
  expect(keys).toHaveLength(2);
});

test('a renewal is sent under its own key, and no other row opens until its answer is in', async ({
  page,
}) => {
  const rows: unknown[] = [
    credential(C1, { credential_code: 'FIXTURE_ONE', kind: 'OTHER' }),
    credential(C2, { credential_code: 'FIXTURE_TWO', kind: 'OTHER' }),
  ];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  const sent: { code: string; key: string | undefined }[] = [];
  let answerNow: () => void = () => undefined;
  let held: Promise<void> | undefined;
  await page.route(LIST, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const body = request.postDataJSON() as { credential_code: string };
    sent.push({ code: body.credential_code, key: request.headers()['idempotency-key'] });
    await held;
    return answer(route, 422, refusal('VALIDATION_FAILED'));
  });
  await signIn(page);
  await page.goto('/credentials');
  const submit = async (scope: ReturnType<Page['getByRole']>) => {
    await scope.getByRole('button', { name: 'Submit credential' }).click();
    await expect(scope.getByTestId('submit-problem')).toBeVisible();
  };
  // the add form fails first and keeps its key
  await openForm(page);
  const add = page.getByRole('form', { name: 'Add a credential' });
  await add.getByLabel('Kind').selectOption('OTHER');
  await add.getByLabel('Credential code').fill('FIXTURE_NEW');
  await submit(add);

  const one = page.getByRole('form', { name: 'Renew Fixture one' });
  const two = page.getByRole('form', { name: 'Renew Fixture two' });
  const renewTwo = page.getByRole('button', { name: 'Renew Fixture two' });
  await page.getByRole('button', { name: 'Renew Fixture one' }).click();
  held = new Promise((resolve) => {
    answerNow = resolve;
  });
  await one.getByRole('button', { name: 'Submit credential' }).click();
  await expect(renewTwo).toHaveAttribute('aria-disabled', 'true');
  await renewTwo.press('Enter');
  await expect(renewTwo).toBeFocused();
  await expect(two).toHaveCount(0);
  answerNow();
  held = undefined;
  // the failure is in sight, and only now does another row open
  await expect(one.getByTestId('submit-problem')).toBeVisible();
  await expect(renewTwo).not.toHaveAttribute('aria-disabled');
  await submit(one);
  await renewTwo.click();
  await submit(two);

  const keys = (code: string) => sent.filter((s) => s.code === code).map((s) => s.key);
  const [added] = keys('FIXTURE_NEW');
  const [first, again] = keys('FIXTURE_ONE');
  const [second] = keys('FIXTURE_TWO');
  expect([added, first, second].every((key) => key !== undefined && key !== '')).toBe(true);
  // the same submission again keeps its key; another one never borrows it
  expect(again).toBe(first);
  expect(new Set([added, first, second]).size).toBe(3);
});

test('every keyboard stop inside a date field shows the focus, the calendar button included', async ({
  page,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockList(page, []);
  await signIn(page);
  await page.goto('/credentials');
  await openForm(page);
  await expectPickerFocus(page.getByLabel('Issued on (optional)'));
  await expectPickerFocus(page.getByLabel('Expires on (optional)'));
});

test('AC: finishing an upload says the document was received and never shows the credential as approved', async ({
  page,
  checkAccessibility,
}) => {
  const rows: unknown[] = [credential(C1)];
  const puts: string[] = [];
  const calls: string[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, rows);
  await mockStorage(page, puts);
  await page.route(`${API_ORIGIN}/api/v1/credentials/${C1}/evidence-uploads`, (route) => {
    calls.push('request');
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
    (route) => {
      calls.push('confirm');
      return answer(route, 200, {
        data: {
          evidence_id: EVIDENCE,
          credential_id: C1,
          processing_status: 'PROCESSED',
          verified: true,
        },
        meta,
      });
    },
  );
  await signIn(page);
  await page.goto('/credentials');
  await page.getByLabel('Upload a document for Fixture license').setInputFiles(FILE);
  await expect(page.getByTestId('upload-received')).toHaveText(
    'Document received. It has not been reviewed.',
  );
  expect(calls).toEqual(['request', 'confirm']);
  expect(puts).toEqual(['PUT']);
  // the status is still the server's: submitted, not approved, not verified
  await expect(page.getByTestId('credential-status')).toHaveText('Waiting for review');
  await expect(page.getByTestId('credential-status')).toHaveAttribute('data-status', 'SUBMITTED');
  await expect(page.getByText(/\bapproved\b/i)).toHaveCount(0);
  expect(page.url()).not.toContain('zq-secret');
  await checkAccessibility();
});

test('AC: with the upload limits not set the screen says upload is not available yet and keeps the credential', async ({
  page,
  checkAccessibility,
}) => {
  await mockContext(page, 'contractor_admin');
  await mockList(page, [credential(C1)]);
  await page.route(`${API_ORIGIN}/api/v1/credentials/${C1}/evidence-uploads`, (route) =>
    answer(route, 422, refusal('SUPPLY_EVIDENCE_LIMITS_NOT_SET')),
  );
  await signIn(page);
  await page.goto('/credentials');
  await page.getByLabel('Upload a document for Fixture license').setInputFiles(FILE);
  await expect(page.getByTestId('upload-problem')).toHaveAttribute('data-problem', 'not_available');
  await expect(page.getByTestId('upload-problem')).toContainText('not available yet');
  await expect(page.getByTestId('credential-row')).toHaveCount(1);
  await checkAccessibility();
});

test('AC: a technician-role member has no credentials entry, sees the forbidden state and the list is never requested', async ({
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
  await expect(page.getByRole('link', { name: 'Credentials' })).toHaveCount(0);
  await page.goto('/credentials');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('credential-row')).toHaveCount(0);
  expect(listed).toEqual([]);
  await checkAccessibility();
});

test('AC: when the server refuses the list the screen says so calmly and lists nothing', async ({
  page,
}) => {
  await mockContext(page, 'contractor_admin');
  await page.route(LIST, (route) => answer(route, 403, refusal('AUTH_FORBIDDEN')));
  await signIn(page);
  await page.goto('/credentials');
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('credential-row')).toHaveCount(0);
});

test('an upload whose answer cannot be read is not confirmed; trying again asks with the same key and adds no second document', async ({
  page,
  checkAccessibility,
}) => {
  const puts: string[] = [];
  const requests: (string | undefined)[] = [];
  const confirms: (string | undefined)[] = [];
  await mockContext(page, 'contractor_admin');
  await mockList(page, [credential(C1)]);
  await mockStorage(page, puts);
  await page.route(`${API_ORIGIN}/api/v1/credentials/${C1}/evidence-uploads`, (route) => {
    requests.push(route.request().headers()['idempotency-key']);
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
    (route) => {
      confirms.push(route.request().headers()['idempotency-key']);
      // the server recorded the document each time; its first two answers arrive without content
      return confirms.length <= 2
        ? answer(route, 200, {})
        : answer(route, 200, {
            data: {
              evidence_id: EVIDENCE,
              credential_id: C1,
              processing_status: 'UPLOADED',
              verified: true,
            },
            meta,
          });
    },
  );
  await signIn(page);
  await page.goto('/credentials');
  const field = page.getByLabel('Upload a document for Fixture license');
  await field.setInputFiles(FILE);
  const notice = page.getByTestId('upload-unconfirmed');
  await expect(notice).toContainText('We could not confirm whether Fixora received this document.');
  await expect(page.getByTestId('upload-received')).toHaveCount(0);
  await checkAccessibility();
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => confirms.length).toBe(2);
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('upload-received')).toBeVisible();
  await expect(notice).toHaveCount(0);
  // one request, one file, one key for every confirmation
  expect(requests).toHaveLength(1);
  expect(puts).toEqual(['PUT']);
  expect(confirms).toHaveLength(3);
  expect(new Set(confirms).size).toBe(1);
});
