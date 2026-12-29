import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  expect,
  expirePrincipal,
  mintPrincipal,
  renewPrincipal,
  test,
} from '../harness/index.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';

/**
 * The organization invitation acceptance screen in the browser (Invitation acceptance D1 to D7).
 * The API is MOCKED for the one acceptance call (the `tech-001` and `ho-003-mocked` precedent): the
 * real acceptance path, token semantics and transaction are server-tested in FIX-ID-007; what is
 * proven here is the screen: the fragment, the memory-only secret, the sign-in on the same page,
 * the outcomes and accessibility. The secret is test material, never a real one.
 */
const TOKEN = 'Zx9_Test-Secret-For-E2E-Only-0123456789abcd'.slice(0, 43);
const LINK = `/organization-invitations/accept#token=${TOKEN}`;
const ACCEPT_API = `${API_ORIGIN}/api/v1/organization-invitations/accept`;

const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};

const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

interface Accepts {
  readonly keys: string[];
  readonly bodies: string[];
}

/** Mocks the acceptance POST only (a preflight reaches the real API); answers come from `answers`. */
async function mockAccept(
  page: Page,
  answers: readonly ((route: Route) => Promise<void>)[],
): Promise<Accepts> {
  const seen: Accepts = { keys: [], bodies: [] };
  await page.route(ACCEPT_API, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    seen.keys.push(route.request().headers()['idempotency-key'] ?? '');
    seen.bodies.push(route.request().postData() ?? '');
    const answer = answers[Math.min(seen.keys.length, answers.length) - 1];
    if (answer === undefined) throw new Error('no mocked answer');
    return answer(route);
  });
  return seen;
}

const reply =
  (status: number, body: unknown) =>
  async (route: Route): Promise<void> => {
    await route.fulfill({
      status,
      contentType: 'application/json',
      headers: {
        ...CORS,
        'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
      },
      body: JSON.stringify(body),
    });
  };

const accepted = reply(200, {
  data: {
    organization_invitation_id: '66666666-6666-4666-8666-666666666666',
    organization_id: '33333333-3333-4333-8333-333333333333',
    organization_membership_id: '55555555-5555-4555-8555-555555555555',
    role_keys: ['opaque'],
    status: 'ACCEPTED',
  },
  meta: { request_id: 'r' },
});

/** Everything a page can leak the secret to, other than the one request body that carries it. */
async function expectSecretNowhere(page: Page, consoleLines: readonly string[]): Promise<void> {
  expect(page.url()).not.toContain(TOKEN);
  expect(page.url()).not.toContain('#');
  const held = await page.evaluate(() => ({
    local: JSON.stringify(Object.entries(localStorage)),
    session: JSON.stringify(Object.entries(sessionStorage)),
    state: JSON.stringify(history.state),
    cookie: document.cookie,
    title: document.title,
  }));
  for (const [place, value] of Object.entries(held)) {
    expect(value, place).not.toContain(TOKEN);
  }
  expect(consoleLines.join('\n')).not.toContain(TOKEN);
}

function watch(page: Page): { urls: string[]; consoleLines: string[] } {
  const watched = { urls: [] as string[], consoleLines: [] as string[] };
  page.on('request', (request) => {
    watched.urls.push(request.url());
  });
  page.on('console', (message) => {
    watched.consoleLines.push(message.text());
  });
  return watched;
}

