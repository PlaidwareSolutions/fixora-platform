import type { Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_ADDRESS,
  FIXTURE_ZIPS,
  api,
  drainOutbox,
  ensureFixtureZone,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  rowsByCorrelation,
  test,
} from '../harness/index.js';

/**
 * FIX-VS-001 part 2, the browser end (AC-01, AC-02, AC-04, AC-05, AC-11): a new person signs in
 * through the sign-in screen, accepts the placeholder terms, creates the household, saves a home in
 * the open fixture zone, adds one piece of equipment and opens the dashboard, all through the
 * screens against the real API pipeline, PostgreSQL, the real Authorizer and the real
 * PROPERTY_CREATED consumer. Harness limit (FIX-HO-001 D14, FIX-HO-002 D11): the dispatcher runs
 * in-process and the queue is not used (no Redis, no worker process); the worker and Redis hops
 * are proven by `apps/api/src/vertical-slice.integration.test.ts` (part 1) and on Staging (AC-14).
 */
test.beforeAll(async () => {
  await ensureFixtureZone();
});

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly sentCorrelation: string | undefined;
  readonly echoedCorrelation: string | undefined;
  readonly body: { data?: Record<string, unknown>; meta?: { correlation_id?: string } } | undefined;
}

/** Records every answer the API gave this tab, with the correlation the browser sent. */
function recordApi(page: Page): { seen: Seen[]; settled: () => Promise<unknown> } {
  const seen: Seen[] = [];
  const pending: Promise<void>[] = [];
  page.on('response', (response: Response) => {
    if (!response.url().startsWith(API_ORIGIN)) return;
    const request = response.request();
    if (request.method() === 'OPTIONS') return;
    const recorded = (async () => {
      let body: Seen['body'];
      try {
        body = (await response.json()) as Seen['body'];
      } catch {
        body = undefined;
      }
      seen.push({
        method: request.method(),
        path: new URL(request.url()).pathname,
        status: response.status(),
        sentCorrelation: request.headers()['x-correlation-id'],
        echoedCorrelation: response.headers()['x-correlation-id'],
        body,
      });
    })();
    pending.push(recorded);
  });
  return { seen, settled: () => Promise.all(pending) };
}

test('AC-01, AC-02, AC-04, AC-05, AC-11: sign in, household, home, equipment and dashboard through the screens; one correlation identifier from the browser to the rows', async ({
  page,
  checkAccessibility,
}) => {
  test.setTimeout(90_000); // the whole journey in one test, last in the run
  const { seen, settled } = recordApi(page);
  const principal = await mintPrincipal('homeowner');

  // sign in through the sign-in screen, then the terms and the household
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId('household-role')).toHaveText('owner');

  // the address in the open zone: the zone check answers served, the property is saved
  await page.getByRole('link', { name: 'Add your home' }).click();
  await page.getByLabel('Street address').fill(FIXTURE_ADDRESS.line1);
  await page.getByLabel('City').fill(FIXTURE_ADDRESS.city);
  await page.getByLabel('State (two letters)').fill(FIXTURE_ADDRESS.region_code);
  await page.getByLabel('ZIP code').fill(FIXTURE_ZIPS.open[0]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('created')).toBeVisible();
  await expect(page.getByTestId('market-name')).not.toBeEmpty();
  const marketName = (await page.getByTestId('market-name').innerText()).trim();
  await drainOutbox(); // the in-process dispatcher hands PROPERTY_CREATED to the real consumer now

  // the optional equipment step: one system and one furnace
  await page.getByRole('link', { name: 'Add equipment details' }).click();
  await page.getByLabel('Kind of system').selectOption('heating_cooling');
  await page.getByRole('button', { name: 'Add system' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Heating and cooling');
  await page.getByLabel('Type of equipment').selectOption('furnace');
  await page.getByRole('button', { name: 'Add equipment' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Furnace');
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('done')).toBeVisible();

  // the dashboard shows the address, the market and the equipment as provided by the user (AC-11)
  await page.getByRole('link', { name: 'See your home' }).click();
  await expect(page.getByRole('heading', { name: 'Your home', level: 1 })).toBeVisible();
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toBeVisible();
  await expect(page.getByText(marketName).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Furnace' })).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Equipment: Furnace' }).getByText('Provided by you').first(),
  ).toBeVisible();
  await checkAccessibility();

  // AC-02, the browser end: the id the browser sent is the id the API echoed and put in meta
  await settled();
  const created = seen.find((call) => call.method === 'POST' && call.path === '/api/v1/properties');
  expect(created?.status).toBe(201);
  const correlation = created?.sentCorrelation ?? '';
  expect(correlation).toMatch(/^[0-9a-f-]{36}$/);
  expect(created?.echoedCorrelation).toBe(correlation);
  expect(created?.body?.meta?.correlation_id).toBe(correlation);
  for (const call of seen) {
    expect(call.sentCorrelation).toBeDefined();
    expect(call.echoedCorrelation).toBe(call.sentCorrelation);
  }

  // ... and the rows that request left: audit by internal user id (AC-04), outbox envelope market (AC-05)
  const me = await api<{ user_id: string }>(principal, 'GET', '/me');
  const userId = me.body.data?.user_id ?? '';
  expect(userId).not.toBe('');
  expect(userId).not.toBe(principal.subject);
  const rows = await rowsByCorrelation(correlation);
  expect(rows.audit.length).toBeGreaterThan(0);
  // the request's own audit row names the user; the consumer's grant row carries the same
  // correlation under the system actor (ADR-0011), so both are asserted, neither as the subject
  const byUser = rows.audit.filter((audit) => audit.actor_type === 'user');
  expect(byUser.map((audit) => audit.actor_id)).toEqual(byUser.map(() => userId));
  expect(byUser.length).toBeGreaterThan(0);
  expect(rows.audit.filter((audit) => audit.actor_type !== 'user').length).toBeGreaterThan(0);
  for (const audit of rows.audit) {
    expect(audit.correlation_id).toBe(correlation);
    expect(audit.actor_id).not.toBe(principal.subject);
  }
  const event = rows.outbox.find(
    (row) => row.event_type === 'fixora.home_intelligence.property_created',
  );
  expect(event?.correlation_id).toBe(correlation);
  expect(event?.published).toBe(true);
  // the consumer's effect carries the same correlation: the grant and its own event
  expect(rows.audit.map((audit) => audit.action)).toContain('identity.property_access_grant.grant');
  expect(rows.outbox.map((row) => row.event_type)).toContain(
    'fixora.customer_identity.property_access_granted',
  );
  // the market is the seeded placeholder market's: the property read, the market list and the
  // envelope agree, and no market constant exists in code
  const propertyId = (created?.body?.data?.property_id as string | undefined) ?? '';
  const read = await api<{ geography: { market_id: string | null } }>(
    principal,
    'GET',
    `/properties/${propertyId}`,
  );
  const markets = await api<{ markets: { market_id: string }[] }>(
    await mintPlatformAdmin(),
    'GET',
    '/manage/markets',
  );
  expect(event?.market_id).toBe(read.body.data?.geography.market_id);
  expect(markets.body.data?.markets.map((market) => market.market_id)).toContain(event?.market_id);
});
