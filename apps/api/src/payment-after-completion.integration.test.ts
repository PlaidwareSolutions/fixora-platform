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
import { registerPaymentProviders } from '@fixora/platform-payments';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { cancelledDuringTheVisit } from './test-support/cancelled-visit.js';
import { activatePolicyVersion, scopeSeenFor } from './test-support/commerce-payouts.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';
import { SAMPLE_MINIMUM_PRICE } from './test-support/minimum-price.js';

/**
 * G-COM-002-21 and G-COM-002-22 (OD-COM-004-01): a payment may be created, held and charged through
 * completion and customer review, with the REAL Fulfillment, where the completion ends the
 * assignment, and not once the job was taken back before its work was completed. Over HTTP on real PostgreSQL: the work order is made, priced and completed through the Service Execution routes,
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
  /** What happens while the provider has a charge and has not answered yet; nothing by default. */
  let duringCharge: () => Promise<void> = () => Promise.resolve();
  const providers = registerPaymentProviders({
    gateway: {
      ...fake.gateway,
      capture: async (input, context) => {
        await duringCharge();
        return fake.gateway.capture(input, context);
      },
      // the card fee of any charge, read by the charge's own reference
      getPaymentStatus: (input) => {
        if (!('providerReference' in input)) throw new Error('a fee is read by its reference');
        return Promise.resolve({
          found: true,
          subject: 'CAPTURE',
          status: 'SUCCEEDED',
          providerReference: input.providerReference,
          amount: money(12_550n, 'USD'),
          occurredAt: new Date(),
          processingFee: money(300n, 'USD'),
        });
      },
    },
    payouts: fake.payouts,
  });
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

  /** The technician completes the work; Fulfillment does not know it yet. */
  async function finishWork(job: Job): Promise<void> {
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
  }

  /** The technician completes the work; Fulfillment's own consumer then takes the event. */
  async function complete(job: Job): Promise<void> {
    await finishWork(job);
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
      await post('authorizePaymentV2', `/payments/${id}/authorize/v2`, owner.principal, {
        expected_version: version,
        scope_version_id: await scopeSeenFor(a(), id),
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

  /** Commerce's own job reads the card fee of every new charge and sets up its payout. */
  async function setUpPayouts(): Promise<void> {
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
      commerce: { providers },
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
    await activatePolicyVersion(a(), 'commerce.payout-release', {
      requireCustomerSignoff: false,
      reviewPeriodSeconds: 0,
    });
    await activatePolicyVersion(a(), 'service.minimum-job-price', { ...SAMPLE_MINIMUM_PRICE });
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
    await setUpPayouts();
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

  /** A priced job whose visit is still to come, so staff may take it over and the homeowner may cancel it. */
  const jobToCome = async (): Promise<Job> => {
    const requestId = await newRequest();
    return pricedJob(requestId, first, await assign(requestId, first, 'SCHEDULED'));
  };

  const askToCancel = (job: Job, key?: string) =>
    post(
      'cancelServiceRequest',
      `/service-requests/${job.requestId}/cancel`,
      owner.principal,
      { reason_code: 'NO_LONGER_NEEDED' },
      key,
    );
  const cancel = async (job: Job) => ok(await askToCancel(job));

  test('G-FUL-002-1: a homeowner cannot cancel in the middle of the work or after it, so the work done is held and charged', async () => {
    const job = await pricedJob(await newRequest(), first);
    const heldId = await holdOn(job, 'pi_cancel_mid_work');
    const refusedNow = async () => {
      const refused = await askToCancel(job);
      expect([refused.status, refused.code]).toEqual([409, 'FULFILLMENT_PRECONDITION_NOT_MET']);
    };
    await refusedNow();
    expect(await endOf(job)).toEqual({ ended: false, end_reason: null });
    await complete(job);
    await refusedNow();
    expect(await endOf(job)).toEqual({ ended: true, end_reason: 'WORK_COMPLETED' });
    await chargeFor(heldId, 'pi_cancel_mid_work');
  }, 60_000);

  test('G-FUL-002-1: the same key sent again: an accepted cancellation is answered from the store, a refused one is refused again', async () => {
    const key = randomUUID();
    const job = await jobToCome();
    const done = ok(await askToCancel(job, key));
    const again = await askToCancel(job, key);
    expect([again.status, again.headers.get('idempotency-replayed')]).toEqual([200, 'true']);
    expect(again.data).toEqual(done.data);
    const underWay = await pricedJob(await newRequest(), first);
    const refusedKey = randomUUID();
    for (let n = 0; n < 2; n += 1) {
      const refused = await askToCancel(underWay, refusedKey);
      expect([refused.status, refused.code]).toEqual([409, 'FULFILLMENT_PRECONDITION_NOT_MET']);
    }
    expect(await endOf(underWay)).toEqual({ ended: false, end_reason: null });
  }, 60_000);

  test('a job cancelled before the technician sets out is refused; a completed one that was cancelled before the rule of G-FUL-002-1 can still be paid', async () => {
    const cancelled = await jobToCome();
    await cancel(cancelled);
    expect(await endOf(cancelled)).toEqual({ ended: true, end_reason: 'REQUEST_CANCELLED' });
    const refused = await createPayment(cancelled);
    expect([refused.status, refused.code]).toEqual([409, 'COMMERCE_PARTIES_UNAVAILABLE']);
    await noPaymentOf(cancelled);

    const done = await pricedJob(await newRequest(), first);
    await complete(done);
    await cancelledDuringTheVisit(sql, done.requestId, () => askToCancel(done));
    expect(await endOf(done)).toEqual({ ended: true, end_reason: 'WORK_COMPLETED' });
    const id = await holdOn(done, 'pi_cancelled_after');
    expect(await payeeOf(id)).toBe(first.company.id);
    await chargeFor(id, 'pi_cancelled_after');
  }, 60_000);

  test('Q7a and the homeowner cancelling the whole request: the check of the holds frees both, and never one whose work had started', async () => {
    const requestVersion = async (job: Job) =>
      (
        await sql<{ version: number }>(
          'SELECT version FROM fulfillment.service_requests WHERE id = $1',
          [job.requestId],
        )
      )[0]?.version;
    const manage = async (operationId: string, job: Job, path: string, body: object) =>
      ok(
        await post(
          operationId,
          `/manage/service-requests/${job.requestId}${path}`,
          staff.principal,
          body,
        ),
      );
    /** Staff close the request before its work, as the homeowner asked. */
    const closeBeforeWork = async (job: Job) => {
      await manage('recordHomeownerContact', job, '/homeowner-contacts', {
        channel: 'PHONE',
        outcome: 'ASKED_TO_CLOSE',
      });
      await manage('closeServiceRequestBeforeWork', job, '/close-before-work', {
        expected_version: await requestVersion(job),
        reason_code: 'HOMEOWNER_ASKED',
      });
    };

    const cancelled = await jobToCome();
    const cancelledHold = await holdOn(cancelled, 'pi_end_cancelled');
    await cancel(cancelled);
    expect(await endOf(cancelled)).toEqual({ ended: true, end_reason: 'REQUEST_CANCELLED' });

    const closed = await jobToCome();
    const closedHold = await holdOn(closed, 'pi_end_closed');
    await takeOver(closed);
    await closeBeforeWork(closed);

    const running = await holdOn(await jobToCome(), 'pi_end_running');

    // the work had started: the job ends too, and its hold stays for a person
    const started = await pricedJob(await newRequest(), first);
    const startedHold = await holdOn(started, 'pi_end_started');
    await onJob(started, 'startWork', '/start');
    await manage('endVisitUnderWay', started, '/end-visit', {
      expected_version: await requestVersion(started),
      next_step: 'REPLACE',
      reason_code: 'CUSTOMER_REQUEST',
      work_started_seen: true,
    });
    // the rule of G-FUL-002-1
    const refused = await askToCancel(started);
    expect([refused.status, refused.code]).toEqual([409, 'FULFILLMENT_PRECONDITION_NOT_MET']);
    expect(JSON.stringify(refused.body)).toContain('WORK_STARTED');

    const released = (providerReference: string) =>
      succeed({
        status: 'SUCCEEDED' as const,
        providerReference,
        amount: money(12_550n, 'USD'),
        occurredAt: new Date(),
        holdAlreadyEnded: false,
      });
    const check = () =>
      runWithContext({ correlation_id: randomUUID() }, async () => {
        const commerce = a().commerce;
        if (commerce === undefined) throw new Error('commerce is not composed');
        await commerce.application.jobs.releaseHolds();
      });
    const states = async () => {
      const rows = await sql<{ id: string; state: string }>(
        'SELECT id::text AS id, state FROM commerce.payments',
      );
      return [cancelledHold, closedHold, running, startedHold].map(
        (id) => rows.find((row) => row.id === id)?.state,
      );
    };
    // a start may still be on its way: moments after the end nothing is freed
    await check();
    expect(await states()).toEqual(Array(4).fill('AUTHORIZED'));

    // an hour passes; the guard that keeps these times fixed is off for this transaction only
    await runWithContext({ correlation_id: randomUUID() }, () =>
      a().database.transaction(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          "UPDATE fulfillment.assignments SET assigned_at = assigned_at - interval '1 hour', ended_at = ended_at - interval '1 hour' WHERE id = ANY($1::uuid[])",
          [[cancelled, closed, started].map((job) => job.assignmentId)],
        );
      }),
    );
    for (const reference of ['pi_end_cancelled', 'pi_end_closed']) {
      fake.scripts.releaseAuthorization.script(released(reference));
    }
    await check();
    expect(await states()).toEqual(['VOIDED', 'VOIDED', 'AUTHORIZED', 'AUTHORIZED']);
    expect(
      await sql('SELECT kind FROM commerce.reconciliation_items WHERE payment_id = $1', [
        startedHold,
      ]),
    ).toEqual([{ kind: 'HOLD_NOT_RELEASED' }]);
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

  const refusal = {
    status: 409,
    code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
    reason: 'ASSIGNMENT_TAKEN_BACK',
  };
  const refusalOf = (response: { status: number; code?: string | undefined; body: unknown }) => ({
    status: response.status,
    code: response.code,
    reason: (response.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
  });
  const rowOf = async (id: string) =>
    (await sql('SELECT state, version FROM commerce.payments WHERE id = $1', [id]))[0];
  const charge = async (id: string) =>
    post('capturePaymentV2', `/manage/payments/${id}/capture/v2`, staff.principal, {
      expected_version: (await rowOf(id))?.version as number,
      reason: 'the work is done',
    });

  test.each([
    ['staff take the job over', 'takeover'],
    ['the homeowner cancels the job', 'cancel'],
  ])(
    'G-COM-002-22: %s after the payment was created: a new hold and a charge are refused, nothing is written and nothing is sent',
    async (_, end) => {
      const takeBack = (job: Job) => (end === 'takeover' ? takeOver(job) : cancel(job));
      const calls = () =>
        (['createPaymentEntry', 'authorize', 'capture'] as const).map(
          (method) => fake.scripts[method].callCount,
        );

      // no hold yet: neither the card entry nor the hold
      const unpaid = await jobToCome();
      const { id, version } = paymentOf(ok(await createPayment(unpaid)));
      await takeBack(unpaid);
      let before = calls();
      const entry = await post(
        'preparePaymentEntry',
        `/payments/${id}/payment-entry`,
        owner.principal,
      );
      expect(refusalOf(entry)).toEqual(refusal);
      const hold = await post(
        'authorizePaymentV2',
        `/payments/${id}/authorize/v2`,
        owner.principal,
        {
          expected_version: version,
          scope_version_id: await scopeSeenFor(a(), id),
          payment_method_reference: 'pm_test_1',
        },
      );
      expect(refusalOf(hold)).toEqual(refusal);
      expect(calls()).toEqual(before);
      expect(await rowOf(id)).toMatchObject({ state: 'CREATED' });

      // a hold made while the company had the job stays as it is here; staff cannot charge it
      const held = await jobToCome();
      const heldId = await holdOn(held, `pi_${end}`);
      await takeBack(held);
      before = calls();
      const row = await rowOf(heldId);
      expect(refusalOf(await charge(heldId))).toEqual(refusal);
      expect(calls()).toEqual(before);
      expect(await rowOf(heldId)).toEqual(row);
      expect(row).toMatchObject({ state: 'AUTHORIZED' });
    },
    60_000,
  );

  test.each([
    ['the homeowner has cancelled (before the rule of G-FUL-002-1)', 'cancel', 'REQUEST_CANCELLED'],
    ['staff take the job over', 'takeover', 'STAFF_TAKEOVER'],
  ])(
    'G-COM-002-22: the work is completed and %s before Fulfillment has heard of it: the company is still paid, and the late completion changes nothing',
    async (_, end, reason) => {
      const endJob = async (job: Job) => {
        await finishWork(job);
        if (end === 'cancel') {
          await cancelledDuringTheVisit(sql, job.requestId, () => askToCancel(job));
        } else {
          // a takeover refuses a visit under way; one marked missed no longer is (by SQL)
          await sql(
            "UPDATE fulfillment.appointments SET state = 'NO_SHOW' WHERE assignment_id = $1",
            [job.assignmentId],
          );
          await takeOver(job);
        }
        expect(await endOf(job)).toEqual({ ended: true, end_reason: reason });
      };
      // held while the work was still to do, and charged now
      const held = await pricedJob(await newRequest(), first);
      const heldId = await holdOn(held, `pi_late_held_${end}`);
      await endJob(held);
      await chargeFor(heldId, `pi_late_held_${end}`);

      // no payment yet: it is created, held and charged now, for the company that did the work
      const unpaid = await pricedJob(await newRequest(), first);
      await endJob(unpaid);
      const id = await holdOn(unpaid, `pi_late_${end}`);
      expect(await payeeOf(id)).toBe(first.company.id);

      await deliverCompletion(unpaid);
      expect(await endOf(unpaid)).toEqual({ ended: true, end_reason: reason });
      await chargeFor(id, `pi_late_${end}`);
    },
    60_000,
  );

  describe('G-COM-002-22: the takeover and the charge at the same time', () => {
    const itemsOf = (id: string) =>
      sql<{ kind: string }>(
        'SELECT kind FROM commerce.reconciliation_items WHERE payment_id = $1',
        [id],
      );

    test('the takeover commits after staff pressed charge and before the send: nothing is sent, and a person is told', async () => {
      const job = await jobToCome();
      const id = await holdOn(job, 'pi_race_before');
      const sent = fake.scripts.capture.callCount;
      // the lock stops the send at its first step, after the ask of the charge has committed
      const { charging } = await a().database.transaction(async (tx) => {
        await tx.query('LOCK TABLE platform.payment_provider_calls IN ACCESS EXCLUSIVE MODE');
        const asked = charge(id);
        await expect
          .poll(
            async () =>
              (
                await sql(
                  `SELECT 1 FROM pg_locks WHERE NOT granted
                    AND relation = 'platform.payment_provider_calls'::regclass`,
                )
              ).length,
            { timeout: 15_000 },
          )
          .toBeGreaterThan(0);
        expect(await rowOf(id)).toMatchObject({ state: 'CAPTURE_PENDING' });
        await takeOver(job);
        return { charging: asked };
      });
      ok(await charging);
      await expect.poll(() => itemsOf(id)).toEqual([{ kind: 'WORK_ORDER_NOT_CHARGEABLE' }]);
      expect(fake.scripts.capture.callCount).toBe(sent);
    }, 60_000);

    test('the takeover commits while the provider has the charge: it is recorded once, a second charge is refused, and no payout becomes payable', async () => {
      const job = await jobToCome();
      const id = await holdOn(job, 'pi_race_during');
      const sent = fake.scripts.capture.callCount;
      duringCharge = () => takeOver(job);
      try {
        await chargeFor(id, 'pi_race_during');
      } finally {
        duringCharge = () => Promise.resolve();
      }
      expect(await endOf(job)).toEqual({ ended: true, end_reason: 'STAFF_TAKEOVER' });
      expect(fake.scripts.capture.callCount).toBe(sent + 1);
      expect(await itemsOf(id)).toEqual([]);
      expect((await charge(id)).status).toBe(409);
      expect(fake.scripts.capture.callCount).toBe(sent + 1);
      // the payout needs the completion of this work order, which can no longer come
      await setUpPayouts();
      const [payout] = await payoutsOf(id);
      ok(
        await post(
          'evaluatePayoutEligibility',
          `/manage/payouts/${payout?.id ?? ''}/evaluate`,
          staff.principal,
          { expected_version: payout?.version },
        ),
      );
      expect((await payoutsOf(id))[0]?.state).toBe('NOT_ELIGIBLE');

      // G-COM-002-27: the regular check tells a person, once the job was taken back long enough ago
      const check = () =>
        runWithContext({ correlation_id: randomUUID() }, async () => {
          const commerce = a().commerce;
          if (commerce === undefined) throw new Error('commerce is not composed');
          await commerce.application.jobs.releaseHolds();
        });
      await check();
      expect(await itemsOf(id)).toEqual([]);
      await runWithContext({ correlation_id: randomUUID() }, () =>
        a().database.transaction(async (tx) => {
          await tx.query('SET LOCAL session_replication_role = replica');
          await tx.query(
            "UPDATE fulfillment.assignments SET assigned_at = assigned_at - interval '1 hour', ended_at = ended_at - interval '1 hour' WHERE id = $1",
            [job.assignmentId],
          );
        }),
      );
      await check();
      await check();
      expect(await itemsOf(id)).toEqual([{ kind: 'CHARGED_JOB_ENDED' }]);
      expect(await rowOf(id)).toMatchObject({ state: 'CAPTURED' });
      expect((await payoutsOf(id))[0]?.state).toBe('NOT_ELIGIBLE');
    }, 60_000);

    test('both pressed at once, again and again: a charge is sent once or not at all, and whoever pressed is told which', async () => {
      for (let round = 0; round < 6; round += 1) {
        const job = await jobToCome();
        const id = await holdOn(job, `pi_race_${String(round)}`);
        fake.scripts.capture.reset();
        fake.scripts.capture.script(confirmed(`pi_race_${String(round)}`));
        const [charged] = await Promise.all([charge(id), takeOver(job)]);
        // the send follows the answer: wait until it was made or withheld
        await expect
          .poll(async () => {
            const { state } = (await rowOf(id)) as { state: string };
            return state !== 'CAPTURE_PENDING' || (await itemsOf(id)).length > 0;
          })
          .toBe(true);
        const state = String((await rowOf(id))?.state);
        const calls = fake.scripts.capture.callCount;
        if (charged.status === 409) {
          expect(refusalOf(charged)).toEqual(refusal);
          expect([state, calls]).toEqual(['AUTHORIZED', 0]);
        } else if (calls === 0) {
          ok(charged);
          expect(state).toBe('CAPTURE_PENDING');
          expect(await itemsOf(id)).toEqual([{ kind: 'WORK_ORDER_NOT_CHARGEABLE' }]);
        } else {
          ok(charged);
          expect(calls).toBe(1);
          await inState(id, 'CAPTURED');
          expect(await itemsOf(id)).toEqual([]);
        }
        // after both, nothing new is sent, whoever came first
        expect((await charge(id)).status).toBe(409);
        expect(fake.scripts.capture.callCount).toBe(calls);
      }
      fake.scripts.capture.reset();
    }, 120_000);
  });
});
