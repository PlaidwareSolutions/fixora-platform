import { randomUUID } from 'node:crypto';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { registerPaymentProviders } from '@fixora/platform-payments';
import { createStripePaymentProviders } from '@fixora/platform-payments-stripe';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { ageTestPaymentCall, lapseTestPaymentCall } from '@fixora/platform-payments/testing';
import { type OutageProxy, createOutageProxy } from '@fixora/test-utils/outage-proxy';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import {
  activatePolicyVersion,
  createPayoutOf,
  scopeSeenFor,
} from './test-support/commerce-payouts.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import {
  PROVIDER_FEE,
  type PaymentProviderServer,
  createPaymentProviderServer,
} from './test-support/payment-provider-server.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-PROD-004 Part 3: the payment provider outage drills, rehearsed. The real Stripe adapter sends real
 * HTTP to a server of the suite on `127.0.0.1` that is cut, stays silent, breaks the connection after it
 * took the request, or answers with an error page; Commerce, its two worker checks and the HTTP API are
 * the real ones on the suite's PostgreSQL. The server keeps a list of the money that moved, so a drill can
 * say that a card was charged once, and not only that Fixora thinks so. The runbook is
 * `docs/runbooks/payment-provider-outage.md`. A rehearsal, not the Staging drill: it publishes no time to
 * detect or recover (plan P-6). No real provider is called and no money moves.
 *
 * Different from a deployable: paying contractors is switched on in the adapter here (`PAYMENT_ENVIRONMENTS`
 * withholds it everywhere else), the policy versions are test values, and the worker's checks are called
 * at a chosen time instead of waiting for their schedule. Not covered: raising a hold, freeing one, and
 * late reports of the provider (`vs-007-payment-payout.integration.test.ts` has those with a scripted
 * provider). Needs `DATABASE_URL`; fails closed without it.
 */

const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const PRICE = 12_550;
const FEE = 1_255;
const REFUND = 2_000;
const MINUTE = 60_000;
const REASON = 'payment outage drill';

interface Job {
  readonly workOrderId: string;
  paymentId: string;
  payoutId: string;
}
interface Intent {
  readonly command: string;
  readonly operation_id: string;
  readonly resolution: string | null;
  readonly provider_read: { readonly id: string; readonly found: string } | null;
  readonly provider_answer: { readonly needs_confirmation: boolean } | null;
  readonly not_taken: {
    readonly read: { readonly id: string; readonly nothing_taken: boolean } | null;
  } | null;
}
interface PayoutView {
  readonly state: string;
  readonly version: number;
  readonly release_requests: readonly {
    readonly operation_id: string;
    readonly provider_read: { readonly id: string; readonly found: string } | null;
    readonly provider_answer: { readonly needs_confirmation: boolean } | null;
  }[];
}
interface PaymentView {
  readonly state: string;
  readonly version: number;
  readonly intents: readonly Intent[];
  readonly authorizations: readonly unknown[];
  readonly capture: unknown;
  readonly reconciliation_items: readonly { id: string; kind: string; status: string }[];
}

