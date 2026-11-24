import type { Browser, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  activateSchedulingFixture,
  api,
  concludedCase,
  ensureFixtureZone,
  ensureTrade,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  registerFor,
  retireSchedulingFixture,
  test,
} from '../harness/index.js';

/**
 * FIX-FUL-006 in the homeowner app against the REAL E2E composition (plan section 3, AC-1, AC-2,
 * AC-4): no `page.route` and no stub of the API origin anywhere in this file. Staff create the trade
 * through FIX-SUP-006's route; the reviewer routes, starts and concludes the case through the real
 * staff routes naming the trade (FIX-DIAG-010); the FIXTURE scheduling and booking-blocks versions
 * (OD-W4-04 values, OD-W4-17 starting values, test data) are authored through Trust & Risk's own
 * commands by the control server. Named stand-in: the control server's processed upload row (the
 * media pipeline is not on the local stack). It runs in the technician project, after the chromium
 * project, because the fixture versions must not be active while chromium's fail-closed specs run.
 */

async function signedIn(browser: Browser, token: string): Promise<Page> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  return page;
}

/** Every API path the page asked for; a stub would answer without the real routes, none is installed. */
function apiPaths(page: Page): string[] {
  const paths: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`) && request.method() !== 'OPTIONS') {
      paths.push(`${request.method()} ${new URL(request.url()).pathname.replace('/api/v1', '')}`);
    }
  });
  return paths;
}

const offerAnswered = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.url().includes('/booking-offer') && response.request().method() === 'GET',
  );

test.describe.serial('FIX-FUL-006 booking from a published result, on the real server', () => {
  test.setTimeout(120_000);
  let staff: Awaited<ReturnType<typeof mintPlatformAdmin>>;

  test.beforeAll(async () => {
    await ensureFixtureZone();
    staff = await mintPlatformAdmin();
    await ensureTrade(staff, 'PLUMBING');
    await activateSchedulingFixture();
  });
  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-1, AC-2, AC-4: the homeowner sees the offer, books a morning block, sees the request listed and opens its tracking page', async ({
    browser,
  }) => {
    const owner = await mintPrincipal('homeowner');
    await registerFor(owner);
    const caseId = await concludedCase(owner, staff, 'PLUMBING');
    const page = await signedIn(browser, owner.token);
    const paths = apiPaths(page);

    const answered = offerAnswered(page);
    await page.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    await expect(page.getByTestId('result-page')).toBeVisible();
    expect((await answered).status()).toBe(200);
    await expect(page.getByTestId('booking-requests')).toHaveCount(0);
    await page.getByTestId('booking-entry').click();
    await expect(page).toHaveURL(new RegExp(`/diagnose/book\\?case=${caseId}$`));

    // the blocks the server offers, labelled in the region's zone with the part of the day
    const windows = page.getByTestId('booking-window');
    await expect(windows.first()).toBeVisible();
    const labels = await page.locator('label').filter({ has: windows }).allInnerTexts();
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label.trim()).toMatch(
        /^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, (morning, 8 AM to 12 PM|afternoon, 12 PM to 5 PM), Central Time$/,
      );
    }
    const morning = page.locator('label').filter({ hasText: 'morning' }).first();
    const chosen = (await morning.innerText()).trim();
    await morning.getByTestId('booking-window').check();
    await page.getByTestId('booking-review-button').click();
    await expect(page.getByTestId('booking-review-windows')).toHaveText(chosen);
    await page.getByTestId('booking-send').click();
    await expect(page).toHaveURL(/\/diagnose\/request\?request=[0-9a-f-]{36}$/);
    const requestId = new URL(page.url()).searchParams.get('request') ?? '';
    await expect(page.getByTestId('request-outcome')).toBeVisible();

    // back on the result, the request is listed and links to its tracking page
    await page.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    const link = page.getByTestId('booking-request-link');
    await expect(link).toHaveCount(1);
    await expect(page.getByTestId('booking-entry')).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${requestId}$`));
    await expect(page.getByTestId('request-outcome')).toBeVisible();

    expect(
      paths.some((p) => /^GET \/properties\/[^/]+\/diagnostics\/[^/]+\/booking-offer$/.test(p)),
    ).toBe(true);
    expect(paths).toContain('POST /service-requests');
  });

  test('a result whose reviewer named no trade shows no booking action', async ({ browser }) => {
    const owner = await mintPrincipal('homeowner');
    await registerFor(owner);
    const caseId = await concludedCase(owner, staff);
    const page = await signedIn(browser, owner.token);
    const answered = offerAnswered(page);
    await page.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    await expect(page.getByTestId('result-page')).toBeVisible();
    const response = await answered;
    expect(await response.json()).toMatchObject({ data: { booking_offer: null } });
    await expect(page.getByTestId('booking-entry')).toHaveCount(0);
    await page.goto(`${WEB_ORIGIN}/diagnose/book?case=${caseId}`);
    await expect(page.getByTestId('booking-no-offer')).toBeVisible();
  });

  test("another household's case shows nothing and its offer is refused", async ({ browser }) => {
    const owner = await mintPrincipal('homeowner');
    await registerFor(owner);
    const caseId = await concludedCase(owner, staff, 'PLUMBING');
    const stranger = await mintPrincipal('homeowner');
    await registerFor(stranger);
    const page = await signedIn(browser, stranger.token);
    await page.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    await expect(page.getByTestId('result-page')).toHaveCount(0);
    await expect(page.getByTestId('booking-entry')).toHaveCount(0);
    // the owner's property and case, asked by the stranger: the same 403 as an unknown property
    const read = await api<{ property_id: string }>(owner, 'GET', `/diagnostics/${caseId}`);
    const propertyId = read.body.data?.property_id ?? '';
    const foreign = await api(
      stranger,
      'GET',
      `/properties/${propertyId}/diagnostics/${caseId}/booking-offer`,
    );
    const unknown = await api(
      stranger,
      'GET',
      `/properties/${crypto.randomUUID()}/diagnostics/${caseId}/booking-offer`,
    );
    expect([foreign.status, unknown.status]).toEqual([403, 403]);
    const strip = (body: unknown) => JSON.stringify({ ...(body as object), meta: undefined });
    expect(strip(foreign.body)).toBe(strip(unknown.body));
  });
});
