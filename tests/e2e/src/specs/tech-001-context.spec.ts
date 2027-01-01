import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  mintPrincipal,
  registerFor,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { anotherTab, expectSaidElsewhere } from '../harness/other-tab.js';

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
    created_at: '2026-10-28T18:00:00.000Z',
    profile_started_at: '2026-10-30T18:00:00.000Z',
    status_changed_at: '2026-11-02T00:00:00Z',
    version: 3,
    service_profile_approved: approved,
  },
});

/** FIX-TECH-014: a clear credential status of the mocked technician (contract-checked when served). */
const credentialStatus = {
  data: {
    technician_id: TECHNICIAN,
    technician_status: 'DOCUMENTS_PENDING',
    credentials: [],
    eligibility: {
      technician_id: TECHNICIAN,
      eligible: false,
      reason_codes: ['TECHNICIAN_NOT_ACTIVE'],
      policy_name: null,
      policy_version: null,
    },
  },
};

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

interface Mocks {
  readonly self: (route: Route) => Promise<void>;
  readonly credentials?: (route: Route) => Promise<void>;
  readonly company?: (route: Route) => Promise<void>;
}

const companyAnswer = (route: Route): Promise<void> =>
  answer(route, 200, { data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 } });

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
  // FIX-TECH-014: the home screen also reads the technician's own credential status; the body is
  // held to the published contract (an older spec serving a read the screen added)
  await page.route(
    `${API_ORIGIN}/api/v1/technicians/*/my-credential-status`,
    only(async (route) => {
      if (mocks.credentials !== undefined) return mocks.credentials(route);
      const body = credentialStatus;
      await checkMockedAnswer(route.request(), 200, body);
      return answer(route, 200, body);
    }),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/contractors/*`,
    only((route) => (mocks.company ?? companyAnswer)(route)),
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
  await expect(page.getByRole('heading', { name: 'Acme Heating LLC', exact: true })).toBeVisible();
  await expect(page.getByTestId('technician-status')).toHaveText('Documents pending');
  await expect(page.getByTestId('technician-status')).toHaveAttribute(
    'data-status',
    'DOCUMENTS_PENDING',
  );
  await expect(page.getByTestId('service-profile')).toHaveText('Not approved yet');
  await expect(page.getByTestId('technician-reference')).toHaveText('abcdef12');
  await expect(page.getByTestId('technician-status-next')).toContainText('Ask your company');
  // one card for the company, and the server's own word for the status is not shown to the technician
  await expect(page.locator('main article')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: /Acme Heating LLC/ })).toHaveCount(1);
  await expect(page.locator('main article').getByTestId('credential-status')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('DOCUMENTS_PENDING');
  await expect(page.getByRole('list', { name: 'Your steps with Fixora' })).toBeVisible();
  await expect(page.locator('[aria-current="step"]')).toHaveText('Documents (now)');
  await checkAccessibility();
  expect(seen).toEqual([
    '/api/v1/me/organization-memberships',
    `/api/v1/contractors/${CONTRACTOR}/technicians/me`,
    `/api/v1/contractors/${CONTRACTOR}`,
    // FIX-TECH-014: the credential panel of the profile, after the context reads
    `/api/v1/technicians/${TECHNICIAN}/my-credential-status`,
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
    await expect(page.getByTestId('technician-status')).toHaveAttribute('data-status', status);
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

test('phone: a failed or waiting read of the profile still leads to the sections that are not in the bottom bar', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs('homeowner');
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockContext(page, {
    self: async (route) => {
      await held;
      await answer(route, 503, error('DATABASE_UNAVAILABLE'));
    },
  });
  const ways = async () => {
    for (const name of ['Availability', 'Credentials', 'Earnings', 'Sync']) {
      await expect(page.locator('main').getByRole('link', { name, exact: true })).toBeVisible();
    }
  };
  await page.goto('/home');
  await expect(page.locator('main [data-state="loading"]')).toBeVisible();
  await ways();
  release();
  await expect(page.locator('main [data-state="unavailable"]')).toBeVisible();
  await ways();
  await checkAccessibility();
  await page.locator('main').getByRole('link', { name: 'Earnings', exact: true }).click();
  await expect(page).toHaveURL(/\/earnings$/);
});

test('a technician not found (unclaimed slot) in an organization is the "no profile" state', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  // nothing open to claim (FIX-VS-003 section 7.5): the state stays "no technician profile"
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) =>
    route.request().method() === 'GET'
      ? answer(route, 200, { data: { contractor_id: CONTRACTOR, technicians: [] } })
      : route.continue(),
  );
  await page.goto('/home');
  await expect(page.locator('[data-state="no_technician_profile"]')).toBeVisible();
  await expect(page.locator('[data-state="profile_claimable"]')).toHaveCount(0);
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

/**
 * FIX-VS-003 section 7.5: the start and submit of the technician's own profile, against a MOCKED API
 * origin (the real-data journey is vs-003 step 3). The slot is learned from the claimable read.
 */
const SLOT = 'abcdef12-6666-4666-8666-666666666666';
/** The server answers at most the oldest open slot, with its id and version only. */
const claimable = (...ids: string[]) => ({
  data: { contractor_id: CONTRACTOR, technicians: ids.map((id) => ({ id, version: 1 })) },
});
const slotRecord = (status: string, version: number) => ({
  data: { ...technician(status).data, id: SLOT, version },
});

interface Sent {
  readonly path: string;
  readonly key: string | undefined;
  readonly body: unknown;
}

/** The mocked writes; every POST is recorded with its key and body, a preflight reaches the real API. */
async function mockSteps(
  page: Page,
  steps: {
    readonly start?: (route: Route) => Promise<void>;
    readonly submit?: (route: Route) => Promise<void>;
  },
): Promise<Sent[]> {
  const sent: Sent[] = [];
  const post = (handler?: (route: Route) => Promise<void>) => async (route: Route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    sent.push({
      path: new URL(request.url()).pathname,
      key: request.headers()['idempotency-key'],
      body: request.postDataJSON() as unknown,
    });
    return handler === undefined
      ? answer(route, 500, error('INTERNAL_UNEXPECTED'))
      : handler(route);
  };
  await page.route(`${API_ORIGIN}/api/v1/technicians/*/profile`, post(steps.start));
  await page.route(`${API_ORIGIN}/api/v1/technicians/*/profile/submit`, post(steps.submit));
  return sent;
}

test('profile start: an invited technician starts the profile on the oldest open slot and submits it', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const seen = await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) =>
    route.request().method() === 'GET' ? answer(route, 200, claimable(SLOT)) : route.continue(),
  );
  const sent = await mockSteps(page, {
    start: (route) => answer(route, 200, slotRecord('PROFILE_STARTED', 2)),
    submit: (route) => answer(route, 200, slotRecord('IDENTITY_PENDING', 3)),
  });
  await page.goto('/home');
  const start = page.locator('[data-state="profile_claimable"]');
  await expect(start.getByRole('heading', { name: 'Start your technician profile' })).toBeVisible();
  await expect(start).toContainText('Acme Heating LLC');
  await expect(page.locator('[data-state="no_technician_profile"]')).toHaveCount(0);
  await checkAccessibility();
  expect(sent).toEqual([]);
  expect(seen).toContain(`/api/v1/contractors/${CONTRACTOR}/technicians/me`);

  await start.getByRole('button', { name: 'Start your technician profile' }).click();
  const submit = page.getByRole('button', { name: 'Submit profile for review' });
  await expect(submit).toBeVisible();
  await expect(page.getByTestId('technician-status')).toHaveAttribute(
    'data-status',
    'PROFILE_STARTED',
  );
  await expect(page.locator('[data-state="profile_started"]')).toBeFocused();
  await checkAccessibility();
  await submit.click();
  await expect(page.getByTestId('profile-submitted')).toHaveText(
    'You have nothing to do right now. Fixora checks it, and this page shows each step.',
  );
  // the existing card of the status the server returned, with its own copy
  await expect(page.getByTestId('technician-status')).toHaveAttribute(
    'data-status',
    'IDENTITY_PENDING',
  );
  await expect(page.getByTestId('profile-start')).toHaveCount(0);
  await expect(page.getByTestId('profile-submit')).toHaveCount(0);
  await checkAccessibility();

  // the oldest slot (the first listed) at its version, then the version the start returned
  expect(sent.map((s) => [s.path, s.body])).toEqual([
    [`/api/v1/technicians/${SLOT}/profile`, { expected_version: 1 }],
    [`/api/v1/technicians/${SLOT}/profile/submit`, { expected_version: 2 }],
  ]);
  expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[1]?.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[0]?.key).not.toBe(sent[1]?.key);
});