describe('FIX-PROD-004 Part 3: the payment provider fails', () => {
  let api: IdentityApi | undefined;
  let postgres: OutageProxy;
  let provider: PaymentProviderServer;
  let world: SupplyWorld;
  let company: Company;
  let staff: Person;
  let secondStaff: Person;
  let owner: Awaited<ReturnType<typeof homeowner>>;
  let technicianId = '';
  let propertyId = '';
  let day = 0;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const jobs = () => {
    const found = a().commerce?.application.jobs;
    if (found === undefined) throw new Error('no Commerce');
    return found;
  };
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);
  const ok = <T extends CallResult>(response: T, status?: number): T => {
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
    if (status !== undefined) expect(response.status).toBe(status);
    return response;
  };
  const post = (operationId: string, path: string, who: Principal, body: unknown = {}) =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      principal: who,
      key: randomUUID(),
      body,
    });
  const get = async <T>(operationId: string, path: string, who: Principal): Promise<T> =>
    ok(await a().call({ operationId, method: 'GET', path: `/api/v1${path}`, principal: who }))
      .data as T;

  beforeAll(async () => {
    postgres = await createOutageProxy(testDatabaseUrl());
    provider = await createPaymentProviderServer();
    api = await startIdentityApi({
      databaseUrl: postgres.url,
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: {
        providers: registerPaymentProviders(
          createStripePaymentProviders({
            secretKey: 'made-up-for-the-drill',
            fetch: provider.fetch,
            payeeOnboarding: null,
            payouts: 'enabled',
            holdRaises: 'withheld',
          }),
        ),
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    staff = world.reviewer;
    secondStaff = await world.staffUser();
    technicianId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, company.tech.userId],
    );
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    await sql(
      `INSERT INTO commerce.customer_payment_profile_references (payer_user_id, provider, payee_organization_id, provider_customer_reference)
       VALUES ($1, 'stripe', $2, 'acct_Drill/cus_Drill')`,
      [owner.userId, company.id],
    );
    await sql(
      `INSERT INTO commerce.payee_provider_references (payee_organization_id, provider, provider_payee_reference, recorded_at)
       VALUES ($1, 'stripe', 'acct_Drill', now())`,
      [company.id],
    );
    await activatePolicyVersion(a(), 'commerce.platform-fee', { feeRateBps: 1000 });
    await activatePolicyVersion(a(), 'commerce.refund', { staffRefundsAllowed: true });
    await activatePolicyVersion(a(), 'commerce.payout-release', {
      requireCustomerSignoff: false,
      reviewPeriodSeconds: 0,
    });
  }, 180_000);
  afterEach(async () => {
    expect(provider.mistakes).toEqual([]);
    provider.mode = 'answers';
    await provider.restore();
    await postgres.restore();
  });
  afterAll(async () => {
    await api?.close();
    await provider.close();
    await postgres.close();
  });

  async function pricedJob(): Promise<Job> {
    day += 1;
    const requestId = randomUUID();
    const candidateId = randomUUID();
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + make_interval(days => $5::int), now() + make_interval(days => $5::int, hours => 2), now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId, String(day)],
    );
    const made = ok(
      await post('createWorkOrder', '/manage/work-orders', staff.principal, {
        assignment_id: assignmentId,
      }),
    ).data as { work_order: { id: string; version: number } };
    const base = `/technician/work-orders/${made.work_order.id}`;
    const accepted = ok(
      await post('acceptWorkOrder', `${base}/accept`, company.tech.principal, {
        expected_version: made.work_order.version,
      }),
    ).data as { work_order: { version: number } };
    ok(
      await post('confirmScope', `${base}/scope/confirm`, company.tech.principal, {
        expected_version: accepted.work_order.version,
        work_description: 'Clear the line.',
        price: { total: usd(PRICE), lines: [{ kind: 'LABOR', amount: usd(PRICE) }] },
      }),
    );
    return { workOrderId: made.work_order.id, paymentId: '', payoutId: '' };
  }

  const view = (job: Job) =>
    get<PaymentView>('getPaymentAsStaff', `/manage/payments/${job.paymentId}`, staff.principal);
  const homeownerSees = async (job: Job) =>
    (await get<{ state: string }>('getPayment', `/payments/${job.paymentId}`, owner.principal))
      .state;
  const openItems = async (job: Job) =>
    (await view(job)).reconciliation_items
      .filter((one) => one.status === 'OPEN')
      .map((one) => one.kind);

  async function newPayment(job: Job): Promise<void> {
    const made = ok(
      await post('createPayment', `/work-orders/${job.workOrderId}/payments`, owner.principal),
    ).data as { payment: { id: string } };
    job.paymentId = made.payment.id;
  }
  const hold = async (job: Job) =>
    post('authorizePaymentV2', `/payments/${job.paymentId}/authorize/v2`, owner.principal, {
      expected_version: (await view(job)).version,
      scope_version_id: await scopeSeenFor(a(), job.paymentId),
      payment_method_reference: 'pm_Drill',
    });
  const byStaff = async (
    job: Job,
    operationId: string,
    path: string,
    body: Record<string, unknown> = {},
    who: Person = staff,
  ) =>
    post(operationId, `/manage/payments/${job.paymentId}${path}`, who.principal, {
      expected_version: (await view(job)).version,
      reason: REASON,
      ...body,
    });
  const cardForm = (job: Job) =>
    post('preparePaymentEntry', `/payments/${job.paymentId}/payment-entry`, owner.principal);
  const payoutView = (job: Job) =>
    get<PayoutView>('getPayoutAsStaff', `/manage/payouts/${job.payoutId}`, staff.principal);
  const onPayout = async (
    job: Job,
    operationId: string,
    path: string,
    body: Record<string, unknown> = {},
    who: Person = staff,
  ) =>
    post(operationId, `/manage/payouts/${job.payoutId}${path}`, who.principal, {
      expected_version: (await payoutView(job)).version,
      ...(operationId === 'evaluatePayoutEligibility' ? {} : { reason: REASON }),
      ...body,
    });
  const only = <T>(all: readonly T[]): T => {
    expect(all).toHaveLength(1);
    return all[0] as T;
  };
  const charge = (job: Job) => byStaff(job, 'capturePaymentV2', '/capture/v2');
  const inState = (job: Job, state: string) =>
    expect.poll(async () => (await view(job)).state, { timeout: 15_000 }).toBe(state);
  const waitsFor = (job: Job, items: readonly string[], timeout = 15_000) =>
    expect.poll(() => openItems(job), { timeout }).toEqual(items);
  /** What moved at the provider since `from`. */
  const movedSince = (from: number) =>
    provider.moved.slice(from).map(({ kind, amount }) => [kind, amount]);

  /** The request that has no result yet. */
  const waiting = async (job: Job) => {
    const open = (await view(job)).intents.filter((one) => one.resolution === null);
    return only(open);
  };
  const read = async (job: Job) =>
    byStaff(job, 'reconcilePayment', '/reconcile', {
      operation_id: (await waiting(job)).operation_id,
      action: 'READ',
    });
  /** A person orders that a request the provider did not take goes out again. */
  const sendAgain = async (job: Job) =>
    byStaff(job, 'reconcilePayment', '/reconcile', {
      operation_id: (await waiting(job)).operation_id,
      action: 'SEND_AGAIN',
    });
  /** A person asks the provider what happened, sees that it did, and only then confirms it. */
  async function readAndConfirm(job: Job, before: string, after: string): Promise<void> {
    ok(await read(job), 202);
    await expect.poll(async () => wasFound(await waiting(job)), { timeout: 15_000 }).toBe(true);
    expect((await view(job)).state).toBe(before);
    await confirm(job, after);
  }
  const wasFound = (one: Pick<Intent, 'provider_read' | 'provider_answer'>): boolean =>
    one.provider_read?.found === 'SUCCEEDED' || one.provider_answer?.needs_confirmation === true;
  async function confirm(job: Job, after: string): Promise<void> {
    const asked = await waiting(job);
    ok(
      await byStaff(job, 'reconcilePayment', '/reconcile', {
        operation_id: asked.operation_id,
        action: 'CONFIRM',
        ...(asked.provider_read === null ? {} : { provider_read_id: asked.provider_read.id }),
      }),
    );
    expect((await view(job)).state).toBe(after);
    expect(await openItems(job)).toEqual([]);
  }
  /** The worker's two payment checks, as its jobs run them, `minutes` from now. */
  const workerChecks = async (minutes: number) => {
    const now = new Date(Date.now() + minutes * MINUTE);
    await jobs().reconcilePayments({ now });
    return jobs().reconcileProviderFacts({ now });
  };

  test('12. the provider cannot be reached: no card form, no hold and no charge, and nobody is told otherwise; afterwards each is done once', async () => {
    const moves = provider.moved.length;
    const asks = provider.asked.length;
    const job = await pricedJob();
    await newPayment(job);
    // G-COM-002-7: nobody knows yet whether the company can be paid, so nothing begins and a person is told
    await provider.cut();
    for (const refused of [await cardForm(job), await hold(job)]) {
      expect([refused.status, refused.code]).toEqual([409, 'COMMERCE_PAYEE_NOT_READY']);
    }
    expect((await view(job)).state).toBe('CREATED');
    expect(
      await sql(
        `SELECT i.kind, i.status FROM commerce.payee_status_items s
           JOIN commerce.reconciliation_items i ON i.id = s.reconciliation_item_id
          WHERE s.payee_organization_id = $1`,
        [company.id],
      ),
    ).toEqual([{ kind: 'PAYEE_NOT_READY', status: 'OPEN' }]);

    // a recent answer that the company can be paid bridges a short outage
    await provider.restore();
    ok(await cardForm(job), 201);
    await provider.cut();
    const form = await cardForm(job);
    expect([form.status, form.code]).toEqual([503, 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE']);
    ok(await hold(job), 202);
    await inState(job, 'AUTH_FAILED');
    expect(await homeownerSees(job)).toBe('AUTH_FAILED');
    expect(await openItems(job)).toEqual(['PROVIDER_NOT_APPLIED']);

    await provider.restore();
    await newPayment(job);
    ok(await cardForm(job), 201);
    ok(await hold(job), 202);
    await inState(job, 'AUTHORIZED');

    await provider.cut();
    ok(await charge(job), 202);
    await waitsFor(job, ['PROVIDER_NOT_APPLIED']);
    expect(await homeownerSees(job)).toBe('CAPTURE_PENDING');
    expect((await view(job)).capture).toBeNull();
    // a second charge is refused, and the worker's checks send nothing
    expect((await charge(job)).status).toBe(409);
    await workerChecks(11);
    await provider.restore();
    await workerChecks(80);
    expect((await view(job)).state).toBe('CAPTURE_PENDING');
    expect(movedSince(moves)).toEqual([['HOLD', PRICE]]);

    const { operation_id: number } = await waiting(job);
    ok(await sendAgain(job), 202);
    await inState(job, 'CAPTURED');
    expect(await openItems(job)).toEqual([]);
    expect(movedSince(moves)).toEqual([
      ['HOLD', PRICE],
      ['CHARGE', PRICE],
    ]);
    // the same request under the same number
    expect(provider.asked.slice(asks).at(-1)).toContain(`.capture.${number}`);
  }, 120_000);

  test('13. the provider takes a hold, a charge and a refund, and every answer is lost: nothing is shown as done, nothing is sent twice, and a person confirms each from the provider', async () => {
    const moves = provider.moved.length;
    const asks = provider.asked.length;
    const job = await pricedJob();
    await newPayment(job);
    // the server takes the request and stays silent: the adapter's own limit ends it
    provider.mode = 'silent-after-taking';
    ok(await hold(job), 202);
    await waitsFor(job, ['PROVIDER_OUTCOME_UNKNOWN'], 45_000);
    expect(await homeownerSees(job)).toBe('AUTHORIZATION_PENDING');
    expect((await view(job)).authorizations).toEqual([]);
    expect((await hold(job)).status).toBe(409);
    // the worker asks during the outage and learns nothing; an hour later it does, and moves nothing
    expect((await workerChecks(11)).outcomes).toEqual({ read_read_failed: 1 });
    provider.mode = 'answers';
    expect((await workerChecks(80)).outcomes).toEqual({ read_resolved: 1 });
    expect((await view(job)).state).toBe('AUTHORIZATION_PENDING');
    expect(wasFound(await waiting(job))).toBe(true);
    await confirm(job, 'AUTHORIZED');

    provider.mode = 'cuts-after-taking';
    ok(await charge(job), 202);
    await waitsFor(job, ['PROVIDER_OUTCOME_UNKNOWN']);
    expect(await homeownerSees(job)).toBe('CAPTURE_PENDING');
    expect((await charge(job)).status).toBe(409);
    provider.mode = 'answers';
    await readAndConfirm(job, 'CAPTURE_PENDING', 'CAPTURED');

    provider.mode = 'cuts-after-taking';
    const refund = () => byStaff(job, 'refundPayment', '/refunds', { amount: usd(REFUND) });
    ok(await refund(), 202);
    await waitsFor(job, ['PROVIDER_OUTCOME_UNKNOWN']);
    expect(await homeownerSees(job)).toBe('CAPTURED');
    expect((await refund()).status).toBe(409);
    provider.mode = 'answers';
    await readAndConfirm(job, 'CAPTURED', 'PARTIALLY_REFUNDED');

    expect(movedSince(moves)).toEqual([
      ['HOLD', PRICE],
      ['CHARGE', PRICE],
      ['REFUND', REFUND],
    ]);
    expect(provider.asked.length - asks).toBe(3);
  }, 180_000);

  test('14. an error page in front of the provider: nobody knows, the provider has nothing, and "not found" is never taken for "nothing happened"; a day later two people end it, and the homeowner enters a card again', async () => {
    const moves = provider.moved.length;
    const asks = provider.asked.length;
    const job = await pricedJob();
    await newPayment(job);
    provider.mode = 'gateway-error';
    ok(await hold(job), 202);
    await waitsFor(job, ['PROVIDER_OUTCOME_UNKNOWN']);
    provider.mode = 'answers';
    const readsBefore = provider.reads();
    const readsDone = () => provider.reads() - readsBefore;
    ok(await read(job), 202);
    await expect.poll(readsDone, { timeout: 15_000 }).toBe(1);
    expect((await workerChecks(11)).outcomes).toEqual({ read_unresolved: 1 });
    expect(await homeownerSees(job)).toBe('AUTHORIZATION_PENDING');
    expect(await openItems(job)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
    expect((await hold(job)).status).toBe(409);
    // section 5: nobody can close the item, and the homeowner cannot enter another card for the job
    const item = only((await view(job)).reconciliation_items);
    const close = await byStaff(
      job,
      'resolveReconciliationItem',
      `/reconciliation-items/${item.id}/resolve`,
    );
    expect([close.status, close.body]).toMatchObject([
      409,
      { error: { details: { reason: 'INTENT_OPEN' } } },
    ]);
    const another = await post(
      'createPayment',
      `/work-orders/${job.workOrderId}/payments`,
      owner.principal,
    );
    expect(another.status).toBe(409);
    expect(await openItems(job)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
    expect(movedSince(moves)).toEqual([]);
    expect(provider.asked.length - asks).toBe(1);

    // section 5, step 6: a day later one person asks, and another one ends it
    const number = (await waiting(job)).operation_id;
    await a().database.transaction((tx) => ageTestPaymentCall(tx, number, 24 * 3_600));
    ok(await read(job), 202);
    const shown = async () => (await waiting(job)).not_taken?.read ?? null;
    await expect.poll(shown, { timeout: 15_000 }).toMatchObject({ nothing_taken: true });
    const end = async (who: Person) =>
      byStaff(
        job,
        'reconcilePayment',
        '/reconcile',
        {
          operation_id: number,
          action: 'CONFIRM_NOT_TAKEN',
          provider_read_id: (await shown())?.id,
        },
        who,
      );
    const alone = await end(staff);
    expect([alone.status, alone.body]).toMatchObject([
      409,
      { error: { details: { reason: 'SECOND_PERSON_NEEDED' } } },
    ]);
    ok(await end(secondStaff));
    // G-COM-005-10: the refused try of the same person left one row, and nothing else of that request
    const tries = async (who: Person) =>
      (await readAuditEvents(a().database, { actorId: who.userId })).filter(
        (row) => row.action.endsWith('second-person.refused') && row.resource_id === job.paymentId,
      );
    expect(await tries(secondStaff)).toEqual([]);
    expect(await tries(staff)).toMatchObject([
      {
        action: 'payment.second-person.refused',
        reason: null,
        after_summary: { request: 'reconcilePayment', rule: 'SECOND_PERSON_NEEDED' },
      },
    ]);
    expect(await homeownerSees(job)).toBe('AUTH_FAILED');
    expect(await openItems(job)).toEqual([]);
    await newPayment(job);
    ok(await hold(job), 202);
    await inState(job, 'AUTHORIZED');
    expect(movedSince(moves)).toEqual([['HOLD', PRICE]]);
  }, 120_000);

  test('15. Fixora loses its database while the provider charges the card: the charge is not lost and not made again', async () => {
    const moves = provider.moved.length;
    const asks = provider.asked.length;
    const job = await pricedJob();
    await newPayment(job);
    ok(await hold(job), 202);
    await inState(job, 'AUTHORIZED');
    const cut = new Promise<void>((resolve) => {
      provider.onNextTaken(async () => {
        await postgres.cut();
        resolve();
      });
    });
    ok(await charge(job), 202);
    await cut;
    // the provider's answer arrives while there is no database to write it to
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await postgres.restore();
    expect(await homeownerSees(job)).toBe('CAPTURE_PENDING');
    expect((await charge(job)).status).toBe(409);
    // a call without an answer counts as unclear once its two minutes are over
    await a().database.transaction(async (tx) =>
      lapseTestPaymentCall(tx, (await waiting(job)).operation_id),
    );
    await workerChecks(11);
    await waitsFor(job, ['PROVIDER_OUTCOME_UNKNOWN']);
    await readAndConfirm(job, 'CAPTURE_PENDING', 'CAPTURED');
    expect(movedSince(moves)).toEqual([
      ['HOLD', PRICE],
      ['CHARGE', PRICE],
    ]);
    expect(provider.asked.length - asks).toBe(2);
  }, 120_000);

  test('16. a payout during the outage: first nothing is sent, started again the provider is too busy, then it is taken without an answer; a second person repeats it under the same number, and the company is paid once', async () => {
    const moves = provider.moved.length;
    const job = await pricedJob();
    await newPayment(job);
    ok(await hold(job), 202);
    await inState(job, 'AUTHORIZED');
    ok(await charge(job), 202);
    await inState(job, 'CAPTURED');
    job.payoutId = await createPayoutOf(a(), job);
    ok(await onPayout(job, 'evaluatePayoutEligibility', '/evaluate'), 200);
    expect((await payoutView(job)).state).toBe('HOLD');

    await provider.cut();
    ok(await onPayout(job, 'releasePayout', '/release'), 202);
    // the company's account could not be asked about just before (G-COM-002-7), so nothing was sent
    await waitsFor(job, ['PROVIDER_CALL_NOT_SENT']);
    expect((await payoutView(job)).state).toBe('RELEASE_PENDING');
    await provider.restore();
    // staff start it again; the provider answers about the company and is too busy for the payout
    provider.mode = 'busy';
    ok(await onPayout(job, 'startPayoutAgain', '/start-again'), 202);
    await waitsFor(job, ['PROVIDER_NOT_APPLIED']);
    provider.mode = 'answers';
    await workerChecks(11);
    expect(movedSince(moves).filter(([kind]) => kind === 'PAYOUT')).toEqual([]);
    // the person who released it cannot repeat it
    expect((await onPayout(job, 'repeatPayoutRelease', '/repeat')).status).toBe(409);
    provider.mode = 'cuts-after-taking';
    ok(await onPayout(job, 'repeatPayoutRelease', '/repeat', {}, secondStaff), 202);
    await waitsFor(job, ['PROVIDER_OUTCOME_UNKNOWN']);
    expect((await payoutView(job)).state).toBe('RELEASE_PENDING');
    expect((await onPayout(job, 'repeatPayoutRelease', '/repeat', {}, secondStaff)).status).toBe(
      409,
    );
    provider.mode = 'answers';
    const operationId = (await payoutView(job)).release_requests.at(-1)?.operation_id ?? '';
    const reconcile = (action: 'READ' | 'CONFIRM', readId?: string) =>
      onPayout(job, 'reconcilePayout', '/reconcile', {
        operation_id: operationId,
        action,
        ...(readId === undefined ? {} : { provider_read_id: readId }),
      });
    // sent, but not arrived yet: there is nothing to confirm
    const reads = provider.reads();
    ok(await reconcile('READ'), 202);
    await expect.poll(() => provider.reads(), { timeout: 15_000 }).toBeGreaterThan(reads);
    expect((await reconcile('CONFIRM')).status).toBe(409);
    provider.payoutsArrive();
    ok(await reconcile('READ'), 202);
    const release = async () => {
      const last = (await payoutView(job)).release_requests.at(-1);
      if (last === undefined) throw new Error('no release request');
      return last;
    };
    await expect
      .poll(async () => wasFound(await release()), {
        timeout: 15_000,
      })
      .toBe(true);
    expect((await payoutView(job)).state).toBe('RELEASE_PENDING');
    ok(await reconcile('CONFIRM', (await release()).provider_read?.id));
    expect((await payoutView(job)).state).toBe('RELEASED');
    expect(await openItems(job)).toEqual([]);
    expect(movedSince(moves).filter(([kind]) => kind === 'PAYOUT')).toEqual([
      ['PAYOUT', PRICE - FEE - PROVIDER_FEE],
    ]);
    // the try that met a busy provider and its repeat carried one number; the first request never went out
    expect(provider.asked.filter((key) => key.includes('.createPayout.'))).toEqual([
      expect.stringContaining(operationId),
      expect.stringContaining(operationId),
    ]);
  }, 120_000);

  async function chargedJob(): Promise<Job> {
    const job = await pricedJob();
    await newPayment(job);
    ok(await hold(job), 202);
    await inState(job, 'AUTHORIZED');
    ok(await charge(job), 202);
    await inState(job, 'CAPTURED');
    return job;
  }
  const refundTo = (job: Job, who: Person) =>
    byStaff(job, 'refundPayment', '/refunds', { amount: usd(REFUND) }, who);

  const refusedFor = (response: CallResult) => {
    expect(response.status).toBe(409);
    const { error } = response.body as { error: { details: { precondition?: string } } };
    return error.details.precondition;
  };
  const lastIntent = async (job: Job): Promise<Intent> => {
    const refunds = (await view(job)).intents.filter((one) => one.command === 'RefundPayment');
    return only(refunds);
  };
  /** A person asks the provider about the one refund, and Fixora keeps what the list of refunds showed. */
  async function checkRefund(job: Job, who: Person): Promise<boolean> {
    const { operation_id: operationId } = await lastIntent(job);
    const checks = () =>
      sql<{ clear: boolean }>(
        'SELECT clear FROM commerce.refund_checks WHERE operation_id = $1 ORDER BY created_at DESC',
        [operationId],
      );
    const before = (await checks()).length;
    ok(
      await byStaff(
        job,
        'reconcilePayment',
        '/reconcile',
        { operation_id: operationId, action: 'READ' },
        who,
      ),
      202,
    );
    await expect
      .poll(async () => (await checks()).length, { timeout: 15_000 })
      .toBeGreaterThan(before);
    return (await checks())[0]?.clear === true;
  }
  const retryRefund = async (job: Job, who: Person) => {
    const { refunds } = (await view(job)) as unknown as { refunds: { id: string }[] };
    const path = `/refunds/${only(refunds).id}/retry`;
    return byStaff(job, 'retryDeclinedRefund', path, {}, who);
  };
  /** Long enough for a request that should not go out to go out. */
  const nothingMore = () => new Promise((resolve) => setTimeout(resolve, 2_000));

  test('17. G-COM-005-13, first order: the homeowner gets the money once', async () => {
    const job = await chargedJob();
    const moves = provider.moved.length;
    provider.nextRefund = 'refused-but-paid';
    ok(await refundTo(job, staff), 202);
    await waitsFor(job, ['PROVIDER_NOT_APPLIED']);
    expect((await refundTo(job, secondStaff)).status).toBe(409);
    // the provider's list does not agree: no staff member can press that away
    expect(await checkRefund(job, secondStaff)).toBe(false);
    expect(await openItems(job)).toContain('PROVIDER_ANSWER_CONFLICT');
    for (const who of [staff, secondStaff]) {
      expect((await refundTo(job, who)).status).toBe(409);
    }
    await nothingMore();
    expect(movedSince(moves)).toEqual([['REFUND', REFUND]]);
  }, 120_000);

  test('18. G-COM-005-13, second order: the homeowner gets the money once', async () => {
    const job = await chargedJob();
    const moves = provider.moved.length;
    provider.nextRefund = 'declined';
    ok(await refundTo(job, staff), 202);
    await waitsFor(job, ['PROVIDER_DECLINED']);
    provider.payDeclinedRefunds();
    expect(refusedFor(await retryRefund(job, secondStaff))).toBe('EARLIER_REFUND_NOT_CHECKED');
    expect(await checkRefund(job, secondStaff)).toBe(false);
    for (const who of [staff, secondStaff]) {
      expect((await retryRefund(job, who)).status).toBe(409);
    }
    await nothingMore();
    expect(movedSince(moves)).toEqual([['REFUND', REFUND]]);
  }, 120_000);

  test('19. the provider declines a refund for good: a new one goes out once, and only after the first was checked', async () => {
    const job = await chargedJob();
    const moves = provider.moved.length;
    provider.nextRefund = 'declined';
    ok(await refundTo(job, staff), 202);
    await waitsFor(job, ['PROVIDER_DECLINED']);
    expect(refusedFor(await retryRefund(job, staff))).toBe('EARLIER_REFUND_NOT_CHECKED');
    await nothingMore();
    expect(movedSince(moves)).toEqual([]);
    expect(await checkRefund(job, staff)).toBe(true);
    ok(await retryRefund(job, staff), 202);
    await inState(job, 'PARTIALLY_REFUNDED');
    await nothingMore();
    expect(movedSince(moves)).toEqual([['REFUND', REFUND]]);
  }, 120_000);

  test('20. the provider says it is too busy but charged the card: sending the charge again carries the same number, and the card is charged once', async () => {
    const moves = provider.moved.length;
    const asks = provider.asked.length;
    const job = await pricedJob();
    await newPayment(job);
    ok(await hold(job), 202);
    await inState(job, 'AUTHORIZED');
    provider.mode = 'busy-after-taking';
    ok(await charge(job), 202);
    await waitsFor(job, ['PROVIDER_NOT_APPLIED']);
    provider.mode = 'answers';
    ok(await sendAgain(job), 202);
    await inState(job, 'CAPTURED');
    const [, first, second] = provider.asked.slice(asks);
    expect(second).toBe(first);
    expect(movedSince(moves)).toEqual([
      ['HOLD', PRICE],
      ['CHARGE', PRICE],
    ]);
  }, 120_000);
});
