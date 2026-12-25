import { randomUUID } from 'node:crypto';

import { createFulfillmentWorker } from '@fixora/domain-marketplace-fulfillment/application';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { money } from '@fixora/money';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { consumeOnce } from '@fixora/platform-idempotency';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  succeed,
} from '@fixora/platform-payments/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { activatePolicyVersion } from './test-support/commerce-payouts.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * G-COM-002-21 and G-COM-002-22 (OD-COM-004-01): a payment may be created, held and charged through completion and
 * customer review, with the REAL Fulfillment, where the completion ends the assignment. Over HTTP on
 * real PostgreSQL: the work order is made, priced and completed through the Service Execution routes,
 * and Fulfillment's own `WORK_COMPLETED` consumer takes the event the completion wrote to the outbox.
 * Seeded by SQL: the request, its match and assignment, and the visit (their routes are proven in
 * FIX-VS-004). The provider is scripted and every value is a test value.
 */
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const PRICE = { total: usd(12_550), lines: [{ kind: 'LABOR', amount: usd(12_550) }] };

interface Technician {
  readonly id: string;
  readonly company: Company;
}
interface Job {
  readonly requestId: string;
  readonly assignmentId: string;
  readonly technician: Technician;
  readonly workOrderId: string;
  version: number;
}

