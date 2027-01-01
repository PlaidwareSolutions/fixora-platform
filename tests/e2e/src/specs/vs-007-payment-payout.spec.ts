import { randomUUID } from 'node:crypto';

import type { Browser, Page } from '@playwright/test';

import {
  CONTRACTOR_ORIGIN,
  type Company,
  FIXTURE_SESSION_KEY,
  OPERATIONS_ORIGIN,
  type StaffProvider,
  TECHNICIAN_WEB_ORIGIN,
  type TestPrincipal,
  WEB_ORIGIN,
  activateCommerceFixtures,
  activateCompletionFixture,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  answerNextPayment,
  api,
  cardFields,
  createHouseholdFor,
  createPropertyFor,
  data,
  drainOutbox,
  ensureFixtureZone,
  expect,
  holdsAsked,
  mintPlatformAdmin,
  mintPrincipal,
  moneySent,
  reportPayoutPaid,
  retireCommerceFixtures,
  retireCompletionFixture,
  retireSchedulingFixture,
  runPayoutJob,
  seedContractorAdmin,
  seedVisit,
  setCommerceConsumers,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * FIX-VS-007 Part 2a: the money of a job on the LOCAL stack, in real browsers: a homeowner, a
 * technician, the company's administrator and a staff member, each in their own app and session. No
 * request is intercepted and no answer of Fixora's API is stubbed: the four built apps, the routes,
 * Commerce, the provider-call record, the webhook route and PostgreSQL are the real ones.
 *
 * It is NOT the Staging run that box 2 asks for: no provider, card or money exists here. Stand-ins:
 * S1. the payment provider behind the server: the scripted fake (`e2e-payments.ts`). Its report that a
 *     payout was paid is signed with the test verifier's secret and sent to the real webhook route;
 * S2. the provider's card form in the browser (`card-fields.ts`), and the identity provider's backend
 *     behind the staff sign-in (`operations.ts`), as in every spec;
 * S3. the arrived visit (`seedVisit`), and the technician's steps up to the after-work photo, through the
 *     real routes: their screens are FIX-VS-005 and FIX-VS-006's proof. The completion is on the screen;
 * S4. the worker's schedule: its consumer is fed in process and each payout job is run once, on request;
 * S5. FIXTURE versions of the fee, refund, payout release, completion and scheduling rules. Test values.
 */
const PRICE = 12_550;
/** The test fee of 10% and the provider's card fee of 3.00 USD leave 109.95 for the company. */
const CARD_FEE = 300;
const PAYOUT = PRICE - PRICE / 10 - CARD_FEE;
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const REASON = 'Test reason of the payment journey';
const SLOW = { timeout: 30_000 } as const;

interface Job {
  readonly owner: TestPrincipal;
  readonly technician: TestPrincipal;
  readonly requestId: string;
  readonly workOrderId: string;
  version: number;
}
interface PaidCompany extends Company {
  /** The company's account at the provider. */
  readonly account: string;
}

async function newTab(browser: Browser, origin: string, who: TestPrincipal): Promise<Page> {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await page.goto(`${origin}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, who.token] as const,
  );
  return page;
}

/** A company that can be paid. Whoever sets it up may release none of its payouts (OD-COM-002-06). */
async function paidCompany(name: string): Promise<PaidCompany> {
  const company = await seedContractorAdmin(name);
  const account = await answerNextPayment({ answer: 'payee' });
  data(
    await api(company.staff, 'POST', `/manage/payees/${company.organizationId}/onboarding`, {
      reason: REASON,
    }),
    201,
    'startPayeeOnboarding',
  );
  return { ...company, account };
}

/** One step of the technician on the work order, at its current version. */
async function step(job: Job, path: string, body: Record<string, unknown> = {}): Promise<void> {
  job.version = data<{ work_order: { version: number } }>(
    await api(job.technician, 'POST', `/technician/work-orders/${job.workOrderId}${path}`, {
      expected_version: job.version,
      ...body,
    }),
    200,
    path,
  ).work_order.version;
}

/** A visit on site whose price the technician confirmed. */
async function pricedJob(company: PaidCompany): Promise<Job> {
  const owner = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const { technician, requestId, appointmentId } = await seedVisit({
    requester: owner,
    propertyId,
    contractorId: company.organizationId,
  });
  const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments.find((a) => a.service_request_id === requestId);
  const made = data<{ work_order: { id: string; version: number } }>(
    await api(company.staff, 'POST', '/manage/work-orders', { assignment_id: assignment?.id }),
    201,
    'createWorkOrder',
  ).work_order;
  for (const move of ['en-route', 'arrived'])
    data(
      await api(technician, 'POST', `/technician/appointments/${appointmentId}/${move}`, {}),
      200,
      move,
    );
  const job: Job = {
    owner,
    technician,
    requestId,
    workOrderId: made.id,
    version: made.version,
  };
  await step(job, '/accept');
  await step(job, '/scope/confirm/v2', {
    work_description: 'Clear the condensate line',
    price: { lines: [{ kind: 'LABOR', amount: usd(PRICE) }], total: usd(PRICE) },
  });
  return job;
}

/** The after-work photo, through the real routes and the loopback store. */
async function afterPhoto(job: Job): Promise<void> {
  const base = `/technician/work-orders/${job.workOrderId}/evidence`;
  const size = 2048;
  const asked = data<{
    evidence: { id: string };
    upload: { upload_url: string; required_headers: Record<string, string> };
  }>(
    await api(job.technician, 'POST', base, {
      evidence_kind: 'AFTER',
      content_type: 'image/jpeg',
      size_bytes: size,
    }),
    201,
    'requestCompletionEvidenceUpload',
  );
  const headers = { ...asked.upload.required_headers };
  delete headers['content-length'];
  const put = await fetch(asked.upload.upload_url, {
    method: 'PUT',
    headers,
    body: Buffer.alloc(size, 0xff),
  });
  expect(put.ok).toBe(true);
  data(
    await api(job.technician, 'POST', `${base}/${asked.evidence.id}/attach`, {}),
    200,
    'attachCompletionEvidence',
  );
}

const title = (page: Page) => page.getByTestId('payment-status-title');

/** The homeowner sees the price, enters a card and lets Fixora hold exactly that price. */
async function cardHeld(page: Page, job: Job, account: string, card: string): Promise<string> {
  await page.goto(`${WEB_ORIGIN}/service/${job.requestId}/payment`);
  await expect(page.getByTestId('payment-price-total')).toHaveText('$125.50');
  await answerNextPayment({ answer: 'customer' });
  await answerNextPayment({ answer: 'card-form', account });
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-entry')).toHaveAttribute('data-phase', 'ready');
  await answerNextPayment({ answer: 'hold', amount_minor: PRICE });
  await page.getByTestId('payment-entry-confirm').click();
  await expect(title(page)).toHaveText('Your card is authorized', SLOW);
  expect(await holdsAsked(card)).toEqual([String(PRICE)]);
  const { payment } = data<{ payment: { id: string } }>(
    await api(job.owner, 'GET', `/work-orders/${job.workOrderId}/payment-status`),
    200,
    'getPaymentStatus',
  );
  return payment.id;
}

/** The technician completes the work on the screen, and the completion reaches Commerce. */
async function completedOnScreen(browser: Browser, job: Job): Promise<Page> {
  await step(job, '/start');
  await afterPhoto(job);
  const page = await newTab(browser, TECHNICIAN_WEB_ORIGIN, job.technician);
  await page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs/${job.requestId}/complete`);
  await page.getByTestId('completion-open').click();
  await page.getByTestId('completion-confirm-yes').click();
  await expect(page.getByTestId('completion-result')).toContainText('waits for the homeowner');
  await drainOutbox();
  return page;
}

const ANSWERED =
  /^(Asked\. The outcome is not known yet|The provider’s answer is confirmed and applied)/;

/** One staff command: the reason, the statement, then the confirmation. */
async function confirmed(page: Page, action: string, fill?: () => Promise<void>): Promise<void> {
  const panel = page.locator(`[data-action="${action}"]`);
  await fill?.();
  const reason = panel.getByLabel('Reason (required)');
  await reason.fill(REASON);
  await panel.getByRole('button', { name: /^Review and confirm/ }).click();
  await expect(page.getByTestId(`${action}-statement`)).toBeVisible();
  await panel.getByRole('button', { name: /^Confirm: / }).click();
  // a page left before the server's answer keeps the request as unanswered, and offers no new refund
  await expect(page.getByText(ANSWERED)).toBeVisible(SLOW);
}

/** The provider is asked after the staff member's answer: the page is read again until it shows the state. */
async function reads(page: Page, testId: string, text: string): Promise<void> {
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId(testId)).toHaveText(text, { timeout: 3_000 });
  }).toPass(SLOW);
}

