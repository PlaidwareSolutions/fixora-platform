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
  drainOutbox,
  ensureFixtureZone,
  expect,
  fulfillmentRows,
  mintOpsAgent,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedVisit,
  setEngagementConsumers,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * FIX-VS-009, completion box 3: a forced failure of the owning command, seen by the person who asked
 * for it on the real Operations screen. No request of this file is intercepted and no API answer is
 * stubbed: the built Operations app, its own server, the real E2E API and PostgreSQL. Only the
 * identity provider's backend is a stand-in (`harness/operations.ts`), as in every spec.
 *
 * Staff take a scheduled visit back, so the request waits for a person; the failure event reaches
 * Operations through the real outbox and case intake. An operations agent signs in, opens the case
 * and runs "Take over dispatch" on a request that is already taken over: Fulfillment refuses. The
 * screen says REJECTED with the owning code, also after a reload; the request, its version and its
 * rows are what they were, for the household too.
 */
test.describe.serial('FIX-VS-009 a refused manual action on the Operations screen', () => {
  test.setTimeout(120_000);
  let provider: StaffProvider;

  test.beforeAll(async () => {
    provider = await startStaffProvider();
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await setEngagementConsumers(true);
  });

  test.afterAll(async () => {
    await setEngagementConsumers(false);
    await retireSchedulingFixture();
    await provider.close();
  });

  async function confirmed(page: Page, step: string): Promise<void> {
    const panel = page.locator(`[data-action="${step}"], [data-action^="${step}-"]`);
    await panel.getByRole('button', { name: 'Review and confirm' }).click();
    await panel.getByRole('button', { name: /^Confirm: / }).click();
  }

  test('Fulfillment refuses the takeover: the screen shows it, the request is unchanged', async ({
    browser,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    const visit = await seedVisit({ requester: owner, propertyId });
    const requestNow = async () =>
      data<{ state: string; version: number }>(
        await api(owner, 'GET', `/service-requests/${visit.requestId}`),
        200,
        'getServiceRequest',
      );
    data(
      await api(
        await mintPlatformAdmin(),
        'POST',
        `/manage/service-requests/${visit.requestId}/take-over`,
        {
          expected_version: (await requestNow()).version,
          reason_code: 'TECHNICIAN_UNAVAILABLE',
        },
      ),
      200,
      'takeOverServiceRequest',
    );
    await drainOutbox();

    // the case the intake opened, in the queue of its kind
    const agent = await mintOpsAgent();
    const queue = data<{ queues: { id: string; queue_key: string }[] }>(
      await api(agent.principal, 'GET', '/manage/ops/queues'),
      200,
      'listOpsQueues',
    ).queues.find((q) => q.queue_key === 'DISPATCH');
    const cases = data<{ cases: { id: string; subject_id: string; state: string }[] }>(
      await api(agent.principal, 'GET', `/manage/ops/queues/${queue?.id ?? ''}/cases?limit=100`),
      200,
      'listOpsQueueCases',
    ).cases.filter((c) => c.subject_id === visit.requestId);
    expect(cases).toEqual([expect.objectContaining({ state: 'OPEN' })]);
    const request = await requestNow();
    expect(request.state).toBe('MANUAL_DISPATCH');
    const rows = await fulfillmentRows(visit.requestId);

    // the agent signs in on the Operations app and opens the case
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${OPERATIONS_ORIGIN}/ops/cases/${cases[0]?.id ?? ''}`);
    const account = provider.accountOf(agent.principal);
    await page.getByLabel('Work email').fill(account.email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await page.getByLabel('The code we emailed you').fill(account.code);
    await page.getByRole('button', { name: 'Continue' }).click();

    const propose = page.locator('[data-action="propose"]');
    await propose.getByLabel('Kind').selectOption({ label: 'Take over dispatch' });
    await propose.getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
    await confirmed(page, 'propose');
    const action = page.locator('[data-manual-action]');
    const state = action.getByTestId('action-state');
    await expect(state).toHaveText('Proposed: waiting to be authorized.');
    await confirmed(page, 'authorize');
    await expect(state).toHaveText('Authorized: waiting to be executed.');
    await confirmed(page, 'execute');

    // the owning command refused it, and the person who asked sees that, now and after a reload
    const seen = async () => {
      await expect(state).toHaveText('Rejected by the owning domain. Nothing was changed.');
      await expect(action).toContainText('FULFILLMENT_INVALID_STATE_TRANSITION');
    };
    await expect(async () => {
      await page.getByRole('button', { name: 'Refresh' }).click();
      await expect(state).toContainText('Rejected', { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await seen();
    await page.reload();
    await seen();

    // and that sentence is true: the request, its version and every row of it are as they were
    expect(await requestNow()).toEqual(request);
    expect(await fulfillmentRows(visit.requestId)).toEqual(rows);
    await page.context().close();
  });
});
