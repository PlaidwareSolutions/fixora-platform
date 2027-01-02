import { randomUUID } from 'node:crypto';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { type Money, money } from '@fixora/money';
import { REQUEST_POOL_SETTINGS, type Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import {
  activatePolicyVersion,
  createPayoutOf,
  scopeSeenFor,
} from './test-support/commerce-payouts.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { holdLock } from './test-support/held-lock.js';
import {
  type CallResult,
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
 * client; capture is refused with no active fee policy (OD-W6-05). The last two tests activate test
 * policy versions: every money command replayed with its key answers the same and calls the provider
 * once, and the approved price is read on the decision pool. The work order and its priced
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

  let technicianId = '';
  let propertyId = '';
  /** A request of the owner's property, assigned and on site (a visit on its own day), with its work order and priced scope. */
  async function pricedWorkOrder(day: number): Promise<string> {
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
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + make_interval(days => $5::int), now() + make_interval(days => $5::int, hours => 2), now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId, String(day)],
    );
    // the work order and its priced scope, through the Service Execution routes
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: assignmentId,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const wo = (made.body as { data: { work_order: { id: string; version: number } } }).data
      .work_order;
    const base = `/technician/work-orders/${wo.id}`;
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
    return wo.id;
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: SESSIONS,
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: { providers: fake.providers },
      // review round 2, D: a short deadline, so one statement held by the test outlives it; longer than two
      // waits for a lock, so that one which ends is answered before it (G-COM-005-62)
      requestTimeoutMs: 8_000,
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    company = await world.company();
    other = await world.company();
    technicianId = randomUUID();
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
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    workOrderId = await pricedWorkOrder(1);
    // the payee's account at the provider (seen active by onboarding); the payer's customer on it is
    // made by preparePaymentEntry (G-COM-002-1, ADR-0021 direct charges)
    await sql(
      `INSERT INTO commerce.payee_provider_references (payee_organization_id, provider, provider_payee_reference, recorded_at)
       VALUES ($1, $2, 'acct_fixture', now())`,
      [company.id, fake.providers.provider],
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

  test('preparePaymentEntry (G-COM-002-1): a stale sign-in and every non-payer are refused; the payer gets only what card entry needs, on the payee account', async () => {
    const path = `/payments/${paymentId}/payment-entry`;
    const deny = answer(await call('preparePaymentEntry', 'POST', path, stranger));
    expect(deny.status).toBe(403);
    expect((deny.error as { code: string }).code).toBe('AUTH_FORBIDDEN');
    for (const who of [member.principal, company.tech.principal, other.admin.principal]) {
      expect(answer(await call('preparePaymentEntry', 'POST', path, who))).toEqual(deny);
    }
    const stale = await call(
      'preparePaymentEntry',
      'POST',
      path,
      sessionAs(owner.principal, 'stale'),
    );
    expect(stale.code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    const closed = await call('preparePaymentEntry', 'POST', path, owner.principal, {
      amount: usd(1),
    });
    expect(closed.status).toBe(400);
    expect(fake.scripts.createCustomerReference.callCount).toBe(0);
    expect(fake.scripts.createPaymentEntry.callCount).toBe(0);

    const validUntil = new Date(Date.now() + 30 * 60_000);
    fake.scripts.createCustomerReference.script(
      succeed({ customerReference: 'acct_fixture/cus_fixture', occurredAt: new Date() }),
    );
    fake.scripts.createPaymentEntry.script(
      succeed({
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: 'seti_fixture',
        clientToken: 'seti_fixture_secret_test',
        accountReference: 'acct_fixture',
        expiresAt: validUntil,
      }),
    );
    const prepared = await call('preparePaymentEntry', 'POST', path, owner.principal);
    expect(prepared.status, JSON.stringify(prepared.body)).toBe(201);
    expect(prepared.headers.get('cache-control')).toMatch(/no-store/);
    expect(prepared.data).toEqual({
      payment_id: paymentId,
      provider: fake.providers.provider,
      entry: {
        kind: 'PROVIDER_HOSTED_FIELDS',
        handle: 'seti_fixture_secret_test',
        provider_account: 'acct_fixture',
        client_key: null,
        url: null,
        valid_until: validUntil.toISOString(),
      },
    });
    expect(JSON.stringify(prepared.body)).not.toMatch(/cus_fixture|"seti_fixture"/);
    expect(fake.sentInputs('createCustomerReference')).toEqual([
      expect.objectContaining({ customerId: owner.userId, payeeReference: 'acct_fixture' }),
    ]);
    const profile = await sql(
      'SELECT provider_customer_reference, payee_organization_id::text AS payee FROM commerce.customer_payment_profile_references WHERE payer_user_id = $1',
      [owner.userId],
    );
    expect(profile).toEqual([
      { provider_customer_reference: 'acct_fixture/cus_fixture', payee: company.id },
    ]);
    // the payment itself is unchanged: entry prepares the card, authorizePayment holds it
    const read = await call('getPayment', 'GET', `/payments/${paymentId}`, owner.principal);
    expect(read.data).toMatchObject({ state: 'CREATED' });
  });

  test('authorizePayment: an amount from the client is refused; a stale sign-in is refused; the payer is held for the approved price, once per key', async () => {
    const path = `/payments/${paymentId}/authorize/v2`;
    const before = await call('getPayment', 'GET', `/payments/${paymentId}`, owner.principal);
    const version = (before.data as { version: number }).version;
    const scope_version_id = await scopeSeenFor(a(), paymentId);
    const withAmount = await call('authorizePaymentV2', 'POST', path, owner.principal, {
      expected_version: version,
      scope_version_id,
      payment_method_reference: 'pm_test_1',
      amount: usd(1),
    });
    expect(withAmount.status).toBe(400);
    expect(withAmount.code).toBe('COMMERCE_REQUEST_INVALID');
    const stale = await call(
      'authorizePaymentV2',
      'POST',
      path,
      sessionAs(owner.principal, 'stale'),
      {
        expected_version: version,
        scope_version_id,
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
    const body = {
      expected_version: version,
      scope_version_id,
      payment_method_reference: 'pm_test_1',
    };
    // what was seen is never left out, and another scope than the approved one holds nothing (G-COM-005-33)
    const unseen = { expected_version: version, payment_method_reference: 'pm_test_1' };
    const notSaid = await call('authorizePaymentV2', 'POST', path, owner.principal, unseen);
    expect([notSaid.status, notSaid.code]).toEqual([400, 'COMMERCE_REQUEST_INVALID']);
    const other = await call('authorizePaymentV2', 'POST', path, owner.principal, {
      ...body,
      scope_version_id: randomUUID(),
    });
    expect([other.status, other.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(fake.scripts.authorize.callCount).toBe(0);
    const asked = await call('authorizePaymentV2', 'POST', path, owner.principal, body, key);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(payment(asked).state).toBe('AUTHORIZATION_PENDING');
    const authorized = await settled(paymentId, 'AUTHORIZED');
    expect(fake.scripts.authorize.callCount).toBe(1);
    expect(fake.sentInputs('authorize')[0]).toMatchObject({ amount: money(12_550n, 'USD') });
    // the same key replays the stored answer and calls nothing
    const replay = await call('authorizePaymentV2', 'POST', path, owner.principal, body, key);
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
    // FIX-COM-004 Part 1 (D-3, D-4): the real outbox took each event, validated against its
    // registered schema, in the transaction of its change: the payer's creation, then the hold
    // applied after the commit by the registered provider-answer actor
    const events = (await sql(
      `SELECT event_type, actor_type, actor_id::text AS actor_id, payload_json AS payload
         FROM platform.outbox_events WHERE aggregate_id = $1 ORDER BY recorded_at, event_type`,
      [paymentId],
    )) as { event_type: string; actor_type: string; actor_id: string; payload: unknown }[];
    expect(events.map((e) => [e.event_type, e.actor_type, e.actor_id])).toEqual([
      ['fixora.commerce.payment_created', 'user', owner.userId],
      ['fixora.commerce.payment_authorized', 'system', 'b2a30da1-30d7-4ba0-bdf2-5978b6237203'],
    ]);
    expect(JSON.stringify(events)).not.toMatch(/pi_1|pm_test_1|cus_fixture/);
  });

  test('a household member, the technician, another company administrator and a stranger answer like the Authorizer deny on every payment route', async () => {
    const deny = answer(await call('getPayment', 'GET', `/payments/${paymentId}`, stranger));
    expect(deny.status).toBe(403);
    for (const who of [member.principal, company.tech.principal, other.admin.principal]) {
      expect(answer(await call('getPayment', 'GET', `/payments/${paymentId}`, who))).toEqual(deny);
      expect(
        answer(
          await call(
            'adjustAuthorizationV2',
            'POST',
            `/payments/${paymentId}/adjust-authorization/v2`,
            who,
            { expected_version: 1, scope_version_id: randomUUID() },
          ),
        ),
      ).toEqual(deny);
    }
    // an unknown payment exists for nobody
    expect(
      answer(await call('getPayment', 'GET', `/payments/${randomUUID()}`, owner.principal)),
    ).toEqual(deny);
  });

  test('capturePaymentV2: staff only; with no active fee policy it is refused and nothing is asked (OD-W6-05)', async () => {
    const path = `/manage/payments/${paymentId}/capture/v2`;
    const before = await call('getPayment', 'GET', `/payments/${paymentId}`, owner.principal);
    const version = (before.data as { version: number }).version;
    const homeownerTry = await call('capturePaymentV2', 'POST', path, owner.principal, {
      expected_version: version,
      reason: 'the work is done',
    });
    // the staff rules (two factors, staff session age) or the Authorizer refuse a homeowner
    expect([401, 403]).toContain(homeownerTry.status);
    const refused = await call('capturePaymentV2', 'POST', path, staff.principal, {
      expected_version: version,
      reason: 'the work is done',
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

  test('FIX-COM-002 Part 2: resolveReconciliationItem is staff only; an unknown item is 404 and nothing is written', async () => {
    const path = `/manage/payments/${paymentId}/reconciliation-items/${randomUUID()}/resolve`;
    const unknown = await call('resolveReconciliationItem', 'POST', path, staff.principal, {
      expected_version: 1,
      reason: 'test',
    });
    expect(unknown.status).toBe(404);
    expect(unknown.code).toBe('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND');
    const noReason = await call('resolveReconciliationItem', 'POST', path, staff.principal, {
      expected_version: 1,
    });
    expect(noReason.status).toBe(400);
    for (const who of [owner.principal, company.tech.principal]) {
      const refused = await call('resolveReconciliationItem', 'POST', path, who, {
        expected_version: 1,
        reason: 'test',
      });
      expect(refused.status).toBeGreaterThanOrEqual(401);
      expect(refused.status).toBeLessThanOrEqual(403);
    }
  });

  test('G-COM-004-9: resolveUnmatchedReconciliationItem is staff only and needs a version and a reason; an unknown item is 404', async () => {
    const path = `/manage/reconciliation-items/${randomUUID()}/resolve`;
    const ask = (who: typeof staff.principal, body: Record<string, unknown>) =>
      call('resolveUnmatchedReconciliationItem', 'POST', path, who, body);
    const unknown = await ask(staff.principal, { expected_version: 1, reason: 'test' });
    expect([unknown.status, unknown.code]).toEqual([404, 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND']);
    for (const body of [
      { expected_version: 1 },
      { reason: 'test' },
      { expected_version: 1, reason: 'test', payment_id: paymentId },
    ]) {
      expect((await ask(staff.principal, body)).status, JSON.stringify(body)).toBe(400);
    }
    for (const who of [owner.principal, company.tech.principal]) {
      const refused = await ask(who, { expected_version: 1, reason: 'test' });
      expect(refused.status).toBeGreaterThanOrEqual(401);
      expect(refused.status).toBeLessThanOrEqual(403);
    }
  });

  test('FIX-COM-005 box 4: two staff members end an alert about money; one who is no longer staff voids the statement', async () => {
    const itemId = randomUUID();
    await sql(
      `INSERT INTO commerce.reconciliation_items (id, kind, difference_minor, currency, detected_at)
       VALUES ($1, 'UNMATCHED_CAPTURE', 0, 'USD', now() - interval '1 minute')`,
      [itemId],
    );
    const base = `/manage/reconciliation-items/${itemId}`;
    const ask = (who: Person, body: Record<string, unknown>) =>
      call('settleReconciliationItemOutside', 'POST', `${base}/settle-outside`, who.principal, {
        expected_version: 1,
        reason: 'looked at the provider',
        ...body,
      });
    const reasonOf = (response: { body: unknown }) =>
      (response.body as { error?: { details?: { reason?: string } } }).error?.details?.reason;
    const listed = async () => {
      const read = await call(
        'listReconciliationItems',
        'GET',
        '/manage/reconciliation-items?status=OPEN',
        staff.principal,
      );
      return (read.data.items as { id: string }[]).find((item) => item.id === itemId);
    };
    const alone = await call(
      'resolveUnmatchedReconciliationItem',
      'POST',
      `${base}/resolve`,
      staff.principal,
      { expected_version: 1, reason: 'looked at it' },
    );
    expect([alone.status, reasonOf(alone)]).toEqual([409, 'OUTSIDE_NEEDS_TWO']);

    const former = await world.staffUser();
    const state = { action: 'STATE', finding: 'FOR_ANOTHER_PURPOSE' };
    for (const body of [
      { ...state, finding: 'LOSS_ACCEPTED' },
      { action: 'CONFIRM' },
      { ...state, note: 'more' },
      { ...state, reason: undefined },
    ]) {
      expect((await ask(former, body)).status, JSON.stringify(body)).toBe(400);
    }
    const first = await ask(former, state);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const statementOf = (response: { data: Record<string, unknown> }) =>
      (response.data.reconciliation_item as { statement: { id: string } }).statement.id;
    expect(await listed()).toMatchObject({
      waits_for_second_person: true,
      outside: { statement: { finding: 'FOR_ANOTHER_PURPOSE', stands: true } },
    });
    // the role is taken away: what that person stated does not count any more
    await sql(`UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1`, [
      former.userId,
    ]);
    expect(await listed()).toMatchObject({ outside: { statement: { stands: false } } });
    const confirm = (who: Person, id: string) => ask(who, { action: 'CONFIRM', statement_id: id });
    expect(reasonOf(await confirm(staff, statementOf(first)))).toBe('STATEMENT_VOID');

    const second = await ask(staff, state);
    expect(reasonOf(await confirm(staff, statementOf(second)))).toBe('SECOND_PERSON_NEEDED');
    const done = await confirm(await world.staffUser(), statementOf(second));
    expect(done.data).toMatchObject({
      reconciliation_item: { id: itemId, status: 'RESOLVED', statement: null },
    });
    expect(await listed()).toBeUndefined();
  });

  test('review round 2, D: the first attempt outlives its deadline after committing its intent; the replay with the same key makes exactly one provider call', async () => {
    const secondWorkOrder = await pricedWorkOrder(2);
    const made = await call(
      'createPayment',
      'POST',
      `/work-orders/${secondWorkOrder}/payments`,
      owner.principal,
    );
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const second = payment(made);
    const before = fake.scripts.authorize.callCount;
    fake.scripts.authorize.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'pi_2',
        amount: money(12_550n, 'USD'),
        occurredAt: new Date(),
      }),
    );
    // hold the intent's insert past the request deadline: the transaction still commits later, but
    // the after-commit call never runs (the pipeline drops it with the timed-out answer)
    let armed = true;
    a().faults.onStatement(async (text) => {
      if (armed && text.includes('INSERT INTO commerce.provider_call_intents')) {
        armed = false;
        await new Promise((resolve) => setTimeout(resolve, 9_000));
      }
    });
    const key = randomUUID();
    const body = {
      expected_version: second.version,
      scope_version_id: await scopeSeenFor(a(), second.id),
      payment_method_reference: 'pm_test_2',
    };
    try {
      const first = await call(
        'authorizePaymentV2',
        'POST',
        `/payments/${second.id}/authorize/v2`,
        owner.principal,
        body,
        key,
      );
      expect(first.status).toBe(503);
      expect(first.code).toBe('API_REQUEST_TIMEOUT');
      // the late transaction commits its intent; nothing calls the provider
      let intents: unknown[] = [];
      for (let attempt = 0; attempt < 60 && intents.length === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        intents = await sql(
          'SELECT operation_id FROM commerce.provider_call_intents WHERE payment_id = $1',
          [second.id],
        );
      }
      expect(intents).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(fake.scripts.authorize.callCount).toBe(before);
    } finally {
      a().faults.onStatement(undefined);
    }
    const replay = await call(
      'authorizePaymentV2',
      'POST',
      `/payments/${second.id}/authorize/v2`,
      owner.principal,
      body,
      key,
    );
    expect(replay.status).toBe(202);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    await settled(second.id, 'AUTHORIZED');
    expect(fake.scripts.authorize.callCount).toBe(before + 1);
    // a further replay after the completed advance calls nothing
    await call(
      'authorizePaymentV2',
      'POST',
      `/payments/${second.id}/authorize/v2`,
      owner.principal,
      body,
      key,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fake.scripts.authorize.callCount).toBe(before + 1);
  }, 60_000);

  // ---- with test policy versions (so after every test that proves the refusal without one) --------
  const staffPayment = async (id: string) =>
    (await call('getPaymentAsStaff', 'GET', `/manage/payments/${id}`, staff.principal)).data as {
      state: string;
      version: number;
      refunds: { state: string }[];
    };
  const staffPayout = async (id: string) =>
    (await call('getPayoutAsStaff', 'GET', `/manage/payouts/${id}`, staff.principal)).data as {
      state: string;
      version: number;
    };
  /** The provider call runs after the response: poll until the staff read shows its outcome. */
  const inState = (read: () => Promise<{ state: string }>, state: string) =>
    expect.poll(async () => (await read()).state, { timeout: 10_000 }).toBe(state);
  interface ProviderAnswer {
    readonly status: 'SUCCEEDED' | 'DECLINED';
    readonly providerReference: string;
    readonly amount: Money | null;
    readonly occurredAt: Date;
  }
  const confirmed = (reference: string, amount = 12_550n): ProviderAnswer => ({
    status: 'SUCCEEDED',
    providerReference: reference,
    amount: money(amount, 'USD'),
    occurredAt: new Date(),
  });
  let policiesActive = false;
  /** Made by the tests below, for the ones about a held lock. */
  let refundable = '';
  let ready = { payoutId: '' };
  async function activateTestPolicies(): Promise<void> {
    if (policiesActive) return;
    policiesActive = true;
    await activatePolicyVersion(a(), 'commerce.platform-fee', { feeRateBps: 1_000 });
    await activatePolicyVersion(a(), 'commerce.refund', { staffRefundsAllowed: true });
    await activatePolicyVersion(a(), 'commerce.payout-release', {
      requireCustomerSignoff: false,
      reviewPeriodSeconds: 0,
    });
  }
  /** A payment of a new work order; the payer's customer reference is recorded if it is not yet. */
  async function newPayment(day: number): Promise<{ workOrderId: string; id: string }> {
    const order = await pricedWorkOrder(day);
    await sql(
      `INSERT INTO commerce.customer_payment_profile_references (payer_user_id, provider, payee_organization_id, provider_customer_reference)
       SELECT $1, $2, $3, 'acct_fixture/cus_fixture'
        WHERE NOT EXISTS (SELECT 1 FROM commerce.customer_payment_profile_references
                           WHERE payer_user_id = $1 AND provider = $2 AND payee_organization_id = $3)`,
      [owner.userId, fake.providers.provider, company.id],
    );
    const made = await call(
      'createPayment',
      'POST',
      `/work-orders/${order}/payments`,
      owner.principal,
    );
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return { workOrderId: order, id: payment(made).id };
  }
  async function hold(id: string, reference: string) {
    fake.scripts.authorize.script(succeed(confirmed(reference)));
    const { version } = await staffPayment(id);
    return call('authorizePaymentV2', 'POST', `/payments/${id}/authorize/v2`, owner.principal, {
      expected_version: version,
      scope_version_id: await scopeSeenFor(a(), id),
      payment_method_reference: 'pm_test_1',
    });
  }

  /**
   * One ask and its replays with one key. The ask answers 202 and the provider is called once; the
   * same key and body then answer the same data, marked as replayed, and call nothing, both while
   * the provider's answer is still out and after it was applied.
   */
  async function askedOnce(input: {
    readonly method: 'capture' | 'refund' | 'createPayout';
    readonly operationId: string;
    readonly path: string;
    readonly body: Readonly<Record<string, unknown>>;
    readonly answer: ProviderAnswer;
    readonly applied: () => Promise<void>;
  }): Promise<void> {
    const script = fake.scripts[input.method];
    const before = script.callCount;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // the provider's answer is a promise, so the call stays open until the test releases it
    script.script(succeed(held.then(() => input.answer)));
    const key = randomUUID();
    const ask = () => call(input.operationId, 'POST', input.path, staff.principal, input.body, key);
    try {
      const first = await ask();
      expect(first.status, JSON.stringify(first.body)).toBe(202);
      expect(first.headers.get('idempotency-replayed')).not.toBe('true');
      await expect.poll(() => script.callCount).toBe(before + 1);
      const replayed = async () => {
        const again = await ask();
        expect(again.status, JSON.stringify(again.body)).toBe(202);
        expect(again.headers.get('idempotency-replayed')).toBe('true');
        expect(again.data).toEqual(first.data);
        // the replay's own step runs after its answer
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(script.callCount, input.operationId).toBe(before + 1);
      };
      await replayed();
      release();
      await input.applied();
      await replayed();
      await input.applied();
    } finally {
      release();
    }
  }

  test('capture, refund, release and retry: the same key replayed over HTTP answers the same and calls the provider once', async () => {
    await activateTestPolicies();
    const reason = 'the work is done';

    // capture, then a refund of part of it
    const refunded = await newPayment(3);
    expect((await hold(refunded.id, 'pi_3')).status).toBe(202);
    await inState(() => staffPayment(refunded.id), 'AUTHORIZED');
    await askedOnce({
      method: 'capture',
      operationId: 'capturePaymentV2',
      path: `/manage/payments/${refunded.id}/capture/v2`,
      body: { expected_version: (await staffPayment(refunded.id)).version, reason },
      answer: confirmed('pi_3'),
      applied: () => inState(() => staffPayment(refunded.id), 'CAPTURED'),
    });
    await askedOnce({
      method: 'refund',
      operationId: 'refundPayment',
      path: `/manage/payments/${refunded.id}/refunds`,
      body: {
        expected_version: (await staffPayment(refunded.id)).version,
        amount: usd(500),
        reason,
      },
      answer: confirmed('re_3', 500n),
      applied: () => inState(() => staffPayment(refunded.id), 'PARTIALLY_REFUNDED'),
    });
    expect((await staffPayment(refunded.id)).refunds).toHaveLength(1);
    refundable = refunded.id;

    // a payout: released, declined by the provider, then sent again by a person
    const paid = await newPayment(4);
    expect((await hold(paid.id, 'pi_4')).status).toBe(202);
    await inState(() => staffPayment(paid.id), 'AUTHORIZED');
    fake.scripts.capture.script(succeed(confirmed('pi_4')));
    const captured = await call(
      'capturePaymentV2',
      'POST',
      `/manage/payments/${paid.id}/capture/v2`,
      staff.principal,
      { expected_version: (await staffPayment(paid.id)).version, reason },
    );
    expect(captured.status, JSON.stringify(captured.body)).toBe(202);
    await inState(() => staffPayment(paid.id), 'CAPTURED');
    // the job reads the fee of both captures
    for (const reference of ['pi_3', 'pi_4']) {
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'CAPTURE',
          status: 'SUCCEEDED',
          providerReference: reference,
          amount: money(12_550n, 'USD'),
          occurredAt: new Date(),
          processingFee: money(300n, 'USD'),
        }),
      );
    }
    const payoutId = await createPayoutOf(a(), {
      paymentId: paid.id,
      workOrderId: paid.workOrderId,
    });
    const evaluated = await call(
      'evaluatePayoutEligibility',
      'POST',
      `/manage/payouts/${payoutId}/evaluate`,
      staff.principal,
      { expected_version: (await staffPayout(payoutId)).version },
    );
    expect(evaluated.status, JSON.stringify(evaluated.body)).toBe(200);
    expect(await staffPayout(payoutId)).toMatchObject({ state: 'HOLD' });
    await askedOnce({
      method: 'createPayout',
      operationId: 'releasePayout',
      path: `/manage/payouts/${payoutId}/release`,
      body: { expected_version: (await staffPayout(payoutId)).version, reason },
      answer: {
        status: 'DECLINED',
        providerReference: 'po_4',
        amount: null,
        occurredAt: new Date(),
      },
      applied: () => inState(() => staffPayout(payoutId), 'FAILED'),
    });
    await askedOnce({
      method: 'createPayout',
      operationId: 'retryFailedPayout',
      path: `/manage/payouts/${payoutId}/retry`,
      body: { expected_version: (await staffPayout(payoutId)).version, reason },
      answer: confirmed('po_4_again', 10_995n),
      applied: () => inState(() => staffPayout(payoutId), 'RELEASED'),
    });
    // two requests for this payout, the release's and the retry's, however often each was asked
    expect(
      await sql('SELECT operation_id FROM commerce.payout_release_intents WHERE payout_id = $1', [
        payoutId,
      ]),
    ).toHaveLength(2);
  }, 120_000);

  test('the approved price is read on the decision pool, never on a connection of the request pool: a hold and a capture finish with one request connection left', async () => {
    await activateTestPolicies();
    const { id } = await newPayment(5);
    const statements: string[] = [];
    a().faults.onStatement((text) => {
      statements.push(text);
      return Promise.resolve();
    });
    // every connection of the request pool but the one the request's own transaction needs
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken = 0;
    const holders = Array.from({ length: REQUEST_POOL_SETTINGS.max - 1 }, () =>
      a().database.transaction(async () => {
        taken += 1;
        await held;
      }),
    );
    try {
      await expect.poll(() => taken).toBe(REQUEST_POOL_SETTINGS.max - 1);
      const asked = await hold(id, 'pi_5');
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      await inState(() => staffPayment(id), 'AUTHORIZED');
      fake.scripts.capture.script(succeed(confirmed('pi_5')));
      const captured = await call(
        'capturePaymentV2',
        'POST',
        `/manage/payments/${id}/capture/v2`,
        staff.principal,
        { expected_version: (await staffPayment(id)).version, reason: 'the work is done' },
      );
      expect(captured.status, JSON.stringify(captured.body)).toBe(202);
      await inState(() => staffPayment(id), 'CAPTURED');
    } finally {
      release();
      await Promise.all(holders);
      a().faults.onStatement(undefined);
    }
    // the price was used, and no statement of the request pool read Service Execution's tables
    expect(fake.sentInputs('authorize').at(-1)).toMatchObject({ amount: money(12_550n, 'USD') });
    expect(fake.sentInputs('capture').at(-1)).toMatchObject({ amount: money(12_550n, 'USD') });
    expect(statements.some((text) => text.includes('commerce.payments'))).toBe(true);
    expect(statements.filter((text) => /\bservice\./.test(text))).toEqual([]);
  }, 60_000);

  // FIX-COM-005: the Commerce suites stand in for the other domains; these three run on the real ones
  test('an approved scope change raises the hold to the new price, and a declined charge is taken at the second try, with the real Service Execution and Trust & Risk', async () => {
    await activateTestPolicies();
    const { workOrderId: order, id } = await newPayment(6);
    expect((await hold(id, 'pi_6')).status).toBe(202);
    await inState(() => staffPayment(id), 'AUTHORIZED');

    // the work starts, the technician proposes a change with a new price and the homeowner approves
    const base = `/technician/work-orders/${order}`;
    const scope = await call(
      'getCurrentScope',
      'GET',
      `/work-orders/${order}/scope`,
      owner.principal,
    );
    const started = await call('startWork', 'POST', `${base}/start`, company.tech.principal, {
      expected_version: (scope.data as { work_order_version: number }).work_order_version,
    });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const proposed = await call(
      'requestScopeChangeV2',
      'POST',
      `${base}/scope-changes/v2`,
      company.tech.principal,
      {
        expected_version: (started.data as { work_order: { version: number } }).work_order.version,
        work_description: 'Clear the line and replace the trap.',
        price: { total: usd(15_000), lines: [{ kind: 'LABOR', amount: usd(15_000) }] },
      },
    );
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const raise = async (card = {}) =>
      call(
        'adjustAuthorizationV2',
        'POST',
        `/payments/${id}/adjust-authorization/v2`,
        owner.principal,
        {
          expected_version: (await staffPayment(id)).version,
          scope_version_id: await scopeSeenFor(a(), id),
          ...card,
        },
      );
    // proposed and not approved: the real read says so, and the hold is not raised
    const early = await raise();
    expect(early.status).toBe(409);
    expect(early.code).toBe('COMMERCE_APPROVED_PRICE_UNAVAILABLE');
    expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
    const change = (
      (
        await call(
          'getCustomerApprovalStatus',
          'GET',
          `/work-orders/${order}/approval-status`,
          owner.principal,
        )
      ).data as {
        pending: { scope_change_id: string; version: number; proposed_scope_version_id: string };
      }
    ).pending;
    const approved = await call(
      'approveScopeChange',
      'POST',
      `/work-orders/${order}/scope-changes/${change.scope_change_id}/approve`,
      owner.principal,
      {
        expected_version: change.version,
        proposed_scope_version_id: change.proposed_scope_version_id,
      },
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    // G-HO-013-H5-1: with another card it is a new hold; declined, the earlier one stays and staff are told
    fake.scripts.replaceAuthorization.script(
      succeed({
        status: 'DECLINED',
        providerReference: 'pi_6b',
        amount: null,
        occurredAt: new Date(),
      } satisfies ProviderAnswer),
    );
    const other = await raise({ payment_method_reference: 'pm_other' });
    expect(other.status, JSON.stringify(other.body)).toBe(202);
    await expect.poll(() => fake.scripts.replaceAuthorization.callCount).toBe(1);
    expect(fake.sentInputs('replaceAuthorization')).toMatchObject([
      { paymentMethodReference: 'pm_other', replacedAuthorizationReference: 'pi_6' },
    ]);
    const standing = async () =>
      (
        (
          await call(
            'getPaymentStatus',
            'GET',
            `/work-orders/${order}/payment-status`,
            owner.principal,
          )
        ).data as { payment: { hold_raise: string; hold_replacement: unknown } }
      ).payment;
    // this provider raises a hold on the card it is on, so that is what is offered next
    await expect.poll(standing).toMatchObject({ hold_raise: 'NOT_RAISED', hold_replacement: null });
    fake.scripts.adjustAuthorization.script(succeed(confirmed('pi_6', 15_000n)));
    const raised = await raise();
    expect(raised.status, JSON.stringify(raised.body)).toBe(202);
    await expect.poll(() => fake.scripts.adjustAuthorization.callCount).toBe(1);
    expect(fake.sentInputs('adjustAuthorization')).toMatchObject([
      { amount: money(15_000n, 'USD') },
    ]);
    await expect
      .poll(() =>
        sql(
          'SELECT amount_minor::text AS held FROM commerce.payment_authorizations WHERE payment_id = $1 ORDER BY sequence_number',
          [id],
        ),
      )
      .toEqual([{ held: '12550' }, { held: '15000' }]);

    // the charge of the new price is declined; a person tries it again and it is taken
    const reason = 'the work is done';
    fake.scripts.capture.script(
      succeed({
        status: 'DECLINED',
        providerReference: 'pi_6',
        amount: null,
        occurredAt: new Date(),
      } satisfies ProviderAnswer),
    );
    const charge = async (operationId: string, path: string) =>
      call(operationId, 'POST', `/manage/payments/${id}/${path}`, staff.principal, {
        expected_version: (await staffPayment(id)).version,
        reason,
      });
    const first = await charge('capturePaymentV2', 'capture/v2');
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const items = async () =>
      (
        (await call('getPaymentAsStaff', 'GET', `/manage/payments/${id}`, staff.principal))
          .data as {
          reconciliation_items: { kind: string; status: string }[];
        }
      ).reconciliation_items.map((item) => `${item.kind}:${item.status}`);
    // the first is about the other card
    await expect.poll(items).toEqual(['PROVIDER_DECLINED:OPEN', 'PROVIDER_DECLINED:OPEN']);
    fake.scripts.capture.script(succeed(confirmed('pi_6', 15_000n)));
    const second = await charge('retryDeclinedCapture', 'capture/retry');
    expect(second.status, JSON.stringify(second.body)).toBe(202);
    await inState(() => staffPayment(id), 'CAPTURED');
    // charged in full: neither item is about anything that is still owed
    expect(await items()).toEqual(['PROVIDER_DECLINED:RESOLVED', 'PROVIDER_DECLINED:RESOLVED']);
    expect(fake.sentInputs('capture').at(-1)).toMatchObject({ amount: money(15_000n, 'USD') });
  }, 60_000);

  test('a real Trust & Risk block on the company stops its payout, at the evaluation and at the release', async () => {
    await activateTestPolicies();
    const paid = await newPayment(7);
    expect((await hold(paid.id, 'pi_7')).status).toBe(202);
    await inState(() => staffPayment(paid.id), 'AUTHORIZED');
    fake.scripts.capture.script(succeed(confirmed('pi_7')));
    await call(
      'capturePaymentV2',
      'POST',
      `/manage/payments/${paid.id}/capture/v2`,
      staff.principal,
      { expected_version: (await staffPayment(paid.id)).version, reason: 'the work is done' },
    );
    await inState(() => staffPayment(paid.id), 'CAPTURED');
    // the job reads the fee of every capture that has no payout yet, whatever was captured before
    fake.scripts.getPaymentStatus.script(
      ...Array.from({ length: 8 }, () =>
        succeed({
          found: true,
          subject: 'CAPTURE',
          status: 'SUCCEEDED',
          providerReference: 'pi_7',
          amount: money(12_550n, 'USD'),
          occurredAt: new Date(),
          processingFee: money(300n, 'USD'),
        }),
      ),
    );
    const payoutId = await createPayoutOf(a(), {
      paymentId: paid.id,
      workOrderId: paid.workOrderId,
    });
    const actor = { type: 'user' as const, id: staff.userId };
    const risk = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        a().database.transaction(work),
      );
    const block = () =>
      risk((tx) =>
        a().risk.commands.createEligibilityBlock(tx, {
          subject: { type: 'contractor', id: company.id },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          reason: 'blocked by staff for this test',
          operationId: randomUUID(),
          actor,
        }),
      );
    const act = async (step: 'evaluate' | 'release') =>
      call(
        step === 'evaluate' ? 'evaluatePayoutEligibility' : 'releasePayout',
        'POST',
        `/manage/payouts/${payoutId}/${step}`,
        staff.principal,
        {
          expected_version: (await staffPayout(payoutId)).version,
          ...(step === 'release' ? { reason: 'the work is done' } : {}),
        },
      );
    const sent = fake.scripts.createPayout.callCount;

    // G-COM-005-62, LL-9: a read that waits for a lock too long is "not known", never "no block"
    const release = await holdLock(
      a().database,
      'LOCK TABLE risk.eligibility_blocks IN ACCESS EXCLUSIVE MODE',
    );
    try {
      const unread = await act('evaluate');
      expect(unread.data, JSON.stringify(unread.body)).toMatchObject({
        eligibility: { eligible: false, reasons: ['RISK_HOLD_UNKNOWN'] },
      });
    } finally {
      await release();
    }

    const first = await block();
    const refused = await act('evaluate');
    expect(refused.status, JSON.stringify(refused.body)).toBe(200);
    expect(refused.data).toMatchObject({
      eligibility: { eligible: false, reasons: ['RISK_HOLD_ACTIVE'] },
    });
    expect(await staffPayout(payoutId)).toMatchObject({ state: 'NOT_ELIGIBLE' });
    await risk((tx) =>
      a().risk.commands.clearEligibilityBlock(tx, {
        blockId: first.block.id,
        reasonCode: 'MANUAL_STAFF_CLEAR',
        operationId: randomUUID(),
        actor,
      }),
    );
    expect((await act('evaluate')).status).toBe(200);
    expect(await staffPayout(payoutId)).toMatchObject({ state: 'HOLD' });

    const second = await block();
    const stopped = await act('release');
    expect(stopped.status).toBe(409);
    expect(stopped.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
    expect(await staffPayout(payoutId)).toMatchObject({ state: 'HOLD' });
    expect(fake.scripts.createPayout.callCount).toBe(sent);
    await risk((tx) =>
      a().risk.commands.clearEligibilityBlock(tx, {
        blockId: second.block.id,
        reasonCode: 'MANUAL_STAFF_CLEAR',
        operationId: randomUUID(),
        actor,
      }),
    );
    ready = { payoutId };
  }, 60_000);

  describe('G-COM-005-62: a step behind a lock that somebody else holds', () => {
    const ENDED = { status: 503, code: 'DATABASE_SERIALIZATION_FAILURE', retryable: true };
    const ended = (response: CallResult) => ({
      status: response.status,
      code: response.code,
      retryable: (response.body as { error?: { retryable?: unknown } }).error?.retryable,
    });
    const heldRow = (table: 'payments' | 'payouts') =>
      `SELECT 1 FROM commerce.${table} WHERE id = $1 FOR UPDATE`;
    const payoutRequests = () =>
      sql('SELECT operation_id FROM commerce.payout_release_intents WHERE payout_id = $1', [
        ready.payoutId,
      ]);
    /** Once with the lock held, then with the same key and body when it is free. */
    async function askedAgain(
      ask: () => Promise<CallResult>,
      lock: readonly [string, readonly string[]],
      whileHeld: (first: CallResult) => Promise<void>,
    ): Promise<void> {
      const release = await holdLock(a().database, ...lock);
      try {
        await whileHeld(await ask());
      } finally {
        await release();
      }
      const again = await ask();
      expect(again.status, JSON.stringify(again.body)).toBe(202);
      expect(again.headers.get('idempotency-replayed')).not.toBe('true');
    }

    test('a refund ends after three seconds with "try again"; nothing is written or sent, and the same key does it once afterwards', async () => {
      const id = refundable;
      const { version, refunds } = await staffPayment(id);
      const before = fake.scripts.refund.callCount;
      const key = randomUUID();
      const body = { expected_version: version, amount: usd(300), reason: 'a second part' };
      fake.scripts.refund.script(succeed(confirmed('re_held', 300n)));
      await askedAgain(
        () =>
          call(
            'refundPayment',
            'POST',
            `/manage/payments/${id}/refunds`,
            staff.principal,
            body,
            key,
          ),
        [heldRow('payments'), [id]],
        async (first) => {
          expect(ended(first)).toEqual(ENDED);
          expect((await staffPayment(id)).refunds).toHaveLength(refunds.length);
          expect(fake.scripts.refund.callCount).toBe(before);
        },
      );
      await expect.poll(() => fake.scripts.refund.callCount, { timeout: 10_000 }).toBe(before + 1);
      expect((await staffPayment(id)).refunds).toHaveLength(refunds.length + 1);
    }, 60_000);

    // LL-9: whatever the release asks on the decision pool, a late answer is neither a yes nor a no that stays
    test.each([
      ['the blocks of the company', 'risk.eligibility_blocks'],
      ['the claims of the job', 'risk.claims'],
      ['the rule for a release', 'risk.policy_versions'],
    ])(
      'a release that cannot read %s in time sends nothing and records nothing',
      async (_, table) => {
        const sent = fake.scripts.createPayout.callCount;
        const requests = (await payoutRequests()).length;
        const before = await staffPayout(ready.payoutId);
        const release = await holdLock(
          a().database,
          `LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`,
        );
        try {
          const refused = await call(
            'releasePayout',
            'POST',
            `/manage/payouts/${ready.payoutId}/release`,
            staff.principal,
            { expected_version: before.version, reason: 'the work is done' },
          );
          expect(refused.status, JSON.stringify(refused.body)).toBeGreaterThanOrEqual(400);
          expect(JSON.stringify(refused.body)).not.toMatch(/RISK_HOLD_ACTIVE|"CLAIM_OPEN"/);
        } finally {
          await release();
        }
        expect(await staffPayout(ready.payoutId)).toEqual(before);
        expect(await payoutRequests()).toHaveLength(requests);
        expect(fake.scripts.createPayout.callCount).toBe(sent);
      },
      60_000,
    );

    test('the same release behind a held payout ends with "try again", and the same key sends it once afterwards', async () => {
      const before = fake.scripts.createPayout.callCount;
      const { version } = await staffPayout(ready.payoutId);
      const key = randomUUID();
      fake.scripts.createPayout.script(succeed(confirmed('po_held', 10_995n)));
      await askedAgain(
        () =>
          call(
            'releasePayout',
            'POST',
            `/manage/payouts/${ready.payoutId}/release`,
            staff.principal,
            { expected_version: version, reason: 'the work is done' },
            key,
          ),
        [heldRow('payouts'), [ready.payoutId]],
        async (first) => {
          expect(ended(first)).toEqual(ENDED);
          expect(await payoutRequests()).toEqual([]);
          expect(fake.scripts.createPayout.callCount).toBe(before);
        },
      );
      await inState(() => staffPayout(ready.payoutId), 'RELEASED');
      expect(await payoutRequests()).toHaveLength(1);
      expect(fake.scripts.createPayout.callCount).toBe(before + 1);
    }, 60_000);
  });
});