test('a signed-out invitee signs in on the same page, accepts, and the secret is nowhere', async ({
  page,
  checkAccessibility,
}) => {
  const watched = watch(page);
  const seen = await mockAccept(page, [accepted]);
  const principal = await mintPrincipal('homeowner');
  await page.goto(LINK);
  const signIn = page.locator('[data-state="invitation_sign_in"]');
  await expect(signIn).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Join your company', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(`${TECHNICIAN_WEB_ORIGIN}/organization-invitations/accept`);
  await checkAccessibility();
  expect(seen.keys).toEqual([]); // nothing is sent before the person confirms

  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const ready = page.locator('[data-state="invitation_ready"]');
  await expect(ready).toBeVisible();
  await expect(ready).toContainText('You are signed in');
  await expect(ready).toContainText('Not you? Sign out first');
  await expect(page).toHaveURL(`${TECHNICIAN_WEB_ORIGIN}/organization-invitations/accept`);
  await checkAccessibility();
  expect(seen.keys).toEqual([]);

  await page.getByRole('button', { name: 'Accept invitation' }).click();
  const joined = page.locator('[data-state="invitation_joined"]');
  await expect(joined).toBeVisible();
  await expect(joined.getByRole('link', { name: 'Open my technician profile' })).toHaveAttribute(
    'href',
    '/home',
  );
  await checkAccessibility();

  // one call, a uuid idempotency key, the secret only in the body
  expect(seen.keys).toHaveLength(1);
  expect(seen.keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(JSON.parse(seen.bodies[0] ?? '{}')).toEqual({ token: TOKEN });
  expect(watched.urls.filter((url) => url.includes(TOKEN))).toEqual([]);
  await expectSecretNowhere(page, watched.consoleLines);
});

test('the single not-valid refusal is calm copy with no detail about why', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const watched = watch(page);
  const seen = await mockAccept(page, [reply(422, error('IDENTITY_INVITATION_NOT_VALID'))]);
  await page.goto(LINK);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  const refused = page.locator('[data-state="invitation_not_valid"]');
  await expect(refused).toBeVisible();
  await expect(
    refused.getByRole('heading', { name: 'This invitation cannot be used' }),
  ).toBeVisible();
  await expect(refused).not.toContainText(/expired\.|revoked|unknown|used up/i);
  await expect(page.locator('[data-state="unexpected"]')).toHaveCount(0);
  await checkAccessibility();
  expect(seen.keys).toHaveLength(1);
  await expectSecretNowhere(page, watched.consoleLines);
});

test('an outage keeps the secret and a retry reuses the same idempotency key', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const watched = watch(page);
  const seen = await mockAccept(page, [
    reply(503, error('DATABASE_UNAVAILABLE')),
    reply(503, error('DATABASE_UNAVAILABLE')),
    reply(503, error('DATABASE_UNAVAILABLE')),
    accepted,
  ]);
  await page.goto(LINK);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible({ timeout: 20_000 });
  await checkAccessibility();
  expect(seen.keys.length).toBeGreaterThanOrEqual(2);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('[data-state="invitation_joined"]')).toBeVisible();
  expect(new Set(seen.keys).size).toBe(1); // one submission, one key, however many sends
  await expectSecretNowhere(page, watched.consoleLines);
});

test('an already-member answer is its own calm state', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await mockAccept(page, [reply(409, error('IDENTITY_ORGANIZATION_ALREADY_MEMBER'))]);
  await page.goto(LINK);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('[data-state="invitation_already_member"]')).toBeVisible();
});

test('an unregistered invitee is registered on the page, then accepts with the same secret (D6)', async ({
  page,
  checkAccessibility,
}) => {
  const watched = watch(page);
  // the acceptance POST is mocked (as above); the registration POST reaches the REAL API
  const seen = await mockAccept(page, [reply(403, error('API_ACTOR_NOT_REGISTERED')), accepted]);
  const registrations: { status: number; key: string | undefined }[] = [];
  page.on('response', (response) => {
    if (response.request().method() !== 'POST') return;
    if (response.url() !== `${API_ORIGIN}/api/v1/registrations`) return;
    registrations.push({
      status: response.status(),
      key: response.request().headers()['idempotency-key'],
    });
  });
  const principal = await mintPrincipal('homeowner'); // signed in, not yet registered
  await page.goto(LINK);
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const ready = page.locator('[data-state="invitation_ready"]');
  await expect(ready).toContainText('creates your Fixora account first');
  await checkAccessibility();
  expect(registrations).toEqual([]); // nothing is sent before the person confirms
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('[data-state="invitation_joined"]')).toBeVisible();
  await checkAccessibility();
  expect(registrations).toHaveLength(1);
  expect([200, 201]).toContain(registrations[0]?.status);
  // the acceptance was tried twice with ONE idempotency key and the same secret in the body
  expect(seen.keys).toHaveLength(2);
  expect(new Set(seen.keys).size).toBe(1);
  expect(seen.bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
    { token: TOKEN },
    { token: TOKEN },
  ]);
  expect(registrations[0]?.key).not.toBe(seen.keys[0]); // the registration is its own intent
  expect(watched.urls.filter((url) => url.includes(TOKEN))).toEqual([]);
  await expectSecretNowhere(page, watched.consoleLines);
});

