import type { Browser, Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  OPERATIONS_ORIGIN,
  type StaffProvider,
  type TestPrincipal,
  WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintOpsAgent,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * G-ID-009-4, step 1, on the real server, with both apps: staff ask the homeowner in the app if Fixora
 * should go on looking, and the homeowner answers on the page of the request. No route is stubbed. The
 * staff identity provider is a stand-in, as in every spec, and the request and its offer are fixtures.
 */
test.describe.serial('staff ask the customer in the app', () => {
  test.setTimeout(150_000);
  let provider: StaffProvider;

  test.beforeAll(async () => {
    provider = await startStaffProvider();
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
    await provider.close();
  });

  /** A request of a real homeowner that a person at Fixora has, because no technician was found. */
  async function waiting() {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    const { requestId, offers } = await seedOffers(1, { requester: owner, propertyId });
    const admin = await mintPlatformAdmin();
    data(
      await api(admin, 'POST', `/manage/service-requests/${requestId}/escalate`, {
        reason_code: 'NO_ELIGIBLE_TECHNICIAN',
      }),
      200,
      'escalateManualDispatch',
    );
    return { owner, admin, requestId, technicianId: offers[0]?.technicianId };
  }

  async function homeownerTab(
    browser: Browser,
    owner: TestPrincipal,
    requestId: string,
  ): Promise<Page> {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${WEB_ORIGIN}/health`);
    await page.evaluate(
      ([key, value]) => {
        sessionStorage.setItem(key, value);
      },
      [FIXTURE_SESSION_KEY, owner.token] as const,
    );
    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${requestId}`);
    await expect(page.getByTestId('request-title')).toHaveText(
      'A person is looking at your request',
    );
    return page;
  }

  const ask = async (requestId: string): Promise<void> => {
    data(
      await api(
        (await mintOpsAgent()).principal,
        'POST',
        `/manage/service-requests/${requestId}/homeowner-question`,
        {},
      ),
      200,
      'askHomeowner',
    );
  };
  const stateOf = async (owner: TestPrincipal, requestId: string): Promise<string> =>
    data<{ state: string }>(
      await api(owner, 'GET', `/service-requests/${requestId}`),
      200,
      'getServiceRequest',
    ).state;

  test('staff press the button, the homeowner says yes, and staff read it', async ({ browser }) => {
    const { owner, requestId } = await waiting();
    const agent = await mintOpsAgent();
    const staff = await (await browser.newContext()).newPage();
    await staff.goto(`${OPERATIONS_ORIGIN}/ops/dispatch/${requestId}`);
    const account = provider.accountOf(agent.principal);
    await staff.getByLabel('Work email').fill(account.email);
    await staff.getByRole('button', { name: 'Email me a code' }).click();
    await staff.getByLabel('The code we emailed you').fill(account.code);
    await staff.getByRole('button', { name: 'Continue' }).click();
    const panel = staff.locator('[data-action="ask-customer"]');
    await panel.getByRole('button', { name: 'Review and confirm' }).click();
    await panel.getByRole('button', { name: /^Confirm: / }).click();
    await expect(staff.getByTestId('app-question')).toContainText('No answer yet.');

    const home = await homeownerTab(browser, owner, requestId);
    const question = home.getByTestId('keep-looking');
    await expect(question).toContainText('Do you still want us to keep looking?');
    await home.getByTestId('keep-looking-yes').click();
    await expect(question).toHaveAttribute('data-step', 'thanks');
    // nothing is asked twice
    await home.reload();
    await expect(home.getByTestId('request-title')).toBeVisible();
    await expect(question).toHaveCount(0);

    await staff.reload();
    await expect(staff.getByTestId('app-question')).toContainText('yes, keep looking');
    await expect(staff.getByTestId('customer-wish')).toContainText('they still want the work');
    expect(await stateOf(owner, requestId)).toBe('MANUAL_DISPATCH');
  });

  test('a no is the cancelling the homeowner has already', async ({ browser }) => {
    const { owner, requestId } = await waiting();
    await ask(requestId);
    const home = await homeownerTab(browser, owner, requestId);
    await home.getByTestId('keep-looking-no').click();
    expect(await stateOf(owner, requestId)).toBe('MANUAL_DISPATCH');
    await home.getByLabel('I no longer need this').check();
    await home.getByTestId('cancel-send').click();
    await expect(home.getByTestId('request-title')).toHaveText('This request was cancelled');
    await expect(home.getByTestId('keep-looking')).toHaveCount(0);
    expect(await stateOf(owner, requestId)).toBe('CANCELLED');
  });

  test('a yes on an old page, after a technician was found, is not needed any more', async ({
    browser,
  }) => {
    const { owner, admin, requestId, technicianId } = await waiting();
    await ask(requestId);
    const home = await homeownerTab(browser, owner, requestId);
    await expect(home.getByTestId('keep-looking-yes')).toBeVisible();
    data(
      await api(admin, 'POST', `/manage/service-requests/${requestId}/assign`, {
        assignee_technician_id: technicianId,
      }),
      200,
      'assignTechnician',
    );
    await home.getByTestId('keep-looking-yes').click();
    await expect(home.getByTestId('keep-looking')).toHaveAttribute('data-step', 'over');
    await expect(home.getByTestId('request-title')).toHaveText('A technician is assigned');
    expect(await stateOf(owner, requestId)).toBe('ASSIGNED');
  });

  test('two tabs: a cancellation in one stands, whatever the other one answers', async ({
    browser,
  }) => {
    for (const answeredFirst of [false, true]) {
      const { owner, requestId } = await waiting();
      await ask(requestId);
      const old = await homeownerTab(browser, owner, requestId);
      const other = await homeownerTab(browser, owner, requestId);
      await expect(old.getByTestId('keep-looking-yes')).toBeVisible();
      if (answeredFirst) {
        // the same yes comes a second time from the old tab: the server accepts it, and nothing is kept open
        await other.getByTestId('keep-looking-yes').click();
        await expect(other.getByTestId('keep-looking')).toHaveAttribute('data-step', 'thanks');
      }
      await other.getByTestId('cancel-request-open').click();
      await other.getByLabel('I no longer need this').check();
      await other.getByTestId('cancel-send').click();
      await expect(other.getByTestId('request-title')).toHaveText('This request was cancelled');

      const answered = old.waitForResponse(
        (r) => r.url().endsWith('/homeowner-question/answer') && r.request().method() === 'POST',
      );
      await old.getByTestId('keep-looking-yes').click();
      expect((await answered).status()).toBe(answeredFirst ? 200 : 409);
      await expect(old.getByTestId('keep-looking')).toHaveAttribute('data-step', 'over');
      await expect(old.getByTestId('request-title')).toHaveText('This request was cancelled');
      await expect(old.getByText('We keep your request open')).toHaveCount(0);
      expect(await stateOf(owner, requestId)).toBe('CANCELLED');
    }
  });
});
