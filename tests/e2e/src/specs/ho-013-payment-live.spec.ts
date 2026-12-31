import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import { cardFormStandIn } from '../harness/card-form-stand-in.js';
import {
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  agePrincipal,
  answerNextPayment,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  holdsAsked,
  mintMember,
  mintPlatformAdmin,
  mintPrincipal,
  newHoldsAsked,
  raisesAsked,
  renewPrincipal,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-013 hand-off H-3: the homeowner lets Fixora hold the price, in a real browser against the
 * REAL E2E composition. No answer of Fixora's API is stubbed anywhere in this file: the page, the
 * routes, Commerce, the provider-call record and PostgreSQL are the real ones, and every outcome is
 * compared with the server's own read.
 *
 * **Two stand-ins, both named:** the card provider behind the server is the scripted fake, and the
 * provider's card form in the browser is a stand-in served at the provider's address. So this is NOT
 * the round trip in the provider's test mode that acceptance criterion 1 asks for; that stays open.
 */
const PRICE = 12_550;
const NEW_TOTAL = 18_550;
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });

interface Payment {
  readonly id: string;
  readonly state: string;
  readonly authorizations: readonly { readonly amount: unknown }[];
  readonly capture?: unknown;
}
interface Job {
  readonly owner: TestPrincipal;
  readonly householdId: string;
  readonly requestId: string;
  readonly workOrderId: string;
  readonly technician: TestPrincipal;
  readonly version: number;
  /** The provider account of the company that is paid. */
  readonly account: string;
}

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