test('a refused registration is shown, keeps the invitation, and never calls acceptance a second time', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('registration-denied');
  const watched = watch(page);
  const registrations: number[] = [];
  page.on('response', (response) => {
    if (
      response.request().method() === 'POST' &&
      response.url() === `${API_ORIGIN}/api/v1/registrations`
    )
      registrations.push(response.status());
  });
  const seen = await mockAccept(page, [reply(403, error('API_ACTOR_NOT_REGISTERED')), accepted]);
  await page.goto(LINK);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  expect(registrations).toHaveLength(1); // the registration POST was made...
  expect(registrations[0]).toBeGreaterThanOrEqual(400); // ...and refused
  await expect(page.locator('[data-state="invitation_joined"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept invitation' })).toBeEnabled();
  await checkAccessibility();
  expect(seen.keys).toHaveLength(1);
  await expectSecretNowhere(page, watched.consoleLines);
});

test('a wrong account: the page says so, signing out forgets the invitation, and nothing was sent', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const seen = await mockAccept(page, [accepted]);
  await page.goto(LINK);
  const ready = page.locator('[data-state="invitation_ready"]');
  await expect(ready).toContainText('Not you? Sign out first');
  await expect(ready).toContainText('discards this invitation link');
  await page.getByRole('button', { name: 'Sign out' }).click();
  // the invitation is gone from this tab: the acceptance path now has no link to use
  await page.goto('/organization-invitations/accept');
  await expect(page.locator('[data-state="invitation_no_link"]')).toBeVisible();
  expect(seen.keys).toEqual([]);
});

test('a reload or a bare visit drops the secret and says to open the link again', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const seen = await mockAccept(page, [accepted]);
  await page.goto(LINK);
  await expect(page.locator('[data-state="invitation_ready"]')).toBeVisible();
  await page.reload();
  const none = page.locator('[data-state="invitation_no_link"]');
  await expect(none).toBeVisible();
  await checkAccessibility();
  await page.goto('/organization-invitations/accept');
  await expect(none).toBeVisible();
  expect(seen.keys).toEqual([]);
});

test('a malformed fragment is refused on the page with no call', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const seen = await mockAccept(page, [accepted]);
  await page.goto('/organization-invitations/accept#token=too-short');
  const state = page.locator('[data-state="invitation_malformed"]');
  await expect(state).toBeVisible();
  await expect(page).toHaveURL(`${TECHNICIAN_WEB_ORIGIN}/organization-invitations/accept`);
  await checkAccessibility();
  expect(seen.keys).toEqual([]);
});

test('a secret in the query string is ignored, never read', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  const seen = await mockAccept(page, [accepted]);
  await page.goto(`/organization-invitations/accept?token=${TOKEN}`);
  await expect(page.locator('[data-state="invitation_no_link"]')).toBeVisible();
  expect(seen.keys).toEqual([]);
});