test('profile start: a claim lost to someone else reloads the state once and, with nothing open any more, says so without a retry', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  let lists = 0;
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    lists += 1;
    // the slot went to someone else: the second read lists nothing
    return answer(route, 200, lists === 1 ? claimable(SLOT) : claimable());
  });
  const sent = await mockSteps(page, {
    start: (route) => answer(route, 409, error('SUPPLY_PROFILE_NOT_CLAIMABLE')),
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Start your technician profile' }).click();
  const notice = page.getByTestId('profile-refused');
  await expect(notice).toContainText('There is no open technician profile to start');
  await expect(notice).toContainText("Ask your company's administrator");
  await expect(notice).not.toContainText('Try again');
  await expect(notice).toBeFocused();
  await expect(page.locator('[data-state="no_technician_profile"]')).toBeVisible();
  expect(lists).toBe(2);
  expect(sent).toHaveLength(1);
  await checkAccessibility();
});

test('profile start: the account refused by the step itself: no company is shown, and "Try again" reads all', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) =>
    route.request().method() === 'GET' ? answer(route, 200, claimable(SLOT)) : route.continue(),
  );
  await mockSteps(page, {
    start: (route) => answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
  });
  await page.goto('/home');
  await page.getByTestId('profile-start').click();
  await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Acme Heating LLC');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('profile-start')).toBeVisible();
});

