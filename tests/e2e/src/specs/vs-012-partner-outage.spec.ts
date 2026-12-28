import type { Browser, Locator, Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  MANAGEMENT_ORIGIN,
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
  mintPlatformAdmin,
  mintPrincipal,
  partnerState,
  retireSchedulingFixture,
  seedVisit,
  setPartnerLane,
  setPartnerMode,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * FIX-VS-012 Part 2a: the partner integration on the REAL Management screen, and a partner outage
 * beside a homeowner's visit. No request of this file is intercepted and no API answer is stubbed:
 * the built Management and homeowner apps, their servers, the real E2E API and PostgreSQL. Two
 * things are stand-ins: the identity provider's backend, as in every spec, and the partner, which is
 * the scripted one (OD-W10-03 A). The worker's Ecosystem consumers and jobs run on a schedule of
 * their own; no step of this file runs a job.
 *
 * 1. Staff connect the partner on the screen: the partner, its integration, an endpoint, the
 *    referenced variable, the test, the activation. A test delivery is acknowledged.
 * 2. The partner stops answering. While a delivery and a health check are both kept waiting, a
 *    homeowner's visit goes the way it went with the partner healthy.
 * 3. The delivery ends as failed, a person finds it on the screen and records a resolution.
 */
const PARTNER = 'e2e-scripted';
const PARTNER_NAME = 'Scripted Test Partner';
const SIGNING_VARIABLE = 'INTEGRATION_SECRET_E2E_SIGNING';
const HOOK = 'https://hooks.acme-partner.com/in';

interface Integration {
  readonly id: string;
  readonly state: string;
  readonly endpoints: readonly { readonly id: string }[];
}
interface Item {
  readonly id: string;
  readonly kind: string;
  readonly reason_code: string;
  readonly subject_id: string;
}

test.describe.serial('FIX-VS-012 a partner outage does not reach a homeowner', () => {
  test.setTimeout(180_000);
  let provider: StaffProvider;
  let staff: TestPrincipal;
  let page: Page;
  let partnerId = '';
  let integrationId = '';
  let healthy: unknown;
  /** What must never be in a byte the partner is sent. */
  const personal: string[] = [];

  test.beforeAll(async ({ browser }) => {
    provider = await startStaffProvider();
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await ensureFixtureZone();
    staff = await mintPlatformAdmin();
    page = await (await browser.newContext()).newPage();
    await setPartnerMode('answering');
    await setPartnerLane(true);
  });

  test.afterAll(async () => {
    await setPartnerMode('answering');
    await setPartnerLane(false);
    await retireSchedulingFixture();
    await page.context().close();
    await provider.close();
  });

  const panel = (id: string): Locator => page.locator(`[data-action="${id}"]`);
  /** Opens every closed part of the screen, as a person does by its own line. */
  async function openAll(): Promise<void> {
    const closed = page.locator('main details:not([open]) > summary');
    while ((await closed.count()) > 0) await closed.first().click();
  }
  async function openPanel(id: string): Promise<void> {
    await panel(id).waitFor({ state: 'attached' });
    await openAll();
  }
  async function confirm(id: string, outcome: string): Promise<void> {
    await openPanel(id);
    await panel(id).getByRole('button', { name: 'Review and confirm' }).click();
    await panel(id)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.getByTestId('outcome')).toContainText(outcome);
  }
  const state = (): Locator =>
    page.locator(`[data-partner="${PARTNER}"]`).getByTestId('integration-state');

  const integration = async (): Promise<Integration> =>
    data<Integration>(
      await api(staff, 'GET', `/manage/integrations/${integrationId}`),
      200,
      'getIntegrationStatus',
    );
  const openItems = async (): Promise<readonly Item[]> =>
    data<{ items: Item[] }>(
      await api(staff, 'GET', '/manage/integrations/attention-items'),
      200,
      'listAttentionItems',
    ).items;
  const deliveryState = async (id: string): Promise<string> =>
    data<{ state: string }>(
      await api(staff, 'GET', `/manage/integrations/${integrationId}/webhook-deliveries/${id}/v2`),
      200,
      'getWebhookDeliveryV2',
    ).state;

  /**
   * A homeowner's visit: booked, offered, accepted and scheduled through the real routes, then
   * followed by the homeowner on the real screen while the technician sets out and arrives. What it
   * answers holds no id and no time, so two visits can be compared.
   */
  async function visit(browser: Browser): Promise<unknown> {
    const owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    const booked = await seedVisit({ requester: owner, propertyId });
    personal.push(householdId, propertyId, booked.requestId, booked.appointmentId);
    const home = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    const seen: string[] = [];
    try {
      await home.goto(`${WEB_ORIGIN}/health`);
      await home.evaluate(
        ([key, value]) => {
          sessionStorage.setItem(key, value);
        },
        [FIXTURE_SESSION_KEY, owner.token] as const,
      );
      const look = async (outcome: string): Promise<void> => {
        await home.goto(`${WEB_ORIGIN}/diagnose/request?request=${booked.requestId}`);
        await expect(home.getByTestId('appointment')).toHaveAttribute('data-outcome', outcome);
        seen.push(outcome);
      };
      await look('scheduled');
      for (const step of ['en-route', 'arrived'] as const) {
        data(
          await api(
            booked.technician,
            'POST',
            `/technician/appointments/${booked.appointmentId}/${step}`,
            {},
          ),
          200,
          step,
        );
        await look(step === 'en-route' ? 'enroute' : 'arrived');
      }
    } finally {
      await home.context().close();
    }
    const request = data<{ state: string; version: number }>(
      await api(owner, 'GET', `/service-requests/${booked.requestId}`),
      200,
      'getServiceRequest',
    );
    const appointment = data<{ state: string; version: number }>(
      await api(owner, 'GET', `/appointments/${booked.appointmentId}`),
      200,
      'getAppointment',
    );
    return {
      seen,
      request: [request.state, request.version],
      appointment: [appointment.state, appointment.version],
    };
  }

  test('1. staff connect the partner on the screen; its test delivery is acknowledged; a visit with the partner healthy', async ({
    browser,
  }) => {
    await page.goto(`${MANAGEMENT_ORIGIN}/manage/partners`);
    const account = provider.accountOf(staff);
    await page.getByLabel('Work email').fill(account.email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await page.getByLabel('The code we emailed you').fill(account.code);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Partners and integrations' }),
    ).toBeVisible();

    await openPanel('create-partner');
    await page.getByLabel('Partner label').fill(PARTNER);
    await page.getByLabel('Partner display name').fill(PARTNER_NAME);
    await confirm('create-partner', 'The partner was created');
    partnerId =
      data<{ items: { id: string; partner_key: string }[] }>(
        await api(staff, 'GET', '/manage/partners'),
        200,
        'listPartners',
      ).items.find((p) => p.partner_key === PARTNER)?.id ?? '';

    await openPanel(`create-integration-${partnerId}`);
    await page.getByLabel(`Integration label for ${PARTNER_NAME}`).fill('scripted-partner');
    await confirm(`create-integration-${partnerId}`, 'The integration was created');
    await expect(state()).toHaveText('Draft');
    integrationId =
      data<{ items: { id: string; partner_id: string }[] }>(
        await api(staff, 'GET', '/manage/integrations'),
        200,
        'listIntegrations',
      ).items.find((i) => i.partner_id === partnerId)?.id ?? '';

    // a private address is refused by the real guard, and the screen says so
    await openPanel(`register-endpoint-${integrationId}`);
    const address = page.getByLabel('Endpoint address for Scripted partner');
    await address.fill('https://10.0.0.5/in');
    const register = panel(`register-endpoint-${integrationId}`);
    await register.getByRole('button', { name: 'Review and confirm' }).click();
    await register.getByRole('button', { name: /^Confirm: / }).click();
    await expect(page.locator('main')).toContainText('INTEGRATION_ENDPOINT_REFUSED');
    expect((await integration()).endpoints).toEqual([]);
    await address.fill(HOOK);
    await confirm(`register-endpoint-${integrationId}`, 'The endpoint was registered');

    await openPanel(`rotate-${integrationId}`);
    await page.getByLabel('Purpose of the new reference').selectOption('OUTBOUND_SIGNING');
    await page.getByLabel('Endpoint it signs for').selectOption({ index: 1 });
    await page.getByLabel('Railway variable name for Scripted partner').fill(SIGNING_VARIABLE);
    await confirm(`rotate-${integrationId}`, 'credential references were changed');
    await confirm(`configure-${integrationId}`, 'The integration was configured');
    await confirm(`test-${integrationId}`, 'The test answered: passed');
    await openPanel(`grant-${partnerId}`);
    await page.getByLabel(`Entitlement to grant to ${PARTNER_NAME}`).selectOption('WEBHOOK_TEST');
    await page.getByLabel(`Reason code for the grant to ${PARTNER_NAME}`).fill('SCRIPTED_TEST');
    await confirm(`grant-${partnerId}`, 'The entitlement was granted');
    await confirm(`activate-${integrationId}`, 'The integration was activated');
    await expect(state()).toHaveText('Active');
    // after creation neither the value nor the name of the variable is on the screen
    await page.reload();
    await expect(state()).toHaveText('Active');
    await openAll();
    await expect(page.locator('main')).not.toContainText(SIGNING_VARIABLE);

    // the schedule sends it: nobody runs a job here
    const endpointId = (await integration()).endpoints[0]?.id ?? '';
    await confirm(`test-delivery-${endpointId}`, 'test delivery');
    await expect
      .poll(async () => (await partnerState()).attempts.length, { timeout: 20_000 })
      .toBe(1);
    const [sent] = (await partnerState()).attempts;
    await expect.poll(() => deliveryState(sent?.delivery_id ?? '')).toBe('ACKNOWLEDGED');
    expect(await openItems()).toEqual([]);

    healthy = await visit(browser);
    expect(healthy).toEqual({
      seen: ['scheduled', 'enroute', 'arrived'],
      request: ['SCHEDULED', expect.any(Number)],
      appointment: ['ARRIVED', expect.any(Number)],
    });
  });

  test('2. the partner stops answering: a visit made meanwhile goes the same way; the delivery fails and a person records the resolution', async ({
    browser,
  }) => {
    await setPartnerMode('holding');
    const before = (await partnerState()).attempts.length;
    const endpointId = (await integration()).endpoints[0]?.id ?? '';
    await confirm(`test-delivery-${endpointId}`, 'test delivery');
    // both calls of the lane are inside the partner now, and stay there
    const held = { deliver: 1, test_connection: 1 };
    await expect
      .poll(async () => (await partnerState()).holding, { timeout: 20_000 })
      .toEqual(held);

    expect(await visit(browser)).toEqual(healthy);
    const during = await partnerState();
    expect(during.holding, 'the partner kept both calls for the whole visit').toEqual(held);
    expect(during.attempts).toHaveLength(before + 1);
    const failed = during.attempts.at(-1)?.delivery_id ?? '';
    expect(await deliveryState(failed)).not.toBe('ACKNOWLEDGED');

    // the held call is lost, and every later one times out
    await setPartnerMode('down');
    await expect.poll(() => deliveryState(failed), { timeout: 30_000 }).toBe('FAILED_FINAL');
    expect((await partnerState()).attempts.map((a) => a.delivery_id).slice(before)).toEqual([
      failed,
      failed,
      failed,
    ]);
    // no failure moves the integration by itself (OD-W10-11 A)
    expect((await integration()).state).toBe('ACTIVE');

    const mine = (items: readonly Item[]): Item | undefined =>
      items.find((i) => i.kind === 'DELIVERY_FAILED_FINAL' && i.subject_id === failed);
    const item = mine(await openItems());
    expect(item).toBeDefined();
    const row = page.locator(`[data-item="${item?.id ?? ''}"]`);
    await page.reload();
    await expect(row).toContainText('Delivery failed final');
    await expect(row).toContainText(PARTNER_NAME);
    const resolve = `resolve-${item?.id ?? ''}`;
    await openPanel(resolve);
    await row
      .getByLabel('Resolution code for this Delivery failed final item')
      .fill('TOLD_PARTNER');
    await confirm(resolve, 'The item was resolved');
    await expect(row).toHaveCount(0);
    expect(mine(await openItems())).toBeUndefined();
    // it records that a person dealt with it; it does not send again
    expect(await deliveryState(failed)).toBe('FAILED_FINAL');
    await page.reload();
    await expect(page.getByTestId('attention')).toBeVisible();
    await expect(row).toHaveCount(0);

    // nothing the partner was sent names a home, a request or a visit
    const sent = (await partnerState()).attempts.map((a) => a.body).join('\n');
    expect(sent).toContain(integrationId);
    expect(personal).toHaveLength(8);
    for (const id of personal) expect(sent).not.toContain(id);
  });
});
