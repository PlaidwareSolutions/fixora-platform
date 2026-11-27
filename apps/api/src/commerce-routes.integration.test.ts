import { randomUUID } from 'node:crypto';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { money } from '@fixora/money';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-COM-002 Part 1 through the real pipeline, PostgreSQL, the composed Customer & Identity
 * `Authorizer`, the real Service Execution, Fulfillment, Supply and Trust & Risk reads, and the
 * scripted payment provider (plan section 6): the payer creates and authorizes a payment of the job's
 * approved price, the provider is called after the commit and at most once per `Idempotency-Key`;
 * every non-participant answers exactly like the Authorizer's deny; no amount is accepted from a
 * client; capture is refused with no active fee policy (OD-W6-05). The work order and its priced
 * scope are made through the Service Execution routes; the Fulfillment rows are seeded.
 */
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  // a sign-in an hour old: fine for every route but a recent-sign-in one (ADR-0014 decision 2)
  stale: {
    authenticatedAt: minutes(60),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(60),
  },
} as const;
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const PRICE = {
  total: usd(12550),
  lines: [
    { kind: 'LABOR', amount: usd(8000) },
    { kind: 'MATERIALS', amount: usd(4550) },
  ],
};

describe('FIX-COM-002 Part 1: the Commerce routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const fake: ScriptedPaymentProvider = createScriptedPaymentProvider();
  let world: SupplyWorld;
  let company: Company;
  let other: Company;
  let staff: Person;
  let owner: { principal: Principal; userId: string; householdId: string };
  let member: Person;
  let stranger: Principal;
  let workOrderId = '';
  let paymentId = '';

  const sql = (text: string, params: readonly (string | null)[] = []) => world.sql(text, params);
  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
    key: string = randomUUID(),
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'POST' ? { key, body: body ?? {} } : {}),
    });
  const answer = (response: { status: number; body: unknown }) => ({
    status: response.status,
    keys: Object.keys(response.body as object).sort(),
    error: (response.body as { error?: unknown }).error,
  });
  const payment = (response: { body: unknown }) =>
    (response.body as { data: { payment: { id: string; state: string; version: number } } }).data
      .payment;
  async function settled(id: string, state: string): Promise<{ state: string; version: number }> {
    // the provider call runs after the response (request.afterCommit); poll its outcome
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const read = await call('getPayment', 'GET', `/payments/${id}`, owner.principal);
      const now = read.data as { state: string; version: number };
      if (now.state === state) return now;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`payment never reached ${state}`);
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: SESSIONS,
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: { providers: fake.providers },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    company = await world.company();
    other = await world.company();
    const technicianId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, company.tech.userId],
    );
    owner = await homeowner(a());
    member = await world.user();
    await sql(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
      [owner.householdId, member.userId],
    );
    stranger = (await activeUser(a())).principal;
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    const propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    // a request of the owner's property, assigned to the technician, who is on site
    const requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    const candidateId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + interval '1 day', now() + interval '1 day 2 hours', now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId],
    );
    // the work order and its priced scope, through the Service Execution routes
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: assignmentId,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const wo = (made.body as { data: { work_order: { id: string; version: number } } }).data
      .work_order;
    workOrderId = wo.id;
    const base = `/technician/work-orders/${workOrderId}`;
    const accepted = await call(
      'acceptWorkOrder',
      'POST',
      `${base}/accept`,
      company.tech.principal,
      {
        expected_version: wo.version,
      },
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);
    const acceptedVersion = (accepted.body as { data: { work_order: { version: number } } }).data
      .work_order.version;
    const confirmed = await call(
      'confirmScope',
      'POST',
      `${base}/scope/confirm`,
      company.tech.principal,
      { expected_version: acceptedVersion, work_description: 'Clear the line.', price: PRICE },
    );
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBeLessThan(300);
    // the payer's customer reference at the provider (G-COM-002-1: no command creates one yet)
    await sql(
      `INSERT INTO commerce.customer_payment_profile_references (payer_user_id, provider, provider_customer_reference)
       VALUES ($1, $2, 'cus_fixture')`,
      [owner.userId, fake.providers.provider],
    );
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test('createPayment: only the request creator; a household member, the technician and a stranger answer like the Authorizer deny', async () => {
    const path = `/work-orders/${workOrderId}/payments`;
    const deny = answer(await call('createPayment', 'POST', path, stranger));
    expect(deny.status).toBe(403);
    expect((deny.error as { code: string }).code).toBe('AUTH_FORBIDDEN');
    expect(answer(await call('createPayment', 'POST', path, member.principal))).toEqual(deny);
    expect(answer(await call('createPayment', 'POST', path, company.tech.principal))).toEqual(deny);
    const created = await call('createPayment', 'POST', path, owner.principal);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(payment(created).state).toBe('CREATED');
    paymentId = payment(created).id;
    const again = await call('createPayment', 'POST', path, owner.principal);
    expect(again.status).toBe(409);
    expect(again.code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
    const status = await call(
      'getPaymentStatus',
      'GET',
      `/work-orders/${workOrderId}/payment-status`,
      owner.principal,
    );
    expect(status.data).toMatchObject({ payment: { id: paymentId, state: 'CREATED' } });
    expect(
      answer(
        await call(
          'getPaymentStatus',
          'GET',
          `/work-orders/${workOrderId}/payment-status`,
          member.principal,
        ),
      ),
    ).toEqual(deny);
  });

  test('authorizePayment: an amount from the client is refused; a stale sign-in is refused; the payer is held for the approved price, once per key', async () => {
    const path = `/payments/${paymentId}/authorize`;
    const before = await call('getPayment', 'GET', `/payments/${paymentId}`, owner.principal);
    const version = (before.data as { version: number }).version;
    const withAmount = await call('authorizePayment', 'POST', path, owner.principal, {
      expected_version: version,
      payment_method_reference: 'pm_test_1',
      amount: usd(1),
    });
    expect(withAmount.status).toBe(400);
    expect(withAmount.code).toBe('COMMERCE_REQUEST_INVALID');
    const stale = await call(
      'authorizePayment',
      'POST',
      path,
      sessionAs(owner.principal, 'stale'),
      {
        expected_version: version,
        payment_method_reference: 'pm_test_1',
      },
    );
    expect(stale.code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(fake.scripts.authorize.callCount).toBe(0);

    fake.scripts.authorize.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'pi_1',
        amount: money(12_550n, 'USD'),
        occurredAt: new Date(),
      }),
    );
    const key = randomUUID();
    const body = { expected_version: version, payment_method_reference: 'pm_test_1' };
    const asked = await call('authorizePayment', 'POST', path, owner.principal, body, key);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(payment(asked).state).toBe('AUTHORIZATION_PENDING');
    const authorized = await settled(paymentId, 'AUTHORIZED');
    expect(fake.scripts.authorize.callCount).toBe(1);
    expect(fake.sentInputs('authorize')[0]).toMatchObject({ amount: money(12_550n, 'USD') });
    // the same key replays the stored answer and calls nothing
    const replay = await call('authorizePayment', 'POST', path, owner.principal, body, key);
    expect(replay.status).toBe(202);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fake.scripts.authorize.callCount).toBe(1);
    const read = await call('getPayment', 'GET', `/payments/${paymentId}`, owner.principal);
    expect(read.data).toMatchObject({
      state: 'AUTHORIZED',
      version: authorized.version,
      authorizations: [{ sequence_number: 1, amount: usd(12550) }],
    });
    expect(JSON.stringify(read.body)).not.toMatch(/pi_1|pm_test_1|cus_fixture/);
  });

  test('a household member, the technician, another company administrator and a stranger answer like the Authorizer deny on every payment route', async () => {
    const deny = answer(await call('getPayment', 'GET', `/payments/${paymentId}`, stranger));
    expect(deny.status).toBe(403);
    for (const who of [member.principal, company.tech.principal, other.admin.principal]) {
      expect(answer(await call('getPayment', 'GET', `/payments/${paymentId}`, who))).toEqual(deny);
      expect(
        answer(
          await call(
            'adjustAuthorization',
            'POST',
            `/payments/${paymentId}/adjust-authorization`,
            who,
            {
              expected_version: 1,
            },
          ),
        ),
      ).toEqual(deny);
    }
    // an unknown payment exists for nobody
    expect(
      answer(await call('getPayment', 'GET', `/payments/${randomUUID()}`, owner.principal)),
    ).toEqual(deny);
  });

  test('capturePayment: staff only; with no active fee policy it is refused and nothing is asked (OD-W6-05)', async () => {
    const path = `/manage/payments/${paymentId}/capture`;
    const before = await call('getPayment', 'GET', `/payments/${paymentId}`, owner.principal);
    const version = (before.data as { version: number }).version;
    const homeownerTry = await call('capturePayment', 'POST', path, owner.principal, {
      expected_version: version,
    });
    // the staff rules (two factors, staff session age) or the Authorizer refuse a homeowner
    expect([401, 403]).toContain(homeownerTry.status);
    const refused = await call('capturePayment', 'POST', path, staff.principal, {
      expected_version: version,
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.code).toBe('COMMERCE_POLICY_NOT_CONFIGURED');
    expect(fake.scripts.capture.callCount).toBe(0);
    const after = await call(
      'getPaymentAsStaff',
      'GET',
      `/manage/payments/${paymentId}`,
      staff.principal,
    );
    expect(after.data).toMatchObject({ state: 'AUTHORIZED', version, fee_splits: [] });
  });

  test('refundPayment and reconcilePayment: staff only, and a refund is refused with no active refund policy (OD-W6-06)', async () => {
    const before = await call(
      'getPaymentAsStaff',
      'GET',
      `/manage/payments/${paymentId}`,
      staff.principal,
    );
    const version = (before.data as { version: number }).version;
    const refund = await call(
      'refundPayment',
      'POST',
      `/manage/payments/${paymentId}/refunds`,
      staff.principal,
      { expected_version: version, amount: usd(100), reason: 'test' },
    );
    // no capture yet: the policy is checked first and has no version
    expect(refund.code).toBe('COMMERCE_POLICY_NOT_CONFIGURED');
    const reconcile = await call(
      'reconcilePayment',
      'POST',
      `/manage/payments/${paymentId}/reconcile`,
      staff.principal,
      { expected_version: version, operation_id: randomUUID(), action: 'READ', reason: 'test' },
    );
    expect(reconcile.status).toBe(404);
    expect(reconcile.code).toBe('COMMERCE_INTENT_NOT_FOUND');
    for (const who of [owner.principal, company.tech.principal]) {
      const refused = await call(
        'refundPayment',
        'POST',
        `/manage/payments/${paymentId}/refunds`,
        who,
        { expected_version: version, amount: usd(100), reason: 'test' },
      );
      expect(refused.status).toBeGreaterThanOrEqual(401);
      expect(refused.status).toBeLessThanOrEqual(403);
    }
  });
});