test('profile start: no answer is not final, and "Try again" sends the same key', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) =>
    route.request().method() === 'GET' ? answer(route, 200, claimable(SLOT)) : route.continue(),
  );
  let attempts = 0;
  const sent = await mockSteps(page, {
    start: (route) => {
      attempts += 1;
      // the runner retries an outage itself; the first tap gets no answer at all
      return attempts <= 3
        ? route.abort('failed')
        : answer(route, 200, slotRecord('PROFILE_STARTED', 2));
    },
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Start your technician profile' }).click();
  await expect(page.locator('[data-state="profile_unconfirmed"]')).toBeVisible();
  await expect(page.getByText('It is not final')).toBeVisible();
  await page.getByTestId('profile-again').click();
  await expect(page.getByRole('button', { name: 'Submit profile for review' })).toBeVisible();
  expect(new Set(sent.map((s) => s.key)).size).toBe(1);
});

test('profile start: the step is forgotten in another tab while Fixora is asked who is signed in: it is not sent', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  let tapped = false;
  await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (tapped) {
      tapped = false;
      await anotherTab(page, 'fixora.technician.action-intents.v1', 'forgot');
    }
    return answer(route, 200, memberships);
  });
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) =>
    route.request().method() === 'GET' ? answer(route, 200, claimable(SLOT)) : route.continue(),
  );
  const sent = await mockSteps(page, {
    start: (route) => answer(route, 200, slotRecord('PROFILE_STARTED', 2)),
  });
  await page.goto('/home');
  const start = page.getByRole('button', { name: 'Start your technician profile' });
  await expect(start).toBeVisible();
  tapped = true;
  await start.click();
  await expectSaidElsewhere(page);
  await page.waitForTimeout(700); // a send would have gone out by now
  expect(sent).toHaveLength(0);
  // the step is still offered, and a new tap sends it
  await start.click();
  await expect(page.getByRole('button', { name: 'Submit profile for review' })).toBeVisible();
  await expect(page.getByTestId('send-notice')).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