/** A visit on site with its price confirmed, at a company that can be paid; real routes throughout. */
async function pricedJob(): Promise<Job> {
  await ensureFixtureZone();
  const staff = await mintPlatformAdmin();
  const company = data<{ id: string }>(
    await api(staff, 'POST', '/manage/contractors', { legal_name: 'Fixture Plumbing LLC' }),
    201,
    'createContractor',
  );
  const account = await answerNextPayment({ answer: 'payee' });
  data(
    await api(staff, 'POST', `/manage/payees/${company.id}/onboarding`, {
      reason: 'fixture company for the payment journey',
    }),
    201,
    'startPayeeOnboarding',
  );
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const visit = await seedVisit({ requester: owner, propertyId, contractorId: company.id });
  const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(visit.technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments.find((a) => a.service_request_id === visit.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const made = data<{ work_order: { id: string; version: number } }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  for (const step of ['en-route', 'arrived'])
    data(
      await api(
        visit.technician,
        'POST',
        `/technician/appointments/${visit.appointmentId}/${step}`,
        {},
      ),
      200,
      step,
    );
  let version = made.version;
  for (const [path, body] of [
    ['/accept', {}],
    [
      '/scope/confirm/v2',
      {
        work_description: 'Clear the condensate line',
        price: { lines: [{ kind: 'LABOR', amount: usd(PRICE) }], total: usd(PRICE) },
      },
    ],
  ] as const)
    version = data<{ work_order: { version: number } }>(
      await api(visit.technician, 'POST', `/technician/work-orders/${made.id}${path}`, {
        expected_version: version,
        ...body,
      }),
      200,
      path,
    ).work_order.version;
  await answerNextPayment({ answer: 'customer' });
  return {
    owner,
    householdId,
    requestId: visit.requestId,
    workOrderId: made.id,
    technician: visit.technician,
    version,
    account,
  };
}

/** What the server holds of the job's newest payment, read as the homeowner. */
async function paymentOf(job: Job): Promise<Payment> {
  const status = data<{ payment: { id: string } | null }>(
    await api(job.owner, 'GET', `/work-orders/${job.workOrderId}/payment-status`),
    200,
    'getPaymentStatus',
  );
  if (status.payment === null) throw new Error('no payment yet');
  const answer = data<Payment | { payment: Payment }>(
    await api(job.owner, 'GET', `/payments/${status.payment.id}`),
    200,
    'getPayment',
  );
  return 'payment' in answer ? answer.payment : answer;
}

/** What the server says about raising the hold (H-5), read as the homeowner. */
const raiseSaid = async (job: Job): Promise<unknown> =>
  data<{ payment: { hold_raise: unknown } }>(
    await api(job.owner, 'GET', `/work-orders/${job.workOrderId}/payment-status`),
    200,
    'getPaymentStatus',
  ).payment.hold_raise;

/** The card holds the first price; the provider's reference of that hold. */
async function holdFirstPrice(page: Page, job: Job): Promise<string> {
  await signIn(page, job.owner);
  await page.goto(paymentPage(job));
  await openCardForm(page, job);
  const hold = await answerNextPayment({ answer: 'hold', amount_minor: PRICE });
  await page.getByTestId('payment-entry-confirm').click();
  await expect(title(page)).toHaveText('Your card is authorized', { timeout: 30_000 });
  return hold;
}

/** The technician starts and asks for more work; the homeowner approves the new total on the page. */
async function approveNewTotal(page: Page, job: Job): Promise<void> {
  const step = async (path: string, body: object, status: number): Promise<number> =>
    data<{ work_order: { version: number } }>(
      await api(job.technician, 'POST', `/technician/work-orders/${job.workOrderId}${path}`, body),
      status,
      path,
    ).work_order.version;
  const started = await step('/start', { expected_version: job.version }, 200);
  await step(
    '/scope-changes/v2',
    {
      expected_version: started,
      work_description: 'Also replace the trap',
      price: { lines: [{ kind: 'LABOR', amount: usd(NEW_TOTAL) }], total: usd(NEW_TOTAL) },
    },
    201,
  );
  await page.goto(`${WEB_ORIGIN}/service/${job.requestId}/scope-change`);
  await expect(page.getByTestId('change-proposed-price-total')).toHaveText('$185.50');
  // proposed is not approved: nothing may be asked for yet
  expect(await raiseSaid(job)).toBeNull();
  await page.getByTestId('change-approve').click();
  await page.getByTestId('change-confirm-send').click();
  await expect(page.getByTestId('change-outcome')).toHaveText(
    'Fixora recorded your approval of the change.',
  );
  // the way on to the new total stands on the page of the change
  const ask = page.getByTestId('payment-ask');
  await expect(ask).toHaveAttribute('data-ask', 'new_total');
  await expect(ask.getByRole('link')).toHaveAttribute('href', `/service/${job.requestId}/payment`);
}

const paymentPage = (job: Job): string => `${WEB_ORIGIN}/service/${job.requestId}/payment`;
const requestPage = (job: Job): string => `${WEB_ORIGIN}/diagnose/request?request=${job.requestId}`;
const card = (): string => `pm_standin_${randomUUID()}`;
const title = (page: Page) => page.getByTestId('payment-status-title');

async function openCardForm(page: Page, job: Job, button = 'payment-start'): Promise<string> {
  const handle = await answerNextPayment({ answer: 'card-form', account: job.account });
  await page.getByTestId(button).click();
  const entry = page.getByTestId('payment-entry');
  await expect(entry).toHaveAttribute('data-entry', 'provider');
  await expect(entry).toHaveAttribute('data-phase', 'ready');
  return handle;
}

test.describe.serial('FIX-HO-013 the card hold on the real server (scripted provider)', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });
  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('the homeowner sees the price, enters a card on the form, and the page ends on the hold the server has; two taps ask once', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await pricedJob();
    const outside: string[] = [];
    page.on('request', (request) => {
      const { hostname, href } = new URL(request.url());
      if (hostname !== '127.0.0.1') outside.push(href);
    });
    const method = card();
    const form = await cardFormStandIn(page, method);
    await signIn(page, job.owner);
    // the request's page says that a card is asked for, and leads there
    await page.goto(requestPage(job));
    await expect(page.getByTestId('payment-ask')).toHaveAttribute('data-ask', 'card');
    await checkAccessibility();
    await page.getByTestId('service-payment-link').click();
    await expect(page).toHaveURL(paymentPage(job));
    await expect(page.getByTestId('payment-scope-text')).toHaveText('Clear the condensate line');
    await expect(page.getByTestId('payment-price-total')).toHaveText('$125.50');
    await expect(title(page)).toHaveText('Not authorized yet');

    const handle = await openCardForm(page, job);
    // the server's own entry opened the form: the company's account, the handle and the public key
    expect(await form.opened()).toEqual([{ key: 'pk_test_standin', account: job.account, handle }]);
    expect((await paymentOf(job)).state).toBe('CREATED');
    expect(await holdsAsked(method)).toEqual([]);

    await answerNextPayment({ answer: 'hold', amount_minor: PRICE });
    await page.getByTestId('payment-entry-confirm').evaluate((button: HTMLElement) => {
      button.click();
      button.click();
    });
    await expect(title(page)).toHaveText('Your card is authorized', { timeout: 30_000 });
    await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.50');
    // the answer is shown, so "nothing is confirmed yet" is gone, and the page says that nothing is left to do
    await expect(page.getByTestId('payment-notice')).toHaveCount(0);
    await expect(page.getByTestId('payment-next')).toContainText('nothing more for you to do now');
    await checkAccessibility();
    expect(await paymentOf(job)).toMatchObject({
      state: 'AUTHORIZED',
      authorizations: [{ amount: usd(PRICE) }],
    });
    // one hold for exactly the price, on the card the form gave
    expect(await holdsAsked(method)).toEqual([String(PRICE)]);
    // the page asked nobody but Fixora and the provider's address, which the stand-in answers
    expect(new Set(outside)).toEqual(new Set(['https://js.stripe.com/v3/']));

    // once the card is held, the request's page asks for nothing and keeps the plain way there
    await page.goto(requestPage(job));
    await expect(page.getByTestId('service-payment-link')).toHaveText('Payment for this work');
    await expect(page.getByTestId('payment-ask')).toHaveCount(0);
  });

  test('a declined card holds nothing, and another card can be tried', async ({ page }) => {
    const job = await pricedJob();
    const declined = card();
    const form = await cardFormStandIn(page, declined);
    await signIn(page, job.owner);
    await page.goto(paymentPage(job));
    await openCardForm(page, job);
    await answerNextPayment({ answer: 'hold-declined' });
    await page.getByTestId('payment-entry-confirm').click();
    await expect(title(page)).toHaveText('No card is authorized', { timeout: 30_000 });
    const first = await paymentOf(job);
    expect(first).toMatchObject({ state: 'AUTH_FAILED', authorizations: [] });
    await expect(page.getByTestId('payment-notice')).toHaveCount(0);
    await expect(page.getByTestId('payment-next')).toContainText('or with another one');

    const other = card();
    form.use(other);
    await openCardForm(page, job);
    await answerNextPayment({ answer: 'hold', amount_minor: PRICE });
    await page.getByTestId('payment-entry-confirm').click();
    await expect(title(page)).toHaveText('Your card is authorized', { timeout: 30_000 });
    const second = await paymentOf(job);
    expect(second).toMatchObject({ state: 'AUTHORIZED', authorizations: [{ amount: usd(PRICE) }] });
    expect(second.id).not.toBe(first.id);
    expect(await holdsAsked(declined)).toEqual([String(PRICE)]);
    expect(await holdsAsked(other)).toEqual([String(PRICE)]);
  });

  test('when the provider never says what happened, the page settles on waiting, not on authorized, also after a reload', async ({
    page,
  }) => {
    const job = await pricedJob();
    const method = card();
    await cardFormStandIn(page, method);
    await signIn(page, job.owner);
    await page.goto(paymentPage(job));
    await openCardForm(page, job);
    await answerNextPayment({ answer: 'hold-unknown' });
    await page.getByTestId('payment-entry-confirm').click();
    await expect.poll(() => holdsAsked(method)).toEqual([String(PRICE)]);
    for (const again of [false, true]) {
      if (again) await page.reload();
      await expect(title(page)).toHaveText(
        /^(Waiting for the card provider|A person at Fixora is checking this payment)$/,
        { timeout: 30_000 },
      );
      await expect(page.getByTestId('payment-holds')).toHaveCount(0);
      await expect(page.getByTestId('payment-start')).toHaveCount(0);
    }
    expect(await paymentOf(job)).toMatchObject({
      state: 'AUTHORIZATION_PENDING',
      authorizations: [],
    });
    expect(await holdsAsked(method)).toHaveLength(1);
  });

  test('H-5: a new total that the homeowner approved is held only when they ask and the provider agrees; after a decline the first hold stays, another card is offered and not the declined one, and two taps ask once', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await pricedJob();
    const form = await cardFormStandIn(page, card());
    const hold = await holdFirstPrice(page, job);
    expect(await raiseSaid(job)).toBeNull();
    await expect(page.getByTestId('payment-raise')).toHaveCount(0);
    await approveNewTotal(page, job);

    await page.goto(paymentPage(job));
    const raise = page.getByTestId('payment-raise');
    await expect(raise).toHaveAttribute('data-standing', 'NEEDED');
    await expect(page.getByTestId('payment-price-total')).toHaveText('$185.50');
    await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.50');
    await checkAccessibility();
    // approving asked the provider for nothing
    expect(await raisesAsked(hold)).toEqual([]);

    const ask = page.getByTestId('payment-raise-ask');
    await answerNextPayment({ answer: 'raise-declined', hold });
    await ask.click();
    await expect(raise).toHaveAttribute('data-standing', 'NOT_RAISED', { timeout: 30_000 });
    await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.50');
    expect(await paymentOf(job)).toMatchObject({
      state: 'AUTHORIZED',
      authorizations: [{ amount: usd(PRICE) }],
    });
    expect(await raisesAsked(hold)).toEqual([String(NEW_TOTAL)]);

    // G-HO-013-H5-1: the bank will not raise it, so a new hold is offered, and what the bank may show is said.
    // The card was declined for this total, so only another card or support is offered
    await expect(page.getByTestId('payment-raise-text')).toContainText(
      'Your bank may show both holds for a short time.',
    );
    await expect(ask).toHaveCount(0);
    await expect(page.getByTestId('payment-support')).toBeVisible();
    const other = card();
    form.use(other);
    await openCardForm(page, job, 'payment-raise-other-card');
    await answerNextPayment({ answer: 'new-hold', amount_minor: NEW_TOTAL });
    await page.getByTestId('payment-entry-confirm').evaluate((button: HTMLElement) => {
      button.click();
      button.click();
    });
    await expect(page.getByTestId('payment-hold-amount')).toHaveText('$185.50', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('payment-earlier-hold')).toHaveText('$125.50');
    // the hold and the offer to hold are of one moment, also when the hold is made while the page reads
    await expect(raise).toHaveCount(0);
    await checkAccessibility();
    const now = await paymentOf(job);
    expect(now.state).toBe('AUTHORIZED');
    expect(now.capture ?? null).toBeNull();
    expect(now.authorizations.map((one) => one.amount)).toEqual([usd(PRICE), usd(NEW_TOTAL)]);
    // the refused raise, and one new hold on the other card: the two taps asked once
    expect(await raisesAsked(hold)).toEqual([String(NEW_TOTAL)]);
    expect(await newHoldsAsked(hold)).toEqual([{ amount: String(NEW_TOTAL), method: other }]);

    // both the first card and the new total are settled: the request's page asks for nothing
    await page.goto(requestPage(job));
    await expect(page.getByTestId('service-payment-link')).toHaveText('Payment for this work');
    await expect(page.getByTestId('payment-ask')).toHaveCount(0);
  });

  test('H-5: when the answer about the new total is lost, the page shows the first hold only and offers no second request, also after a reload', async ({
    page,
  }) => {
    const job = await pricedJob();
    await cardFormStandIn(page, card());
    const hold = await holdFirstPrice(page, job);
    await approveNewTotal(page, job);
    await page.goto(paymentPage(job));
    await answerNextPayment({ answer: 'raise-unknown' });
    await page.getByTestId('payment-raise-ask').click();
    await expect.poll(() => raisesAsked(hold)).toEqual([String(NEW_TOTAL)]);
    for (const again of [false, true]) {
      if (again) await page.reload();
      await expect(page.getByTestId('payment-raise')).toHaveAttribute(
        'data-standing',
        /^(WAITING|CHECKING)$/,
        { timeout: 30_000 },
      );
      await expect(page.getByTestId('payment-raise-ask')).toHaveCount(0);
      await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.50');
      await expect(page.getByTestId('payment-earlier-hold')).toHaveCount(0);
    }
    expect((await paymentOf(job)).authorizations.map((one) => one.amount)).toEqual([usd(PRICE)]);
    expect(await raisesAsked(hold)).toHaveLength(1);
  });

  test('AC-4: another member of the household may read the work, and is refused at the payment: no price, no way to pay, by the page and by the server', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await pricedJob();
    const member = await mintMember(job.householdId);
    const outsider = await mintPrincipal('homeowner');
    await createHouseholdFor(outsider);
    // a household member reads the work, so the refusal below is about the payment
    expect((await api(member, 'GET', `/work-orders/${job.workOrderId}/scope`)).status).toBe(200);
    const asked: string[] = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    for (const who of [member, outsider]) {
      await signIn(page, who);
      await page.goto(paymentPage(job));
      await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
      await expect(page.locator('main')).not.toContainText(/\$|Clear the condensate line/);
      await expect(page.getByTestId('payment-start')).toHaveCount(0);
    }
    await checkAccessibility();
    // the page of the request shows the member the work, no way to that refusal, and who can pay
    await signIn(page, member);
    await page.goto(requestPage(job));
    await expect(page.getByTestId('payment-not-yours')).toHaveText(
      'Only the person who asked for this visit can see its payment and pay. (Placeholder)',
    );
    await expect(page.getByTestId('service-payment-link')).toHaveCount(0);
    // the page of a change says it too
    await page.goto(`${WEB_ORIGIN}/service/${job.requestId}/scope-change`);
    await expect(page.getByTestId('change-none')).toBeVisible();
    await expect(page.getByTestId('payment-not-yours')).toBeVisible();
    await expect(page.getByTestId('payment-ask')).toHaveCount(0);
    expect(asked.filter((path) => path.includes('/payments/'))).toEqual([]);

    // the server refuses the same people, whatever a page would send
    const created = data<{ payment: { id: string; version: number } }>(
      await api(job.owner, 'POST', `/work-orders/${job.workOrderId}/payments`, {}),
      201,
      'createPayment',
    ).payment;
    const scope = data<{ current: { id: string } }>(
      await api(job.owner, 'GET', `/work-orders/${job.workOrderId}/scope`),
      200,
      'getCurrentScope',
    ).current;
    const method = card();
    for (const who of [member, outsider]) {
      for (const [verb, path, body] of [
        ['GET', `/work-orders/${job.workOrderId}/payment-status`, undefined],
        ['GET', `/payments/${created.id}`, undefined],
        ['POST', `/payments/${created.id}/payment-entry`, {}],
        [
          'POST',
          `/payments/${created.id}/authorize/v2`,
          {
            expected_version: created.version,
            scope_version_id: scope.id,
            payment_method_reference: method,
          },
        ],
      ] as const) {
        const answer = await api(who, verb, path, body);
        // the same refusal for both: neither learns whether there is a payment
        expect([answer.status, answer.body.error?.code], `${verb} ${path}`).toEqual([
          403,
          'AUTH_FORBIDDEN',
        ]);
      }
    }
    expect(await holdsAsked(method)).toEqual([]);
    expect(await paymentOf(job)).toMatchObject({ state: 'CREATED', authorizations: [] });
  });

  test('no card is asked for where the server takes none: while a change waits for the answer, and after the work was cancelled while its request still stands', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await pricedJob();
    const staff = await mintPlatformAdmin();
    const workOf = async () =>
      data<{ version: number; state: string }>(
        await api(staff, 'GET', `/manage/work-orders/${job.workOrderId}`),
        200,
        'getWorkOrderAsStaff',
      );
    const asTechnician = async (path: string, body: object, status: number) => {
      const { version } = await workOf();
      data(
        await api(job.technician, 'POST', `/technician/work-orders/${job.workOrderId}${path}`, {
          expected_version: version,
          ...body,
        }),
        status,
        path,
      );
    };
    const createRefused = async () => {
      const answer = await api(job.owner, 'POST', `/work-orders/${job.workOrderId}/payments`, {});
      expect([answer.status, answer.body.error?.code]).toEqual([
        409,
        'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
      ]);
    };
    await asTechnician('/start', {}, 200);
    await asTechnician(
      '/scope-changes/v2',
      {
        work_description: 'Also replace the trap',
        price: { lines: [{ kind: 'LABOR', amount: usd(NEW_TOTAL) }], total: usd(NEW_TOTAL) },
      },
      201,
    );
    await createRefused();
    await signIn(page, job.owner);
    await page.goto(requestPage(job));
    await expect(page.getByTestId('service-payment-link')).toHaveText('Payment for this work');
    await expect(page.getByTestId('payment-ask')).toHaveCount(0);
    await page.goto(paymentPage(job));
    await expect(page.getByTestId('payment-not-now')).toHaveAttribute('data-why', 'change_waits');
    await expect(page.getByTestId('payment-start')).toHaveCount(0);
    await checkAccessibility();

    // the homeowner declines, the technician ends the work, a person at Fixora confirms it
    await page.getByTestId('payment-not-now').getByRole('link').click();
    await page.getByTestId('change-reject').click();
    await page.getByTestId('change-confirm-send').click();
    await expect(page.getByTestId('change-outcome')).toHaveText(
      'Fixora recorded that you declined the change.',
    );
    await asTechnician('/rejection-path', { choice: 'CANCEL' }, 201);
    data(
      await api(staff, 'POST', `/manage/work-orders/${job.workOrderId}/rejection-path/confirm`, {
        expected_version: (await workOf()).version,
      }),
      200,
      'confirmRejectionPath',
    );
    expect((await workOf()).state).toBe('CANCELLED');
    // nothing moves the request: it still counts as active
    expect(
      data<{ state: string }>(
        await api(job.owner, 'GET', `/service-requests/${job.requestId}`),
        200,
        'getServiceRequest',
      ).state,
    ).toBe('SCHEDULED');
    await createRefused();
    await page.goto(paymentPage(job));
    await expect(page.getByTestId('payment-price-total')).toHaveText('$125.50');
    await expect(page.getByTestId('payment-not-now')).toHaveAttribute('data-why', 'work_ended');
    await expect(page.getByTestId('payment-start')).toHaveCount(0);
    await checkAccessibility();
  });

  test('AC-4: a sign-in older than 15 minutes holds nothing: the page asks to sign in again, and the same card is then sent once', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await pricedJob();
    const method = card();
    await cardFormStandIn(page, method);
    await signIn(page, job.owner);
    await page.goto(paymentPage(job));
    await openCardForm(page, job);
    await agePrincipal(job.owner, 20);
    await page.getByTestId('payment-entry-confirm').click();
    await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
    await expect(page.getByTestId('payment-step-up')).toContainText('15 minutes');
    await checkAccessibility();
    expect(await holdsAsked(method)).toEqual([]);

    const renewed = await renewPrincipal(job.owner);
    const panel = page.getByRole('region', { name: 'Your session has ended' });
    await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
    await panel.getByRole('button', { name: 'Sign in' }).click();
    await expect(panel).toHaveCount(0);
    // the sign-in sends nothing by itself
    await page.waitForTimeout(2_000);
    expect(await holdsAsked(method)).toEqual([]);

    await answerNextPayment({ answer: 'hold', amount_minor: PRICE });
    await page.getByTestId('payment-resend').click();
    await expect(title(page)).toHaveText('Your card is authorized', { timeout: 30_000 });
    expect(await holdsAsked(method)).toEqual([String(PRICE)]);
    expect(await paymentOf({ ...job, owner: renewed })).toMatchObject({
      state: 'AUTHORIZED',
      authorizations: [{ amount: usd(PRICE) }],
    });
  });
});