describe('G-COM-002-21: a payment after the work is completed', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const fake: ScriptedPaymentProvider = createScriptedPaymentProvider();
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  let world: SupplyWorld;
  let staff: Person;
  let first: Technician;
  let second: Technician;
  let owner: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';
  let day = 0;

  const sql = <T = Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ): Promise<T[]> => world.sql(text, params) as Promise<T[]>;
  const post = (
    operationId: string,
    path: string,
    who: Principal,
    body: unknown = {},
    key: string = randomUUID(),
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      principal: who,
      key,
      body,
    });
  const ok = <T extends { status: number; body: unknown }>(response: T): T => {
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
    return response;
  };

  /** A technician assigned to the request, on site or with a visit still to come, on its own day. */
  async function assign(
    requestId: string,
    technician: Technician,
    visit: 'ARRIVED' | 'SCHEDULED' = 'ARRIVED',
  ): Promise<string> {
    const candidateId = randomUUID();
    const assignmentId = randomUUID();
    day += 1;
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technician.id],
    );
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technician.id],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, $6, now() + make_interval(days => $5::int), now() + make_interval(days => $5::int, hours => 2),
               CASE WHEN $6 = 'ARRIVED' THEN now() END, CASE WHEN $6 = 'ARRIVED' THEN now() END)`,
      [randomUUID(), requestId, assignmentId, technician.id, String(day), visit],
    );
    return assignmentId;
  }

  async function onJob(
    job: Job,
    operationId: string,
    suffix: string,
    body: Record<string, unknown> = {},
  ): Promise<void> {
    const done = ok(
      await post(
        operationId,
        `/technician/work-orders/${job.workOrderId}${suffix}`,
        job.technician.company.tech.principal,
        { expected_version: job.version, ...body },
      ),
    );
    job.version = (done.data as { work_order: { version: number } }).work_order.version;
  }

  /** The work order of an assignment, accepted, with its price confirmed on site. */
  async function pricedJob(
    requestId: string,
    technician: Technician,
    assignment?: string,
  ): Promise<Job> {
    const assignmentId = assignment ?? (await assign(requestId, technician));
    const made = ok(
      await post('createWorkOrder', '/manage/work-orders', staff.principal, {
        assignment_id: assignmentId,
      }),
    );
    const { id, version } = (made.data as { work_order: { id: string; version: number } })
      .work_order;
    const job: Job = { requestId, assignmentId, technician, workOrderId: id, version };
    await onJob(job, 'acceptWorkOrder', '/accept');
    await onJob(job, 'confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Clear the line.',
      price: PRICE,
    });
    return job;
  }

  async function newRequest(): Promise<string> {
    const requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    return requestId;
  }

  /** The technician completes the work; Fulfillment's own consumer then takes the event. */
  async function complete(job: Job): Promise<void> {
    await onJob(job, 'startWork', '/start');
    const base = `/technician/work-orders/${job.workOrderId}`;
    const tech = job.technician.company.tech.principal;
    const asked = ok(
      await post('requestCompletionEvidenceUpload', `${base}/evidence`, tech, {
        evidence_kind: 'AFTER',
        content_type: 'image/jpeg',
        size_bytes: 10,
      }),
    );
    const evidenceId = (asked.data as { evidence: { id: string } }).evidence.id;
    store.put(`work-orders/${job.workOrderId}/after/${evidenceId}`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    ok(await post('attachCompletionEvidence', `${base}/evidence/${evidenceId}/attach`, tech));
    await onJob(job, 'completeWork', '/complete');
    expect(await endOf(job)).toEqual({ ended: false, end_reason: null });
    await deliverCompletion(job);
    expect(await endOf(job)).toEqual({ ended: true, end_reason: 'WORK_COMPLETED' });
  }

  const endOf = async (job: Job) =>
    (
      await sql(
        'SELECT ended_at IS NOT NULL AS ended, end_reason FROM fulfillment.assignments WHERE id = $1',
        [job.assignmentId],
      )
    )[0];

  /** The event as the outbox holds it, handed to Fulfillment's consumer once, as the worker does. */
  async function deliverCompletion(job: Job): Promise<void> {
    const root = findRepositoryRoot(process.cwd());
    if (root === undefined) throw new Error('no repository root');
    const logger = createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: createMemorySink(),
    });
    const { consumers } = createFulfillmentWorker({
      database: a().database,
      logger,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) }),
      matching: { wired: true },
      jobs: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 50 },
      retry: { maxConsecutiveFailures: 3, backoffBaseMs: 60_000, backoffMaxMs: 600_000 },
    });
    const [row] = await sql<{ event: Record<string, unknown> }>(
      `SELECT to_jsonb(o) AS event FROM platform.outbox_events o
        WHERE event_type = 'fixora.service_execution.work_completed'
          AND payload_json ->> 'work_order_id' = $1`,
      [job.workOrderId],
    );
    if (row === undefined) throw new Error('the completion wrote no WORK_COMPLETED event');
    const event = {
      ...row.event,
      event_id: row.event.id,
      payload: row.event.payload_json,
      metadata: row.event.metadata_json,
    } as never as Parameters<(typeof consumers)[number]['handle']>[1];
    const consumer = consumers.find((one) => one.eventType === event.event_type);
    if (consumer === undefined) throw new Error('Fulfillment consumes no WORK_COMPLETED event');
    await runWithContext({ correlation_id: event.correlation_id }, () =>
      a().database.transaction((tx) =>
        consumeOnce(tx, { consumer: consumer.name, event }, (inner) =>
          consumer.handle(inner, event),
        ),
      ),
    );
  }

  const createPayment = (job: Job, key: string = randomUUID()) =>
    post('createPayment', `/work-orders/${job.workOrderId}/payments`, owner.principal, {}, key);
  const paymentOf = (response: { data: unknown }) =>
    (response.data as { payment: { id: string; version: number } }).payment;
  const payeeOf = async (paymentId: string) =>
    (
      await sql<{ payee: string }>(
        'SELECT payee_organization_id::text AS payee FROM commerce.payments WHERE id = $1',
        [paymentId],
      )
    )[0]?.payee;
  const noPaymentOf = async (job: Job): Promise<void> => {
    expect(
      await sql('SELECT id FROM commerce.payments WHERE work_order_id = $1', [job.workOrderId]),
    ).toEqual([]);
  };
  async function inState(paymentId: string, state: string): Promise<number> {
    let version = 0;
    await expect
      .poll(
        async () => {
          const read = await a().call({
            operationId: 'getPaymentAsStaff',
            method: 'GET',
            path: `/api/v1/manage/payments/${paymentId}`,
            principal: staff.principal,
          });
          const now = read.data as { state: string; version: number };
          version = now.version;
          return now.state;
        },
        { timeout: 15_000 },
      )
      .toBe(state);
    return version;
  }

  const confirmed = (reference: string) =>
    succeed({
      status: 'SUCCEEDED' as const,
      providerReference: reference,
      amount: money(12_550n, 'USD'),
      occurredAt: new Date(),
    });
  async function holdFor(id: string, version: number, reference: string): Promise<void> {
    fake.scripts.authorize.script(confirmed(reference));
    ok(
      await post('authorizePayment', `/payments/${id}/authorize`, owner.principal, {
        expected_version: version,
        payment_method_reference: 'pm_test_1',
      }),
    );
    await inState(id, 'AUTHORIZED');
  }
  async function holdOn(job: Job, reference: string): Promise<string> {
    const { id, version } = paymentOf(ok(await createPayment(job)));
    await holdFor(id, version, reference);
    return id;
  }
  async function chargeFor(id: string, reference: string): Promise<void> {
    const version = await inState(id, 'AUTHORIZED');
    fake.scripts.capture.script(confirmed(reference));
    ok(
      await post('capturePaymentV2', `/manage/payments/${id}/capture/v2`, staff.principal, {
        expected_version: version,
        reason: 'the work is done',
      }),
    );
    await inState(id, 'CAPTURED');
  }

  /** Commerce's own job reads the card fee of the one new charge and sets up its payout. */
  async function setUpPayout(reference: string): Promise<void> {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true as const,
        subject: 'CAPTURE' as const,
        status: 'SUCCEEDED' as const,
        providerReference: reference,
        amount: money(12_550n, 'USD'),
        occurredAt: new Date(),
        processingFee: money(300n, 'USD'),
      }),
    );
    await runWithContext({ correlation_id: randomUUID() }, async () => {
      await a().commerce?.application.jobs.createCapturePayouts();
    });
  }
  const payoutsOf = (paymentId: string) =>
    sql<{ id: string; state: string; version: number }>(
      'SELECT id::text AS id, state, version FROM commerce.payouts WHERE payment_id = $1',
      [paymentId],
    );

  async function technicianOf(company: Company): Promise<Technician> {
    const id = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [id, company.id, company.tech.userId],
    );
    await sql(
      `INSERT INTO commerce.payee_provider_references (payee_organization_id, provider, provider_payee_reference, recorded_at)
       VALUES ($1, $2, $3, now())`,
      [company.id, fake.providers.provider, `acct_${company.id.slice(0, 8)}`],
    );
    return { id, company };
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        ...COMMERCE_POLICY_DEFINITIONS,
        ...SERVICE_POLICY_DEFINITIONS,
      ]),
      commerce: { providers: fake.providers },
      serviceExecution: {
        policy: 'real',
        objectStore: store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    first = await technicianOf(await world.company());
    second = await technicianOf(await world.company());
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    // the homeowner's customer on the first company's account, which a card entry would have made
    await sql(
      `INSERT INTO commerce.customer_payment_profile_references (payer_user_id, provider, payee_organization_id, provider_customer_reference)
       VALUES ($1, $2, $3, 'cus_fixture')`,
      [owner.userId, fake.providers.provider, first.company.id],
    );
    await activatePolicyVersion(a(), 'commerce.platform-fee', { feeRateBps: 1_000 });
    await activatePolicyVersion(a(), 'service.completion-evidence', {
      minimumBeforeCount: 0,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    });
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test('the work is completed first: the payment is then created, held and charged, for the company that did the work', async () => {
    const job = await pricedJob(await newRequest(), first);
    await complete(job);
    const created = await createPayment(job);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id, version } = paymentOf(created);
    expect(await payeeOf(id)).toBe(first.company.id);

    // the hold and the charge, of the approved price
    await holdFor(id, version, 'pi_after_completion');
    await chargeFor(id, 'pi_after_completion');
    expect(fake.sentInputs('authorize')).toHaveLength(1);
    expect(fake.sentInputs('capture')).toHaveLength(1);
    // the provider's card fee is read once for each charge, in order
    await setUpPayout('pi_after_completion');
    expect(await payoutsOf(id)).toMatchObject([{ state: 'NOT_ELIGIBLE' }]);
  }, 60_000);

  /** Staff take the job back, by the real command; it refuses a visit under way (OD-FUL-008-01). */
  async function takeOver(job: Job): Promise<void> {
    const [request] = await sql<{ version: number }>(
      'SELECT version FROM fulfillment.service_requests WHERE id = $1',
      [job.requestId],
    );
    ok(
      await post(
        'takeOverServiceRequest',
        `/manage/service-requests/${job.requestId}/take-over`,
        staff.principal,
        { expected_version: request?.version, reason_code: 'TECHNICIAN_UNAVAILABLE' },
      ),
    );
    expect(await endOf(job)).toEqual({ ended: true, end_reason: 'STAFF_TAKEOVER' });
  }

  test('a reassigned job pays only the company that finished it: the earlier work order names nobody, also once the next company is assigned', async () => {
    const requestId = await newRequest();
    const earlier = await pricedJob(requestId, first, await assign(requestId, first, 'SCHEDULED'));
    await takeOver(earlier);
    const nobody = await createPayment(earlier);
    expect([nobody.status, nobody.code]).toEqual([409, 'COMMERCE_PARTIES_UNAVAILABLE']);

    // the next company is assigned (by SQL: matching is FIX-VS-004's); its work order does not exist yet, so the earlier one is open
    await sql("UPDATE fulfillment.service_requests SET state = 'ASSIGNED' WHERE id = $1", [
      requestId,
    ]);
    const nextAssignment = await assign(requestId, second);
    const notTheNext = await createPayment(earlier);
    expect([notTheNext.status, notTheNext.code]).toEqual([409, 'COMMERCE_PARTIES_UNAVAILABLE']);

    const finished = await pricedJob(requestId, second, nextAssignment);
    await complete(finished);
    const created = await createPayment(finished);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(await payeeOf(paymentOf(created).id)).toBe(second.company.id);
    const superseded = await createPayment(earlier);
    expect(superseded.code).toBe('COMMERCE_APPROVED_PRICE_UNAVAILABLE');
    await noPaymentOf(earlier);
  }, 60_000);

  const cancel = async (job: Job) =>
    ok(
      await post(
        'cancelServiceRequest',
        `/service-requests/${job.requestId}/cancel`,
        owner.principal,
        { reason_code: 'NO_LONGER_NEEDED' },
      ),
    );

  test('a cancelled job is refused; a homeowner who cancels after the work was completed can still pay for it', async () => {
    const cancelled = await pricedJob(await newRequest(), first);
    await cancel(cancelled);
    expect(await endOf(cancelled)).toEqual({ ended: true, end_reason: 'REQUEST_CANCELLED' });
    const refused = await createPayment(cancelled);
    expect([refused.status, refused.code]).toEqual([409, 'COMMERCE_PARTIES_UNAVAILABLE']);
    await noPaymentOf(cancelled);

    const done = await pricedJob(await newRequest(), first);
    await complete(done);
    await cancel(done);
    expect(await endOf(done)).toEqual({ ended: true, end_reason: 'WORK_COMPLETED' });
    const id = await holdOn(done, 'pi_cancelled_after');
    expect(await payeeOf(id)).toBe(first.company.id);
    await chargeFor(id, 'pi_cancelled_after');
  }, 60_000);

  test('the same request repeated with its key after the takeover answers what was stored and creates no second payment', async () => {
    const requestId = await newRequest();
    const job = await pricedJob(requestId, first, await assign(requestId, first, 'SCHEDULED'));
    const key = randomUUID();
    const created = ok(await createPayment(job, key));
    await takeOver(job);
    const again = await createPayment(job, key);
    expect([again.status, again.headers.get('idempotency-replayed')]).toEqual([201, 'true']);
    expect(again.data).toEqual(created.data);
    expect(
      await sql('SELECT id FROM commerce.payments WHERE work_order_id = $1', [job.workOrderId]),
    ).toHaveLength(1);
  }, 60_000);

  test.each([
    ['staff take the job over', 'takeover'],
    ['the homeowner cancels the job', 'cancel'],
  ])(
    'G-COM-002-22: %s after the payment was created: a new hold and a charge are refused, nothing is written and nothing is sent',
    async (_, end) => {
      const jobOf = async () => {
        const requestId = await newRequest();
        return pricedJob(requestId, first, await assign(requestId, first, 'SCHEDULED'));
      };
      const takeBack = (job: Job) => (end === 'takeover' ? takeOver(job) : cancel(job));
      const refusal = {
        status: 409,
        code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
        reason: 'ASSIGNMENT_TAKEN_BACK',
      };
      const refusalOf = (response: {
        status: number;
        code?: string | undefined;
        body: unknown;
      }) => ({
        status: response.status,
        code: response.code,
        reason: (response.body as { error?: { details?: { reason?: string } } }).error?.details
          ?.reason,
      });
      const calls = () =>
        (['createPaymentEntry', 'authorize', 'capture'] as const).map(
          (method) => fake.scripts[method].callCount,
        );
      const rowOf = async (id: string) =>
        (await sql('SELECT state, version FROM commerce.payments WHERE id = $1', [id]))[0];

      // no hold yet: neither the card entry nor the hold
      const unpaid = await jobOf();
      const { id, version } = paymentOf(ok(await createPayment(unpaid)));
      await takeBack(unpaid);
      let before = calls();
      const entry = await post(
        'preparePaymentEntry',
        `/payments/${id}/payment-entry`,
        owner.principal,
      );
      expect(refusalOf(entry)).toEqual(refusal);
      const hold = await post('authorizePayment', `/payments/${id}/authorize`, owner.principal, {
        expected_version: version,
        payment_method_reference: 'pm_test_1',
      });
      expect(refusalOf(hold)).toEqual(refusal);
      expect(calls()).toEqual(before);
      expect(await rowOf(id)).toMatchObject({ state: 'CREATED' });

      // a hold made while the company had the job stays as it is here; staff cannot charge it
      const held = await jobOf();
      const heldId = await holdOn(held, `pi_${end}`);
      await takeBack(held);
      before = calls();
      const row = await rowOf(heldId);
      const charge = await post(
        'capturePaymentV2',
        `/manage/payments/${heldId}/capture/v2`,
        staff.principal,
        { expected_version: row?.version, reason: 'pressed by mistake' },
      );
      expect(refusalOf(charge)).toEqual(refusal);
      expect(calls()).toEqual(before);
      expect(await rowOf(heldId)).toEqual(row);
      expect(row).toMatchObject({ state: 'AUTHORIZED' });
    },
    60_000,
  );
});