test('profile start: no answer, then the step is forgotten in another tab: "Try again" sends nothing', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) =>
    route.request().method() === 'GET' ? answer(route, 200, claimable(SLOT)) : route.continue(),
  );
  let reachable = false;
  const sent = await mockSteps(page, {
    start: (route) =>
      reachable ? answer(route, 200, slotRecord('PROFILE_STARTED', 2)) : route.abort('failed'),
  });
  await page.goto('/home');
  await page.getByTestId('profile-start').click();
  await expect(page.locator('[data-state="profile_unconfirmed"]')).toBeVisible();
  const before = sent.length;
  reachable = true;
  await anotherTab(page, 'fixora.technician.action-intents.v1', 'forgot');
  await page.getByTestId('profile-again').click();
  await expectSaidElsewhere(page);
  await page.waitForTimeout(700); // a send would have gone out by now
  expect(sent).toHaveLength(before);
  // the step is still offered, and a new tap sends it once
  await page.getByTestId('profile-start').click();
  await expect(page.getByRole('button', { name: 'Submit profile for review' })).toBeVisible();
  expect(sent).toHaveLength(before + 1);
});

test('G-OWNER-BIND-1: the profile start answers 401 and the renewal lands on another person: exactly one POST', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mockContext(page, {
    self: (route) => answer(route, 404, error('SUPPLY_TECHNICIAN_NOT_FOUND')),
  });
  let person = '44444444-4444-4444-8444-444444444444';
  // registered after mockContext, so this self read wins: it names whoever is signed in now
  await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, (route) =>
    route.request().method() === 'GET'
      ? answer(route, 200, { data: { ...memberships.data, user_id: person } })
      : route.continue(),
  );
  await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/claimable`, (route) =>
    route.request().method() === 'GET' ? answer(route, 200, claimable(SLOT)) : route.continue(),
  );
  const sent = await mockSteps(page, {
    start: (route) => {
      person = '45555555-4444-4444-8444-444444444444';
      return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
    },
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Start your technician profile' }).click();
  // the context is read again for the person now signed in: the start is offered to them afresh
  await expect(page.getByRole('button', { name: 'Start your technician profile' })).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(sent).toHaveLength(1);
  await expect(page.locator('[data-state="profile_unconfirmed"]')).toHaveCount(0);
  await expect(page.locator('[data-state="profile_started"]')).toHaveCount(0);
  await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
  // A's start is never sent, and B's own read of the home screen has deleted it
  const stored = await page.evaluate(() =>
    localStorage.getItem('fixora.technician.action-intents.v1'),
  );
  const kept = (JSON.parse(stored ?? '{"intents":[]}') as { intents: { ownerId: string }[] })
    .intents;
  expect(kept.map((k) => k.ownerId)).toEqual([]);
});

test('profile start: a started record on a later visit offers the submit; a later status does not', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let status = 'PROFILE_STARTED';
  await mockContext(page, { self: (route) => answer(route, 200, technician(status)) });
  await page.goto('/home');
  await expect(page.getByTestId('technician-status')).toHaveAttribute(
    'data-status',
    'PROFILE_STARTED',
  );
  await expect(page.getByRole('button', { name: 'Submit profile for review' })).toBeVisible();
  status = 'IDENTITY_PENDING';
  await page.reload();
  await expect(page.getByTestId('technician-status')).toHaveAttribute(
    'data-status',
    'IDENTITY_PENDING',
  );
  await expect(page.getByRole('button', { name: 'Submit profile for review' })).toHaveCount(0);
});
test('profile submit: the answer is lost, the retry finds the account refused, then Fixora shows it submitted: nothing is left to check', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let status = 'PROFILE_STARTED';
  await mockContext(page, { self: (route) => answer(route, 200, technician(status)) });
  let lost = true;
  const sent = await mockSteps(page, {
    submit: (route) =>
      lost ? route.abort('failed') : answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
  });
  const stored = () =>
    page.evaluate(() => localStorage.getItem('fixora.technician.action-intents.v1') ?? '');
  await page.goto('/home');
  await page.getByTestId('profile-submit').click();
  await expect(page.locator('[data-state="profile_unconfirmed"]')).toBeVisible();
  lost = false;
  await page.getByTestId('profile-again').click();
  await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
  // the refusal says nothing of the first try, so the send and its key are still kept
  expect(await stored()).toContain('profile_submit');
  expect(new Set(sent.map((s) => s.key)).size).toBe(1);
  status = 'IDENTITY_PENDING';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('technician-status')).toHaveAttribute(
    'data-status',
    'IDENTITY_PENDING',
  );
  await expect.poll(stored).not.toContain('profile_submit');
  await page.goto('/sync');
  await expect(page.getByTestId('sync-empty')).toBeVisible();
});

/** Another window takes the focus and gives it back: the page itself stays visible all the time. */
async function comeBack(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
}

test('a status that changed on the server shows when the person comes back, without a reload', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let status = 'IDENTITY_PENDING';
  let up = true;
  let reads = 0;
  await mockContext(page, {
    self: (route) => {
      reads += 1;
      return up
        ? answer(route, 200, technician(status))
        : answer(route, 503, error('DATABASE_UNAVAILABLE'));
    },
  });
  await page.goto('/home');
  const shown = page.getByTestId('technician-status');
  await expect(shown).toHaveText('Identity check pending');
  await expect(page.getByTestId('credential-status')).toHaveAttribute('data-phase', 'success');
  const before = reads;

  status = 'ACTIVE';
  await comeBack(page);
  await expect(shown).toHaveText('Active');
  expect(reads).toBe(before + 1); // one read for one return

  // no answer on the way back: the last answer stays and the page says so
  up = false;
  await comeBack(page);
  await expect(page.getByTestId('profile-behind')).toBeVisible();
  await expect(shown).toHaveText('Active');
  up = true;
  await comeBack(page);
  await expect(page.getByTestId('profile-behind')).toHaveCount(0);
  await expect(shown).toHaveText('Active');
});

test('a return after a failed check checks "New work" again, without "Try again"', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let up = true;
  let hold = Promise.resolve();
  await mockContext(page, {
    self: (route) => answer(route, 200, technician('ACTIVE', true)),
    credentials: async (route) => {
      const answers = up;
      await hold;
      return answers
        ? answer(route, 200, {
            data: {
              ...credentialStatus.data,
              technician_status: 'ACTIVE',
              eligibility: {
                ...credentialStatus.data.eligibility,
                eligible: true,
                reason_codes: [],
              },
            },
          })
        : answer(route, 503, error('DATABASE_UNAVAILABLE'));
    },
  });
  await page.goto('/home');
  const panel = page.getByTestId('credential-status');
  const yes = panel.getByText('Yes, Fixora says you can.');
  await expect(yes).toBeVisible();
  await expect(panel).toHaveAttribute('aria-busy', 'false');

  // while it is read again the "Yes" is not repeated
  let release = (): void => undefined;
  hold = new Promise((resolve) => {
    release = resolve;
  });
  up = false;
  await comeBack(page);
  await expect(panel.getByTestId('eligibility-checking')).toContainText('Checking...');
  await expect(panel).toHaveAttribute('aria-busy', 'true');
  await expect(yes).toHaveCount(0);
  release();
  await expect(panel.getByTestId('credential-status-error')).toBeVisible();

  up = true;
  await comeBack(page);
  await expect(yes).toBeVisible();
  await expect(panel.getByTestId('credential-status-error')).toHaveCount(0);
  await expect(page.getByTestId('credential-live')).toHaveText(
    'Fixora says you can take new work.',
  );
});

test('the name of the company stays when only its read fails on a return', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let up = true;
  let status = 'APPROVED';
  await mockContext(page, {
    self: (route) => answer(route, 200, technician(status, true)),
    company: (route) =>
      up ? companyAnswer(route) : answer(route, 503, error('DATABASE_UNAVAILABLE')),
  });
  await page.goto('/home');
  const name = page.getByRole('heading', { name: 'Acme Heating LLC', exact: true });
  await expect(name).toBeVisible();
  up = false;
  status = 'ACTIVE';
  await comeBack(page);
  await expect(page.getByTestId('technician-status')).toHaveText('Active');
  await expect(name).toBeVisible();
  await expect(page.getByText('The company name is not available right now.')).toHaveCount(0);
});

test('news on a return is said, and the focus stays in the card of the company', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let status = 'PROFILE_STARTED';
  let version = 3;
  let credentialsUp = true;
  await mockContext(page, {
    self: (route) => answer(route, 200, { data: { ...technician(status).data, version } }),
    credentials: (route) =>
      credentialsUp
        ? answer(route, 200, credentialStatus)
        : answer(route, 403, error('AUTH_FORBIDDEN')),
  });
  await page.goto('/home');
  const news = page.getByTestId('profile-news');
  const submit = page.getByRole('button', { name: 'Submit profile for review' });
  const check = page.getByTestId('credential-refresh');
  await expect(check).toBeVisible();
  await expect(news).toHaveText('');
  // the step to do comes first; the check is the smaller button below it
  await expect(check).toHaveClass(/quiet/);
  const top = async (one: typeof submit) => (await one.boundingBox())?.y ?? 0;
  expect(await top(submit)).toBeLessThan(await top(check));

  // the button with the focus goes away with the new status
  await submit.focus();
  status = 'IDENTITY_PENDING';
  version = 4;
  await comeBack(page);
  await expect(news).toContainText(
    'Acme Heating LLC: your status is now “Identity check pending”.',
  );
  await expect(submit).toHaveCount(0);
  await expect(page.locator('main article')).toBeFocused();
  await checkAccessibility();

  // and where a check fails, the focus stays in its part of the card
  await check.focus();
  credentialsUp = false;
  await comeBack(page);
  await expect(page.getByTestId('credential-status-unavailable')).toBeVisible();
  await expect(page.getByTestId('credential-status')).toBeFocused();
  await expect(page.getByTestId('credential-live')).toHaveText(
    'Your credential status is not available here.',
  );
});

test('a read from before a step was sent never takes back what the step did', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let hold: (() => void) | undefined;
  let holding = false;
  await mockContext(page, {
    self: async (route) => {
      if (holding) {
        holding = false;
        await new Promise<void>((resolve) => {
          hold = resolve;
        });
      }
      return answer(route, 200, technician('PROFILE_STARTED'));
    },
  });
  const sent = await mockSteps(page, {
    submit: (route) => answer(route, 200, technician('IDENTITY_PENDING')),
  });
  await page.goto('/home');
  const submit = page.getByRole('button', { name: 'Submit profile for review' });
  await expect(submit).toBeVisible();
  holding = true;
  await comeBack(page);
  await expect.poll(() => hold !== undefined).toBe(true);
  await expect(submit).toBeVisible(); // the page does not go blank while it reads again
  await submit.click();
  await expect(page.getByTestId('profile-submitted')).toBeVisible();
  hold?.();
  await page.waitForTimeout(1_000);
  await expect(page.getByTestId('profile-submitted')).toBeVisible();
  await expect(submit).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

for (const width of [1280, 1000, 800]) {
  test(`the menu, the title and the cards start and end on the same lines at ${String(width)} pixels`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mockContext(page, { self: (route) => answer(route, 200, technician('ACTIVE', true)) });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/home');
    await expect(page.getByTestId('credential-status')).toHaveAttribute('data-phase', 'success');
    const edges = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
      const entries = [...document.querySelectorAll('header.shell li > *')].map((e) =>
        e.getBoundingClientRect(),
      );
      return {
        card: [box('main article')?.left, box('main article')?.right],
        header: box('header.shell')?.right,
        brand: box('header.shell .brand')?.left,
        title: box('main h1')?.left,
        menu: [box('header.shell ul')?.left, box('header.shell ul')?.right],
        last: Math.max(...entries.map((e) => e.right)),
      };
    });
    const [left = 0, right = 0] = edges.card;
    expect(edges.title).toBeCloseTo(left, 0);
    expect(edges.last).toBeLessThanOrEqual((edges.menu[1] ?? 0) + 1);
    if (width >= 1024) {
      // the menu stands beside the page, its name over it
      expect(edges.header).toBeLessThanOrEqual(left);
      expect(edges.brand).toBeGreaterThanOrEqual(edges.menu[0] ?? 0);
      expect(edges.menu[1]).toBeLessThanOrEqual(left);
    } else {
      expect(edges.brand).toBeCloseTo(left, 0);
      expect(edges.menu[0]).toBeCloseTo(left, 0);
      expect(edges.menu[1]).toBeCloseTo(right, 0);
    }
  });
}