test.describe
  .serial('FIX-VS-007 Part 2a: the money of a job in the four apps, local stack, scripted provider', () => {
  test.setTimeout(180_000);
  let provider: StaffProvider;
  let company: PaidCompany;
  let staff: Page;
  const pages: Page[] = [];
  const opened = async (page: Promise<Page>): Promise<Page> => {
    pages.push(await page);
    return page;
  };

  test.beforeAll(async ({ browser }) => {
    provider = await startStaffProvider();
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await activateCompletionFixture();
    await activateCommerceFixtures();
    await setCommerceConsumers(true);
    await ensureFixtureZone();
    company = await paidCompany('Fixture Payment LLC');
    // the staff member of the journey is not the one who set the company up
    staff = await opened((await browser.newContext()).newPage());
    await staff.goto(`${OPERATIONS_ORIGIN}/ops/payments`);
    const account = provider.accountOf(await mintPlatformAdmin());
    await staff.getByLabel('Work email').fill(account.email);
    await staff.getByRole('button', { name: 'Email me a code' }).click();
    await staff.getByLabel('The code we emailed you').fill(account.code);
    await staff.getByRole('button', { name: 'Continue' }).click();
    await expect(staff.getByRole('heading', { level: 1 })).toBeVisible();
  });

  test.afterAll(async () => {
    const failures: unknown[] = [];
    for (const undo of [
      () => setCommerceConsumers(false),
      retireCommerceFixtures,
      retireCompletionFixture,
      retireSchedulingFixture,
      ...pages.map((page) => () => page.context().close()),
      () => provider.close(),
    ]) {
      try {
        await undo();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  });

  test('one job through the four apps: the homeowner lets Fixora hold the price, the technician completes, staff charge it once, a payout the provider refuses is found and sent again, and the company and the technician see it paid', async ({
    browser,
  }) => {
    const before = await moneySent();
    const job = await pricedJob(company);
    const home = await opened(newTab(browser, WEB_ORIGIN, job.owner));
    const card = `pm_standin_${randomUUID()}`;
    await cardFields(home, card);
    const paymentId = await cardHeld(home, job, company.account, card);
    const tech = await opened(completedOnScreen(browser, job));

    // staff charge what is held; nothing was charged before
    expect(await moneySent()).toEqual(before);
    await staff.goto(`${OPERATIONS_ORIGIN}/ops/payments/${paymentId}`);
    await expect(staff.getByTestId('payment-state')).toHaveText('Held on the card, not charged');
    const charge = await answerNextPayment({ answer: 'charge', amount_minor: PRICE });
    await confirmed(staff, 'payment-capture');
    await reads(staff, 'payment-state', 'Charged');
    await expect(staff.locator('[data-action="payment-capture"]')).toHaveCount(0);
    await home.reload();
    await expect(title(home)).toHaveText('Your card was charged', SLOW);

    // the worker's jobs make the payout and check it; it waits for a person
    await answerNextPayment({
      answer: 'charge-record',
      amount_minor: PRICE,
      charge,
      card_fee_minor: CARD_FEE,
    });
    expect(await runPayoutJob('create-payouts')).toMatchObject({ created: 1 });
    await runPayoutJob('evaluate-payouts');
    await staff.reload();
    await staff.getByRole('link', { name: /^Open payout / }).click();
    await expect(staff.getByTestId('payout-state')).toHaveText(
      'Waiting for a staff member to send it',
    );
    await expect(staff.getByTestId('payout-amount')).toHaveText('$109.95');
    expect((await moneySent()).payouts).toEqual(before.payouts);

    // forced failure: the provider refuses the payout, and the payout check does not send it again
    const boss = await opened(newTab(browser, CONTRACTOR_ORIGIN, company.admin));
    const row = boss.getByTestId('payout-row');
    await answerNextPayment({ answer: 'payout-declined' });
    await confirmed(staff, 'payout-release');
    await reads(staff, 'payout-state', 'Failed');
    await runPayoutJob('evaluate-payouts');
    expect((await moneySent()).payouts).toEqual([...before.payouts, String(PAYOUT)]);
    await boss.goto(`${CONTRACTOR_ORIGIN}/payouts`);
    await expect(row.getByTestId('payout-words')).toHaveText(
      'The payout did not go through. Contact Fixora support',
    );

    // a person sends it again; sent is not paid, and only the provider's report makes it so
    const payout = await answerNextPayment({ answer: 'payout', amount_minor: PAYOUT });
    await confirmed(staff, 'payout-retry');
    await reads(staff, 'payout-state', 'Sent, not yet reported paid');
    await boss.reload();
    await expect(row.getByTestId('payout-words')).toHaveText('Sent to your company');
    await reportPayoutPaid(payout);
    await reads(staff, 'payout-state', 'Paid');
    await boss.reload();
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('payout-words')).toHaveText('Paid to your company');
    await expect(row.getByTestId('payout-amount')).toHaveText('$109.95');

    // the technician sees the same state and no amount
    await tech.goto(`${TECHNICIAN_WEB_ORIGIN}/earnings`);
    await expect(tech.getByTestId('payout-status')).toContainText('Paid to your company');
    await expect(tech.getByTestId('earnings-job')).not.toContainText('$');
    expect(await moneySent()).toEqual({
      charges: [...before.charges, String(PRICE)],
      refunds: before.refunds,
      payouts: [...before.payouts, String(PAYOUT), String(PAYOUT)],
    });
  });

  test('a charge whose answer is lost is found in the list, asked about and confirmed by staff without a second charge; the refund is then given in two parts, and the homeowner sees each', async ({
    browser,
  }) => {
    const before = await moneySent();
    const job = await pricedJob(company);
    const home = await opened(newTab(browser, WEB_ORIGIN, job.owner));
    const card = `pm_standin_${randomUUID()}`;
    await cardFields(home, card);
    const paymentId = await cardHeld(home, job, company.account, card);
    await opened(completedOnScreen(browser, job));

    // forced failure: the provider's answer to the charge never comes
    await staff.goto(`${OPERATIONS_ORIGIN}/ops/payments/${paymentId}`);
    await answerNextPayment({ answer: 'charge-unknown' });
    await confirmed(staff, 'payment-capture');
    await reads(staff, 'payment-state', 'Asked to charge, the outcome is not known yet');
    await home.reload();
    await expect(title(home)).toHaveText(
      /^(Fixora asked to charge your card|A person at Fixora is checking this payment)$/,
      SLOW,
    );
    await staff.goto(`${OPERATIONS_ORIGIN}/ops/payments`);
    await staff.locator(`a[href="/ops/payments/${paymentId}"]`).first().click();
    await expect(staff.getByTestId('payment-state')).toBeVisible();
    await expect(staff.locator('[data-item][data-status="OPEN"]')).toHaveCount(1);

    // staff ask what happened; the answer counts only once it is confirmed
    const request = staff.locator('[data-request]').last();
    const operation = (await request.getAttribute('data-request')) ?? '';
    const charge = await answerNextPayment({ answer: 'charge-record', amount_minor: PRICE });
    await confirmed(staff, `ask-${operation}`);
    await expect(async () => {
      await staff.reload();
      await expect(staff.locator(`[data-action="confirm-${operation}"]`)).toBeVisible({
        timeout: 3_000,
      });
    }).toPass(SLOW);
    await expect(staff.getByTestId('payment-state')).toHaveText(
      'Asked to charge, the outcome is not known yet',
    );
    await confirmed(staff, `confirm-${operation}`);
    await reads(staff, 'payment-state', 'Charged');
    await expect(staff.locator('[data-item][data-status="OPEN"]')).toHaveCount(0);
    expect((await moneySent()).charges).toEqual([...before.charges, String(PRICE)]);

    // the worker's job makes its payout, which stays with staff: a refund follows
    await answerNextPayment({
      answer: 'charge-record',
      amount_minor: PRICE,
      charge,
      card_fee_minor: CARD_FEE,
    });
    expect(await runPayoutJob('create-payouts')).toMatchObject({ created: 1 });
    // that changed the payment, so staff read it again before they act
    await staff.reload();
    await expect(staff.getByRole('link', { name: /^Open payout / })).toBeVisible();

    // the refund, in two parts
    const refund = async (typed: string, minor: number, state: string): Promise<void> => {
      await answerNextPayment({ answer: 'refund', amount_minor: minor });
      await confirmed(staff, 'payment-refund', () =>
        staff.getByLabel('Amount to refund (USD)').fill(typed),
      );
      await reads(staff, 'payment-state', state);
    };
    const refunds = home.getByTestId('payment-refund');
    await refund('20.00', 2_000, 'Charged, partly refunded');
    await home.reload();
    await expect(title(home)).toHaveText('Part of the charge was refunded', SLOW);
    await expect(refunds).toHaveText([/^\$20\.00 refunded/]);
    await refund('105.50', PRICE - 2_000, 'Refunded');
    await home.reload();
    await expect(title(home)).toHaveText('The charge was refunded', SLOW);
    await expect(refunds).toHaveCount(2);
    expect(await moneySent()).toEqual({
      charges: [...before.charges, String(PRICE)],
      refunds: [...before.refunds, '2000', String(PRICE - 2_000)],
      payouts: before.payouts,
    });
  });
});
