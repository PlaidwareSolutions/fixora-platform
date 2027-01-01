import { randomUUID } from 'node:crypto';

import {
  composeCommerceApplication,
  payoutReleasePolicy,
  platformFeePolicy,
} from '@fixora/domain-commerce/application';
import { createServiceExecutionFacade } from '@fixora/domain-service-execution';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS, createApprovedScopeAdapter } from './composition/commerce.js';
import { scopeSeenFor } from './test-support/commerce-payouts.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-TECH-013 and FIX-CON-010 on a payout the SYSTEM created (their plans, section 0). The
 * homeowner creates and authorizes the payment over HTTP; Commerce's own commands, job and webhook
 * recorder capture it, create the payout and move it to `PAID`. After every move both reads are
 * asked over HTTP. No payout row is written by the test. A second payout is disputed, won, held for a
 * second person, fails and is sent again.
 *
 * This suite activates no fee or release version in Trust & Risk, so the capture, the jobs and the
 * release run on a second Commerce composition over the same database, with the scripted provider
 * and test values for the policies. The fee rate, the release
 * rule and every amount are test values.
 */
const AT = new Date();
const PRICE = money(12_550n, 'USD');
const CARD_FEE = money(300n, 'USD');
/** 12,550 less the test platform fee (10%, 1,255) is the share, 11,295; less the card fee. */
const PAID_OUT = { amount_minor: 10_995, currency: 'USD' };
const POLICIES = {
  [platformFeePolicy.name]: { definition: platformFeePolicy, values: { feeRateBps: 1_000 } },
  [payoutReleasePolicy.name]: {
    definition: payoutReleasePolicy,
    values: { requireCustomerSignoff: false, reviewPeriodSeconds: 0 },
  },
} as const;