test('signing out on the page forgets the secret', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await mockAccept(page, [accepted]);
  await page.goto(LINK);
  await expect(page.locator('[data-state="invitation_ready"]')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${TECHNICIAN_WEB_ORIGIN}/`);
  await page.goBack();
  await expect(page.locator('[data-state="invitation_sign_in"]')).toHaveCount(0);
  // sign-out replaced the invitation's history entry, so Back leaves the page; the secret is gone
  // from the address and a fresh visit to the acceptance path finds no link
  expect(page.url()).not.toContain(TOKEN);
  await page.goto('/organization-invitations/accept');
  await expect(page.locator('[data-state="invitation_no_link"]')).toBeVisible();
  await page.goBack();
  await page.goForward();
  await expect(page.locator('[data-state="invitation_no_link"]')).toBeVisible();
});

test('a router refresh after the secret was taken never restores it to the address bar', async ({
  page,
  signInAs,
}) => {
  const watched = watch(page);
  await signInAs('homeowner');
  await mockAccept(page, [accepted]);
  await page.goto(LINK);
  await expect(page.locator('[data-state="invitation_ready"]')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh();
  });
  await page.waitForLoadState('networkidle');
  await expect(page.locator('[data-state="invitation_ready"]')).toBeVisible();
  await expectSecretNowhere(page, watched.consoleLines); // no fragment, no token, state clean
  await page.reload();
  await expect(page.locator('[data-state="invitation_no_link"]')).toBeVisible();
  await expect(page.locator('[data-state="invitation_sign_in"]')).toHaveCount(0);
  expect(page.url()).not.toContain('#');
});

test('an expired session on the page signs in again in place and the same key completes it', async ({
  page,
}) => {
  const watched = watch(page);
  // the accept call is refused while the credential is expired, and answered once it is renewed
  let renewedIn = false;
  const refused = reply(401, error('AUTH_CREDENTIAL_EXPIRED'));
  const seen = await mockAccept(page, [
    ...Array.from({ length: 6 }, () => async (route: Route) => {
      if (renewedIn) return accepted(route);
      return refused(route);
    }),
  ]);
  const principal = await mintPrincipal('homeowner');
  await page.goto(LINK);
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('[data-state="invitation_ready"]')).toBeVisible();
  await expirePrincipal(principal);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  const reauth = page.locator('[data-state="invitation_ready"]');
  await expect(reauth.getByLabel('Test sign-in token (development only)')).toBeVisible();
  await expect(page).toHaveURL(`${TECHNICIAN_WEB_ORIGIN}/organization-invitations/accept`);
  const renewed = await renewPrincipal(principal);
  await reauth.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await reauth.getByRole('button', { name: 'Sign in' }).click();
  renewedIn = true;
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('[data-state="invitation_joined"]')).toBeVisible();
  expect(seen.keys.length).toBeGreaterThanOrEqual(1);
  expect(new Set(seen.keys).size).toBe(1); // the same idempotency key throughout
  expect(JSON.parse(seen.bodies.at(-1) ?? '{}')).toEqual({ token: TOKEN });
  await expectSecretNowhere(page, watched.consoleLines);
});

test('the link on the contractor origin is handed to the technician app with its fragment', async ({
  page,
  checkAccessibility,
}) => {
  const watched = watch(page);
  await page.goto(`${CONTRACTOR_ORIGIN}${LINK}`);
  await expect(page.locator('[data-state="invitation_sign_in"]')).toBeVisible();
  await expect(page).toHaveURL(`${TECHNICIAN_WEB_ORIGIN}/organization-invitations/accept`);
  await checkAccessibility();
  // the secret never travelled in a URL, the fragment aside (a fragment is not sent to any server)
  expect(watched.urls.filter((url) => url.includes(TOKEN))).toEqual([]);
  await expectSecretNowhere(page, watched.consoleLines);
});

test('the contractor bounce says so on a malformed or missing link and forwards nowhere', async ({
  page,
  checkAccessibility,
}) => {
  await page.goto(`${CONTRACTOR_ORIGIN}/organization-invitations/accept#token=short`);
  await expect(page.getByText('That link looks incomplete.')).toBeVisible();
  await expect(page).toHaveURL(`${CONTRACTOR_ORIGIN}/organization-invitations/accept`);
  await checkAccessibility();
  await page.goto(`${CONTRACTOR_ORIGIN}/organization-invitations/accept`);
  await expect(page.getByText('Open the link your company sent you to accept')).toBeVisible();
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('the acceptance answers 503 with a wait, then A signs out and B signs in during it: exactly ONE accept POST, nothing "Cancelled", no page error', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const seen = await mockAccept(page, [
      (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN),
      accepted,
    ]);
    await page.goto(LINK);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect.poll(() => seen.keys.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(seen.keys).toHaveLength(1);
    expect(errors).toEqual([]);
    await expect(page.locator('[data-state="aborted"]')).toHaveCount(0);
    await expect(page.getByText('The request was cancelled.')).toHaveCount(0);
  });

  test('the registration is held, and A signs out and B signs in during it: the repeat acceptance is NOT sent (the tap is bound to A), nothing "Cancelled", no page error', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    // every report the development sink prints (the tech-019 way), by name
    const reports: string[] = [];
    page.on('console', (message) => {
      if (!message.text().startsWith('[fixora report]')) return;
      void message
        .args()[1]
        ?.jsonValue()
        .then((value: unknown) => {
          reports.push(String((value as { name?: unknown }).name));
        });
    });
    await signInAs('homeowner');
    const seen = await mockAccept(page, [reply(403, error('API_ACTOR_NOT_REGISTERED')), accepted]);
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let registrations = 0;
    // the registration reaches the REAL API (A is registered), after the person has changed
    await page.route(`${API_ORIGIN}/api/v1/registrations`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      registrations += 1;
      await held;
      return route.continue();
    });
    await page.goto(LINK);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect.poll(() => registrations).toBe(1);
    await signOutThenSignInB(page);
    const reportsBefore = reports.length;
    release?.();
    await page.waitForTimeout(2_000);
    expect(seen.keys).toHaveLength(1);
    expect(registrations).toBe(1);
    // review minor 1: nothing of A's tap is reported once the person changed
    expect(reports.slice(reportsBefore)).not.toContain('invitation_registered');
    expect(reports).not.toContain('invitation_registered');
    expect(errors).toEqual([]);
    await expect(page.getByText('The request was cancelled.')).toHaveCount(0);
  });
});
