import type { Page } from '@playwright/test';

import {
  OPERATIONS_ORIGIN,
  type StaffProvider,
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
  seedVisit,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * G-FUL-002-1, Q7a, from the screen: a homeowner asks staff to close a request that waits for a
 * person. An operations agent records the call on the real Operations page and closes the request; the
 * real API decides. Only the staff identity provider is a stand-in, as in every spec.
 */
test.describe.serial('staff close a request because its homeowner asked', () => {
  test.setTimeout(120_000);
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

  async function confirmed(page: Page, step: string): Promise<void> {
    const panel = page.locator(`[data-action="${step}"]`);
    await panel.getByRole('button', { name: 'Review and confirm' }).click();
    await panel.getByRole('button', { name: /^Confirm: / }).click();
  }

  test('the call is recorded, the wish opens the close, and the homeowner reads why', async ({
    browser,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    const visit = await seedVisit({ requester: owner, propertyId });
    const requestNow = async () =>
      data<{ state: string; version: number; closed_by_staff?: { reason_code: string | null } }>(
        await api(owner, 'GET', `/service-requests/${visit.requestId}`),
        200,
        'getServiceRequest',
      );
    data(
      await api(
        await mintPlatformAdmin(),
        'POST',
        `/manage/service-requests/${visit.requestId}/take-over`,
        { expected_version: (await requestNow()).version, reason_code: 'CUSTOMER_REQUEST' },
      ),
      200,
      'takeOverServiceRequest',
    );

    const agent = await mintOpsAgent();
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${OPERATIONS_ORIGIN}/ops/dispatch/${visit.requestId}`);
    const account = provider.accountOf(agent.principal);
    await page.getByLabel('Work email').fill(account.email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await page.getByLabel('The code we emailed you').fill(account.code);
    await page.getByRole('button', { name: 'Continue' }).click();

    const close = page
      .locator('[data-action="close-asked"]')
      .getByRole('button', { name: 'Review and confirm' });
    const record = page.locator('[data-action="record-contact"]');
    await expect(close).toBeDisabled();
    for (const outcome of ['NOT_REACHED', 'ASKED_TO_CLOSE']) {
      await record.getByLabel('How you tried').selectOption('PHONE');
      await record.getByLabel('What came of it').selectOption(outcome);
      await confirmed(page, 'record-contact');
      await expect(record.getByLabel('How you tried')).toHaveValue('');
    }
    await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(2);
    await expect(close).toBeEnabled();
    await confirmed(page, 'close-asked');
    await expect(page.getByTestId('done')).toContainText('The request is closed');
    await expect(page.getByTestId('request-state')).toHaveText('Cancelled');

    expect(await requestNow()).toMatchObject({
      state: 'CANCELLED',
      closed_by_staff: { reason_code: 'HOMEOWNER_ASKED' },
    });
  });
});