describe('FIX-TECH-013, FIX-CON-010: the payout reads on a payout the system created', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const fake: ScriptedPaymentProvider = createScriptedPaymentProvider();
  const provider = fake.providers.provider;
  let world: SupplyWorld;
  let company: Company;
  let other: Company;
  let colleague: Person;
  let owner: { principal: Principal; userId: string; householdId: string };
  let technicianId = '';
  let workOrderId = '';
  /** A second completed job of the same technician, never paid: its payouts stay empty. */
  let unpaidWorkOrderId = '';
  /** A third one, completed and paid only in the second test, whose payment is disputed. */
  let disputedWorkOrderId = '';
  /** A fourth one, paid in the third test, whose payout waits because of a dispute of another payment. */
  let waitingWorkOrderId = '';
  let commerce: ReturnType<typeof composeCommerceApplication>;

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      principal,
      ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
    });

  /** A work order of the owner's request, its scope confirmed at `PRICE` by the technician. */
  async function pricedWorkOrder(propertyId: string, startsInHours = 0): Promise<string> {
    const [requestId, candidateId, assignmentId] = [randomUUID(), randomUUID(), randomUUID()];
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    await world.sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    await world.sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await world.sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + make_interval(hours => $5::int), now() + make_interval(hours => $5::int + 2), now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId, String(startsInHours)],
    );
    const made = await call(
      'createWorkOrder',
      'POST',
      '/manage/work-orders',
      world.reviewer.principal,
      { assignment_id: assignmentId },
    );
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const order = made.data.work_order as { id: string; version: number };
    const base = `/technician/work-orders/${order.id}`;
    const accepted = await call(
      'acceptWorkOrder',
      'POST',
      `${base}/accept`,
      company.tech.principal,
      {
        expected_version: order.version,
      },
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const total = { amount_minor: Number(PRICE.amountMinor), currency: 'USD' };
    const confirmed = await call(
      'confirmScope',
      'POST',
      `${base}/scope/confirm`,
      company.tech.principal,
      {
        expected_version: (accepted.data.work_order as { version: number }).version,
        work_description: 'Clear the line.',
        price: { total, lines: [{ kind: 'LABOR', amount: total }] },
      },
    );
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBeLessThan(300);
    return order.id;
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: { providers: fake.providers },
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    other = await world.company();
    colleague = await world.member(company.id, 'technician');
    technicianId = randomUUID();
    for (const [id, contractorId, userId] of [
      [technicianId, company.id, company.tech.userId],
      [randomUUID(), company.id, colleague.userId],
      [randomUUID(), other.id, other.tech.userId],
    ] as const) {
      await world.sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, contractorId, userId],
      );
    }
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    const propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    workOrderId = await pricedWorkOrder(propertyId);
    // a technician's visits may not overlap
    unpaidWorkOrderId = await pricedWorkOrder(propertyId, 3);
    disputedWorkOrderId = await pricedWorkOrder(propertyId, 6);
    waitingWorkOrderId = await pricedWorkOrder(propertyId, 9);
    await world.sql(
      `INSERT INTO commerce.payee_provider_references (payee_organization_id, provider, provider_payee_reference, recorded_at)
       VALUES ($1, $2, 'acct_fixture', now())`,
      [company.id, provider],
    );
    await world.sql(
      `INSERT INTO commerce.customer_payment_profile_references (payer_user_id, provider, payee_organization_id, provider_customer_reference)
       VALUES ($1, $2, $3, 'acct_fixture/cus_fixture')`,
      [owner.userId, provider, company.id],
    );
    commerce = composeCommerceApplication({
      database: a().database,
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
      }),
      providers: fake.providers,
      approvedScope: createApprovedScopeAdapter(
        createServiceExecutionFacade({ database: a().database }),
      ),
      parties: {
        partiesOfRequest: (serviceRequestId) =>
          Promise.resolve({
            serviceRequestId,
            payerUserId: owner.userId,
            payeeOrganizationId: company.id,
            assignmentStanding: 'LIVE',
            assignmentEndedAt: null,
          }),
      },
      memberships: { organizationsOf: () => Promise.resolve([]) },
      riskHolds: { payeeBlockState: () => Promise.resolve('CLEAR') },
      workOrderClaims: { openClaimState: () => Promise.resolve('NONE') },
      policy: {
        evaluate: (request) => {
          const active = POLICIES[request.policyName];
          if (active === undefined) return Promise.reject(new Error('no active version'));
          const { outcome, reasons } = active.definition.evaluate(
            request.context as never,
            active.values as never,
          );
          return Promise.resolve({
            decisionId: randomUUID(),
            policyName: request.policyName,
            policyVersion: 'v1',
            outcome,
            reasonCodes: reasons,
          });
        },
        valuesOf: (decision) =>
          Promise.resolve({ ...POLICIES[decision.policyName]?.values } as Record<string, never>),
      },
    });
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const earnings = (who: Person, contractorId: string) =>
    call('getMyEarnings', 'GET', `/technician/contractors/${contractorId}/earnings`, who.principal);
  const report = (who: Person, contractorId: string) =>
    call(
      'listContractorPayoutsV2',
      'GET',
      `/contractors/${contractorId}/payouts/v2`,
      who.principal,
    );

  /** The technician's completion row, which the read lists; answers its id. */
  async function completed(id: string): Promise<string> {
    const completionId = randomUUID();
    await world.sql(
      `INSERT INTO service.technician_completions (id, work_order_id, completed_by_technician_id, completed_at)
       VALUES ($1, $2, $3, $4)`,
      [completionId, id, technicianId, AT.toISOString()],
    );
    return completionId;
  }
  /** What each read must answer now: every completed job with its payouts, and the whole report. */
  const jobs = new Map<string, readonly unknown[]>();
  let rows: readonly Readonly<Record<string, unknown>>[] = [];
  async function bothAnswer(): Promise<void> {
    const mine = await earnings(company.tech, company.id);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const listed = mine.data.jobs as readonly { work_order_id: string; payouts: unknown }[];
    expect(listed).toHaveLength(jobs.size);
    expect(new Map(listed.map((job) => [job.work_order_id, job.payouts]))).toEqual(jobs);
    // a random id can hold the same digits by chance, so ids are taken out first
    expect(
      JSON.stringify(mine.data).replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        '<id>',
      ),
    ).not.toMatch(/amount|currency|10995|po_fixture|disput/i);
    const all = await report(company.admin, company.id);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.data.payouts).toEqual(rows);
    expect(JSON.stringify(all.data)).not.toMatch(/po_fixture|pi_fixture|disput/i);
  }

  let lastChange = 0;
  /**
   * Both reads show the payout of `job` in `state`, with the time Commerce recorded for that change,
   * later than the change before it; everything else they answer is as it was.
   */
  async function bothRead(job: string, payoutId: string, state: string): Promise<void> {
    const [row] = await world.sql<{ state_changed_at: Date; created_at: Date }>(
      'SELECT state_changed_at, created_at FROM commerce.payouts WHERE id = $1',
      [payoutId],
    );
    if (row === undefined) throw new Error('no payout');
    const changedAt = row.state_changed_at.toISOString();
    expect(row.state_changed_at.getTime()).toBeGreaterThan(lastChange);
    lastChange = row.state_changed_at.getTime();
    jobs.set(job, [{ status: state, status_changed_at: changedAt }]);
    // newest first
    rows = [
      {
        payout_id: payoutId,
        work_order_id: job,
        status: state,
        amount: PAID_OUT,
        recorded_at: row.created_at.toISOString(),
        status_changed_at: changedAt,
      },
      ...rows.filter((other) => other.payout_id !== payoutId),
    ];
    await bothAnswer();
  }

  const staff = () => ({ type: 'user', userId: world.reviewer.userId }) as const;

  /** The homeowner pays for the job over HTTP and staff capture it; the provider names it `charge`. */
  async function captured(job: string, charge: string): Promise<string> {
    const answer = () =>
      succeed({ status: 'SUCCEEDED', providerReference: charge, amount: PRICE, occurredAt: AT });
    const created = await call(
      'createPayment',
      'POST',
      `/work-orders/${job}/payments`,
      owner.principal,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id: paymentId, version } = created.data.payment as { id: string; version: number };
    fake.scripts.authorize.script(answer());
    const asked = await call(
      'authorizePaymentV2',
      'POST',
      `/payments/${paymentId}/authorize/v2`,
      owner.principal,
      {
        expected_version: version,
        scope_version_id: await scopeSeenFor(a(), paymentId),
        payment_method_reference: 'pm_fixture',
      },
    );
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const staffView = () => commerce.queries.getPaymentAsStaff(paymentId);
    await expect.poll(async () => (await staffView()).state).toBe('AUTHORIZED');
    const authorizedVersion = (await staffView()).version;
    const capture = await inTx((tx) =>
      commerce.commands.capturePayment(tx, {
        actor: staff(),
        paymentId,
        expectedVersion: authorizedVersion,
        reason: 'the work is done',
      }),
    );
    if (capture.followUp === undefined) throw new Error('no follow-up');
    fake.scripts.capture.script(answer());
    expect(await commerce.providerCalls.advance(capture.followUp)).toMatchObject({
      kind: 'APPLIED',
    });
    return paymentId;
  }

  /** The technician completed the job: the row the read lists, and the event Commerce consumes. */
  async function workCompleted(job: string): Promise<void> {
    const completionId = await completed(job);
    const consumer = commerce.consumers.find((c) => c.name === 'commerce.work-completed');
    if (consumer === undefined) throw new Error('no consumer');
    await inTx((tx) =>
      consumer.handle(tx, {
        event_id: randomUUID(),
        event_type: consumer.eventType,
        event_version: 1,
        payload: {
          technician_completion_id: completionId,
          work_order_id: job,
          completed_at: AT.toISOString(),
        },
      } as never),
    );
  }

  /** The jobs create the payout, the share less the card fee the provider shows, and hold it. */
  async function heldPayout(job: string, paymentId: string, charge: string): Promise<string> {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: charge,
        amount: PRICE,
        occurredAt: AT,
        processingFee: CARD_FEE,
      }),
    );
    expect(
      await commerce.jobs.createCapturePayouts({ now: new Date(Date.now() + 3_600_000) }),
    ).toMatchObject({ outcomes: { created: 1 } });
    const [payout] = await world.sql<{ id: string }>(
      'SELECT id FROM commerce.payouts WHERE payment_id = $1',
      [paymentId],
    );
    const payoutId = payout?.id ?? '';
    await bothRead(job, payoutId, 'NOT_ELIGIBLE');
    expect(await commerce.jobs.evaluatePayouts()).toMatchObject({
      outcomes: { evaluation_held: 1 },
    });
    await bothRead(job, payoutId, 'HOLD');
    return payoutId;
  }

  const ask = async (
    command: 'releasePayout' | 'retryFailedPayout',
    payoutId: string,
    userId: string,
  ) => {
    const { version } = await commerce.queries.getPayoutAsStaff(payoutId);
    return inTx((tx) =>
      commerce.commands[command](tx, {
        actor: { type: 'user', userId },
        payoutId,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
  };
  /** A person sends the payout (or sends it again) and the provider takes it; its operation id. */
  async function sent(
    command: 'releasePayout' | 'retryFailedPayout',
    payoutId: string,
    userId: string,
    reference: string,
  ): Promise<string> {
    const { followUp } = await ask(command, payoutId, userId);
    if (followUp === undefined) throw new Error('no follow-up');
    fake.scripts.createPayout.script(
      succeed({ status: 'PENDING', providerReference: reference, amount: null, occurredAt: AT }),
    );
    expect(await commerce.payoutCalls.advance(followUp)).toMatchObject({ kind: 'WAITING' });
    return followUp.operationId;
  }

  /** A report the provider sends by itself. */
  async function reported(data: Parameters<typeof paymentWebhookData>[0]) {
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(eventId, paymentWebhookData(data));
    return inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, provider, eventId);
      return commerce.providerWebhooks.record(tx, await readPaymentWebhook(tx, verified, provider));
    });
  }
  const payoutReport = (
    subject: 'PAYOUT_RELEASE' | 'PAYOUT_PAID',
    reference: string,
    operationId: string | null = null,
  ) =>
    reported({
      subject,
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount: money(BigInt(PAID_OUT.amount_minor), 'USD'),
      operationId,
      occurredAt: AT,
    });

  test('from the homeowner’s payment to PAID: each move shows in both reads, to the right people only', async () => {
    const paymentId = await captured(workOrderId, 'pi_fixture');
    await workCompleted(workOrderId);
    await completed(unpaidWorkOrderId);

    // before the payout exists: two jobs without one, and an empty report
    jobs.set(workOrderId, []).set(unpaidWorkOrderId, []);
    await bothAnswer();

    // the jobs create and hold it; a person releases it; the provider reports twice
    const payoutId = await heldPayout(workOrderId, paymentId, 'pi_fixture');
    const operationId = await sent('releasePayout', payoutId, staff().userId, 'po_fixture');
    await bothRead(workOrderId, payoutId, 'RELEASE_PENDING');
    expect(await payoutReport('PAYOUT_RELEASE', 'po_fixture', operationId)).toMatchObject({
      disposition: 'APPLIED',
    });
    await bothRead(workOrderId, payoutId, 'RELEASED');
    expect(await payoutReport('PAYOUT_PAID', 'po_fixture')).toMatchObject({
      disposition: 'APPLIED',
    });
    await bothRead(workOrderId, payoutId, 'PAID');

    // nobody else reaches it: a colleague and another company see none of it, the rest are refused
    expect((await earnings(colleague, company.id)).data.jobs).toEqual([]);
    expect((await earnings(other.tech, other.id)).data.jobs).toEqual([]);
    expect((await report(other.admin, other.id)).data.payouts).toEqual([]);
    for (const refused of [
      await earnings(other.tech, company.id),
      await report(company.tech, company.id),
      await report(other.admin, company.id),
      await report(world.reviewer, company.id),
    ]) {
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
  }, 120_000);

  test('a disputed payout: held through the dispute, the win and the second person; then FAILED, sent again and PAID', async () => {
    const paymentId = await captured(disputedWorkOrderId, 'pi_fixture_2');
    await workCompleted(disputedWorkOrderId);
    jobs.set(disputedWorkOrderId, []);
    await bothAnswer();
    const payoutId = await heldPayout(disputedWorkOrderId, paymentId, 'pi_fixture_2');

    const disputeReport = (stage: 'OPENED' | 'CLOSED_WON', minutesBefore: number) =>
      reported({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: 'dp_fixture',
        amount: PRICE,
        occurredAt: new Date(AT.getTime() - minutesBefore * 60_000),
        dispute: { stage, disputedReference: 'pi_fixture_2' },
      });
    const refusedFor = (asked: Promise<unknown>) =>
      asked.then(
        () => 'accepted',
        (error: unknown) => (error as { details?: unknown }).details,
      );

    // disputed, then won: nobody may send it yet, and both reads answer exactly what they did
    const closer = staff().userId;
    const second = randomUUID();
    for (const [stage, minutesBefore] of [
      ['OPENED', 60],
      ['CLOSED_WON', 30],
    ] as const) {
      expect(await disputeReport(stage, minutesBefore)).toMatchObject({ disposition: 'APPLIED' });
      expect(await refusedFor(ask('releasePayout', payoutId, second))).toMatchObject({
        reasons: expect.arrayContaining(['DISPUTE_RECORDED']) as unknown,
      });
      await bothAnswer();
    }

    // one person closes its items: that person may not send it, another may
    const items = await world.sql<{ id: string }>(
      "SELECT id FROM commerce.reconciliation_items WHERE payment_id = $1 AND status = 'OPEN'",
      [paymentId],
    );
    expect(items).toHaveLength(2);
    for (const item of items) {
      await inTx((tx) =>
        commerce.commands.resolveReconciliationItem(tx, {
          actor: staff(),
          paymentId,
          reconciliationItemId: item.id,
          reason: 'looked at with the provider',
          expectedVersion: 1,
        }),
      );
    }
    const secondPerson = { precondition: 'SECOND_PERSON_NEEDED' };
    expect(await refusedFor(ask('releasePayout', payoutId, closer))).toEqual(secondPerson);
    await bothAnswer();
    const first = await sent('releasePayout', payoutId, second, 'po_fixture_2');
    await bothRead(disputedWorkOrderId, payoutId, 'RELEASE_PENDING');

    // the provider could not pay it: FAILED, until another person sends it again
    expect(
      await reported({
        subject: 'PAYOUT_PAID',
        outcome: 'DECLINED',
        providerReference: 'po_fixture_2',
        amount: null,
        occurredAt: AT,
      }),
    ).toMatchObject({ disposition: 'APPLIED' });
    await bothRead(disputedWorkOrderId, payoutId, 'FAILED');
    expect(await refusedFor(ask('retryFailedPayout', payoutId, closer))).toEqual(secondPerson);
    await bothAnswer();
    const again = await sent('retryFailedPayout', payoutId, second, 'po_fixture_3');
    expect(again).not.toBe(first);
    await bothRead(disputedWorkOrderId, payoutId, 'RELEASE_PENDING');
    expect(await payoutReport('PAYOUT_RELEASE', 'po_fixture_3', again)).toMatchObject({
      disposition: 'APPLIED',
    });
    await bothRead(disputedWorkOrderId, payoutId, 'RELEASED');
    expect(await payoutReport('PAYOUT_PAID', 'po_fixture_3')).toMatchObject({
      disposition: 'APPLIED',
    });
    await bothRead(disputedWorkOrderId, payoutId, 'PAID');
  }, 120_000);

  // G-COM-005-7, option C: the two reads give no reason, so nobody learns of somebody else's dispute here
  test('a payout withheld because a reported dispute matches no payment: RELEASE_PENDING in both reads, and no hint of the dispute', async () => {
    const paymentId = await captured(waitingWorkOrderId, 'pi_fixture_4');
    await workCompleted(waitingWorkOrderId);
    jobs.set(waitingWorkOrderId, []);
    const payoutId = await heldPayout(waitingWorkOrderId, paymentId, 'pi_fixture_4');
    const { followUp } = await ask('releasePayout', payoutId, staff().userId);
    if (followUp === undefined) throw new Error('no follow-up');
    await bothRead(waitingWorkOrderId, payoutId, 'RELEASE_PENDING');

    expect(
      await reported({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: 'dp_fixture_unknown',
        amount: PRICE,
        occurredAt: AT,
        dispute: { stage: 'OPENED', disputedReference: 'pi_fixture_unknown' },
      }),
    ).toMatchObject({ disposition: 'KEPT' });
    const sends = fake.scripts.createPayout.callCount;
    expect(await commerce.payoutCalls.advance(followUp)).toMatchObject({
      reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
    });
    expect(fake.scripts.createPayout.callCount).toBe(sends);
    // exactly what they answered before the dispute was reported
    await bothAnswer();
  }, 120_000);
});
