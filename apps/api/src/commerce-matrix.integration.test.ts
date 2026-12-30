import { randomUUID } from 'node:crypto';

import { composeCommerceApplication } from '@fixora/domain-commerce/application';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { money } from '@fixora/money';
import { PROVIDER_REJECTED } from '@fixora/platform-adapters';
import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createLogger } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  fail,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { createApiServer } from './http/server.js';
import { commerceRoutes } from './routes/commerce.js';
import { paymentWebhookRoutes } from './routes/payments-webhook.js';
import {
  activatePolicyVersion,
  createPayoutOf,
  scopeSeenFor,
} from './test-support/commerce-payouts.js';
import { stubCommerceRoutes } from './test-support/domains.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { keptKeyShapes } from './test-support/kept-secrets.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-COM-005 Part 1 (plan D-1 to D-7, D-11, D-12; section 3): every Commerce route against every
 * actor kind over the real HTTP pipeline, the real PostgreSQL, the real Customer & Identity
 * `Authorizer` with the migrated seeds, the real Service Execution, Fulfillment, Supply and Trust &
 * Risk reads, and the scripted payment provider. One row per route: 21, held by the inventory test
 * below. Every actor kind meets every
 * route: the row names who is ALLOWED and what an allowed call answers; every other kind is DENIED
 * (401 anonymous, the staff session codes on the staff rows, 401 `AUTH_RECENT_SIGN_IN_REQUIRED` for
 * a stale sign-in on a recent-sign-in row, otherwise the one non-participant answer) and no denial
 * writes anything. Within a row every 403 is one answer byte for byte; on the payer rows an unknown
 * payment or work order answers the same. The Commerce policies are declared with no active version
 * (as in every environment today), so capture and refund answer the specified refusal after
 * authorization passed. The payout rows come after those and each runs on a real payout: the first of
 * them activates test versions of the fee and the release rule, and Commerce's own consumer and job
 * create the payout, so an allowed call does its work and a member of the payee company is refused
 * for being one. The inventory test holds the rows equal to the route table.
 * Beyond the cross product: the OD-W6-08 fallback journey as the named person (D-11) and the secret
 * scan (D-12).
 */
type Kind =
  | 'anonymous'
  | 'stranger'
  | 'payer'
  | 'payerStale'
  | 'coOwner'
  | 'member'
  | 'otherHomeowner'
  | 'tech'
  | 'payeeAdmin'
  | 'otherAdmin'
  | 'opsAgent'
  | 'staff'
  | 'staffOneFactor'
  | 'staffTooOld'
  | 'staffStale'
  | 'staffPayeeMember';

const KINDS: readonly Kind[] = [
  'anonymous',
  'stranger',
  'payer',
  'payerStale',
  'coOwner',
  'member',
  'otherHomeowner',
  'tech',
  'payeeAdmin',
  'otherAdmin',
  'opsAgent',
  'staff',
  'staffOneFactor',
  'staffTooOld',
  'staffStale',
  'staffPayeeMember',
];
const STALE: ReadonlySet<Kind> = new Set(['payerStale', 'staffStale']);

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'too-old': {
    authenticatedAt: minutes(1),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
  // two factors, a 30-minute session, signed in 20 minutes ago: fine but for a recent-sign-in route
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(30),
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

type PayoutStage = 'PAYOUT_CREATED' | 'PAYOUT_HELD' | 'PAYOUT_FAILED' | 'PAYOUT_UNKNOWN';
type Stage = 'WORK_ORDER' | 'CREATED' | 'AUTHORIZED' | 'UNKNOWN' | PayoutStage;
const isPayoutStage = (stage: Stage): stage is PayoutStage => stage.startsWith('PAYOUT_');

interface Seed {
  readonly workOrderId: string;
  paymentId: string;
  version: number;
  /** The approved scope the payer sees; a hold names it (G-COM-005-33). */
  scopeVersionId: string;
  /** The provider call a person reconciles: the authorization's, or on a payout stage the release's. */
  operationId: string;
  /** Set on a payout stage only: the payment's real payout, in the state the stage names. */
  payoutId: string;
  payoutVersion: number;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly staff: boolean;
  readonly method: 'GET' | 'POST';
  /** A sign-in within 15 minutes (ADR-0014): the payer's money asks and every staff POST. */
  readonly recent: boolean;
  readonly stage: Stage;
  readonly path: (s: Seed) => string;
  readonly body?: (s: Seed) => unknown;
  readonly allow: {
    readonly who: readonly Kind[];
    readonly status: number;
    readonly code?: string;
  };
}

/** Status, the error block (no request ids) and the headers a caller can read the difference in. */
const answer = (r: CallResult) =>
  JSON.stringify([
    r.status,
    (r.body as { error?: unknown }).error,
    r.headers.get('content-type'),
    r.headers.get('cache-control'),
    r.headers.get('idempotency-replayed'),
  ]);

describe('FIX-COM-005 the Commerce authorization matrix (50 routes x 16 actor kinds)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const fake: ScriptedPaymentProvider = createScriptedPaymentProvider();
  let world: SupplyWorld;
  let people: Record<Kind, Person | undefined>;
  let company: Company;
  let technicianId = '';
  let ownerUserId = '';
  let propertyId = '';
  let day = 0;
  const executed = { allow: 0, deny: 0 };

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: SESSIONS,
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: { providers: fake.providers },
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    const other = await world.company();
    technicianId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, company.tech.userId],
    );
    const owner = await homeowner(a());
    ownerUserId = owner.userId;
    const coOwner = await world.user();
    const member = await world.user();
    for (const [who, role] of [
      [coOwner, 'owner'],
      [member, 'member'],
    ] as const) {
      await sql(
        'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
        [owner.householdId, who.userId, role],
      );
    }
    const otherHomeowner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    // the payer's customer reference on the payee's provider account (G-COM-002-1; ADR-0021 SC-2
    // A), recorded directly: PreparePaymentEntry reuses it, so its row asks for an entry only
    await sql(
      `INSERT INTO commerce.customer_payment_profile_references (payer_user_id, provider, payee_organization_id, provider_customer_reference)
       VALUES ($1, $2, $3, 'cus_fixture_matrix')`,
      [owner.userId, fake.providers.provider, company.id],
    );
    // the payee's account at the provider (seen active by onboarding), which a payout needs
    await sql(
      `INSERT INTO commerce.payee_provider_references (payee_organization_id, provider, provider_payee_reference, recorded_at)
       VALUES ($1, $2, 'acct_fixture_matrix', now())`,
      [company.id, fake.providers.provider],
    );
    const opsAgent = await world.user();
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent'",
      [opsAgent.userId],
    );
    // a staff member who also belongs to the payee company (OD-COM-002-03; FIX-COM-006 Maj4)
    const staffPayeeMember = await world.staffUser();
    await world.enroll(staffPayeeMember, company.id, 'technician');
    const staff = world.reviewer;
    const payer: Person = { principal: owner.principal, userId: owner.userId };
    people = {
      anonymous: undefined,
      stranger: await world.user(),
      payer,
      payerStale: { ...payer, principal: sessionAs(payer.principal, 'not-recent') },
      coOwner,
      member,
      otherHomeowner: { principal: otherHomeowner.principal, userId: otherHomeowner.userId },
      tech: company.tech,
      payeeAdmin: company.admin,
      otherAdmin: other.admin,
      opsAgent,
      staff,
      staffOneFactor: { ...staff, principal: sessionAs(staff.principal, 'one-factor') },
      staffTooOld: { ...staff, principal: sessionAs(staff.principal, 'too-old') },
      staffStale: { ...staff, principal: sessionAs(staff.principal, 'not-recent') },
      staffPayeeMember,
    };
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const person = (kind: Kind): Person => {
    const found = people[kind];
    if (found === undefined) throw new Error(`no ${kind}`);
    return found;
  };
  const post = (
    operationId: string,
    path: string,
    who: Principal | undefined,
    body: unknown = {},
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      ...(who === undefined ? {} : { principal: who }),
      key: randomUUID(),
      body,
    });
  const get = (operationId: string, path: string, who: Principal | undefined) =>
    a().call({
      operationId,
      method: 'GET',
      path: `/api/v1${path}`,
      ...(who === undefined ? {} : { principal: who }),
    });
  const staffView = async (paymentId: string) =>
    (await get('getPaymentAsStaff', `/manage/payments/${paymentId}`, person('staff').principal))
      .data as {
      state: string;
      version: number;
      intents: { operation_id: string; resolution: string | null; provider_answer: unknown }[];
      reconciliation_items: { id: string; kind: string; status: string; version: number }[];
    };
  async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    // the provider call runs after the response (request.afterCommit); poll its outcome
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const value = await read();
      if (done(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('the after-commit step never finished');
  }

  /** A request of the payer's property, assigned and on site, with its work order and priced scope. */
  async function pricedWorkOrder(): Promise<string> {
    day += 1;
    const requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, ownerUserId, propertyId, randomUUID()],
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
    const made = await post('createWorkOrder', '/manage/work-orders', person('staff').principal, {
      assignment_id: assignmentId,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const wo = (made.data as { work_order: { id: string; version: number } }).work_order;
    const base = `/technician/work-orders/${wo.id}`;
    const accepted = await post('acceptWorkOrder', `${base}/accept`, company.tech.principal, {
      expected_version: wo.version,
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);
    const version = (accepted.data as { work_order: { version: number } }).work_order.version;
    const confirmed = await post('confirmScope', `${base}/scope/confirm`, company.tech.principal, {
      expected_version: version,
      work_description: 'Clear the line.',
      price: PRICE,
    });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBeLessThan(300);
    return wo.id;
  }

  const forHold = (s: Seed) => ({
    expected_version: s.version,
    scope_version_id: s.scopeVersionId,
  });
  async function seed(stage: Stage): Promise<Seed> {
    const s: Seed = {
      workOrderId: await pricedWorkOrder(),
      paymentId: '',
      version: 0,
      scopeVersionId: '',
      operationId: '',
      payoutId: '',
      payoutVersion: 0,
    };
    if (stage === 'WORK_ORDER') return s;
    const made = await post(
      'createPayment',
      `/work-orders/${s.workOrderId}/payments`,
      person('payer').principal,
    );
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const payment = (made.data as { payment: { id: string; version: number } }).payment;
    s.paymentId = payment.id;
    s.version = payment.version;
    s.scopeVersionId = await scopeSeenFor(a(), s.paymentId);
    if (stage === 'CREATED') return s;
    fake.scripts.authorize.script(
      stage !== 'UNKNOWN'
        ? succeed({
            status: 'SUCCEEDED',
            providerReference: `pi_${randomUUID().slice(0, 8)}`,
            amount: money(12_550n, 'USD'),
            occurredAt: new Date(),
          })
        : // any thrown value that is not a provider failure is an unknown outcome (ADR-0019 PC-5)
          fail(new Error('the answer was lost')),
    );
    const asked = await post(
      'authorizePaymentV2',
      `/payments/${s.paymentId}/authorize/v2`,
      person('payer').principal,
      {
        ...forHold(s),
        payment_method_reference: 'pm_test_matrix',
      },
    );
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const settled = await until(
      () => staffView(s.paymentId),
      (view) =>
        stage !== 'UNKNOWN' ? view.state === 'AUTHORIZED' : view.reconciliation_items.length === 1,
    );
    s.version = settled.version;
    s.operationId = settled.intents[0]?.operation_id ?? '';
    if (isPayoutStage(stage)) await seedPayout(s, stage);
    return s;
  }

  let policiesActive = false;
  /** Test versions of the fee and the release rule. The rows that prove the refusal without a fee version run before. */
  async function activateTestPolicies(): Promise<void> {
    if (policiesActive) return;
    policiesActive = true;
    await activatePolicyVersion(a(), 'commerce.platform-fee', { feeRateBps: 1000 });
    await activatePolicyVersion(a(), 'commerce.payout-release', {
      requireCustomerSignoff: false,
      reviewPeriodSeconds: 0,
    });
  }

  const payoutView = async (payoutId: string) =>
    (await get('getPayoutAsStaff', `/manage/payouts/${payoutId}`, person('staff').principal))
      .data as {
      state: string;
      version: number;
      release_requests: { operation_id: string; reconciliation_item_id: string | null }[];
    };
  const payoutAnswer = (status: 'SUCCEEDED' | 'DECLINED') =>
    succeed({
      status,
      providerReference: `po_${randomUUID().slice(0, 8)}`,
      amount: status === 'SUCCEEDED' ? money(10_995n, 'USD') : null,
      occurredAt: new Date(),
    });

  /** The held payment captured, its payout made by Commerce's own job, and moved by staff over HTTP. */
  async function seedPayout(s: Seed, stage: PayoutStage): Promise<void> {
    await activateTestPolicies();
    const staff = person('staff').principal;
    const charge = `pi_${randomUUID().slice(0, 8)}`;
    const captured = {
      providerReference: charge,
      amount: money(12_550n, 'USD'),
      occurredAt: new Date(),
    };
    fake.scripts.capture.script(succeed({ status: 'SUCCEEDED', ...captured }));
    const asked = await post(
      'capturePaymentV2',
      `/manage/payments/${s.paymentId}/capture/v2`,
      staff,
      { expected_version: s.version, reason: 'the work is done' },
    );
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const payment = await until(
      () => staffView(s.paymentId),
      (view) => view.state === 'CAPTURED',
    );
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        ...captured,
        processingFee: money(300n, 'USD'),
      }),
    );
    s.payoutId = await createPayoutOf(a(), s);
    s.version = payment.version;
    const read = async () => {
      const view = await payoutView(s.payoutId);
      s.payoutVersion = view.version;
      return view;
    };
    expect((await read()).state).toBe('NOT_ELIGIBLE');
    if (stage === 'PAYOUT_CREATED') return;
    const evaluated = await post(
      'evaluatePayoutEligibility',
      `/manage/payouts/${s.payoutId}/evaluate`,
      staff,
      { expected_version: s.payoutVersion },
    );
    expect(evaluated.status, JSON.stringify(evaluated.body)).toBe(200);
    expect((await read()).state).toBe('HOLD');
    if (stage === 'PAYOUT_HELD') return;
    fake.scripts.createPayout.script(
      stage === 'PAYOUT_FAILED' ? payoutAnswer('DECLINED') : fail(new Error('the answer was lost')),
    );
    const released = await post('releasePayout', `/manage/payouts/${s.payoutId}/release`, staff, {
      expected_version: s.payoutVersion,
      reason: 'the work is done',
    });
    expect(released.status, JSON.stringify(released.body)).toBe(202);
    const settled = await until(read, (view) =>
      stage === 'PAYOUT_FAILED'
        ? view.state === 'FAILED'
        : typeof view.release_requests[0]?.reconciliation_item_id === 'string',
    );
    s.operationId = settled.release_requests[0]?.operation_id ?? '';
  }

  /** Everything a call on this fixture could have written (plan D-4). */
  async function fingerprint(s: Seed): Promise<string> {
    const payments = await sql<{ id: string }>(
      'SELECT id, state, version FROM commerce.payments WHERE work_order_id = $1 ORDER BY id',
      [s.workOrderId],
    );
    const ids = payments.map((p) => p.id);
    const children: unknown[] = [];
    for (const table of [
      'payment_authorizations',
      'payment_captures',
      'refunds',
      'platform_fees',
      'provider_call_intents',
      'reconciliation_items',
      // G-COM-002-1: the asks of the payer's customer reference
      'customer_reference_intents',
      // FIX-COM-005 Part 2b: disputes, and every provider event kept with the payment
      'disputes',
      'provider_events',
    ]) {
      children.push(
        await sql(`SELECT * FROM commerce.${table} WHERE payment_id = ANY($1::uuid[]) ORDER BY 1`, [
          ids as unknown as string,
        ]),
      );
    }
    // the payment's payouts and their release requests; their rows below are read by payout id too
    const payouts = await sql<{ id: string }>(
      'SELECT * FROM commerce.payouts WHERE payment_id = ANY($1::uuid[]) ORDER BY id',
      [ids as unknown as string],
    );
    const payoutIds = payouts.map((p) => p.id);
    const releases = await sql(
      'SELECT * FROM commerce.payout_release_intents WHERE payout_id = ANY($1::uuid[]) ORDER BY operation_id',
      [payoutIds as unknown as string],
    );
    const many = (text: string) => sql(text, [[...ids, ...payoutIds] as unknown as string]);
    return JSON.stringify({
      // plan D-4: the scripted provider's call count of every method (no denial may call it), but for the
      // question whether a company's account is active: it moves nothing, and it comes before the
      // transaction in which the command finds that this staff member belongs to the company (G-COM-002-7)
      providerCalls: Object.fromEntries(
        Object.entries(fake.scripts)
          .filter(([method]) => method !== 'getPayeeStatus')
          .map(([method, script]) => [method, script.callCount]),
      ),
      payments,
      children,
      payouts,
      releases,
      operations: await many(
        'SELECT aggregate_type, aggregate_id, operation_id FROM commerce.aggregate_operations WHERE aggregate_id::text = ANY($1::text[]) ORDER BY 1, 2, 3',
      ),
      audit: await many(
        'SELECT action, resource_id FROM platform.audit_events WHERE resource_id = ANY($1::text[]) ORDER BY occurred_at, audit_id',
      ),
      outbox: await many(
        'SELECT event_type, aggregate_id FROM platform.outbox_events WHERE aggregate_id::text = ANY($1::text[]) ORDER BY recorded_at, id',
      ),
    });
  }

  const versioned = (s: Seed) => ({ expected_version: s.version });
  const onPayout = (s: Seed) => ({ expected_version: s.payoutVersion });
  const STAFF_POWER: readonly Kind[] = ['staff', 'staffPayeeMember'];
  const ROWS: readonly Row[] = [
    // ---- the payer (the request's creator; OD-W6-18 option A), on the caller's own user --------
    {
      operationId: 'createPayment',
      permission: 'payment.create',
      staff: false,
      method: 'POST',
      recent: false,
      stage: 'WORK_ORDER',
      path: (s) => `/work-orders/${s.workOrderId}/payments`,
      allow: { who: ['payer', 'payerStale'], status: 201 },
    },
    {
      operationId: 'getPaymentStatus',
      permission: 'payment.read',
      staff: false,
      method: 'GET',
      recent: false,
      stage: 'CREATED',
      path: (s) => `/work-orders/${s.workOrderId}/payment-status`,
      allow: { who: ['payer', 'payerStale'], status: 200 },
    },
    {
      operationId: 'getPayment',
      permission: 'payment.read',
      staff: false,
      method: 'GET',
      recent: false,
      stage: 'CREATED',
      path: (s) => `/payments/${s.paymentId}`,
      allow: { who: ['payer', 'payerStale'], status: 200 },
    },
    {
      operationId: 'getRefund',
      permission: 'payment.read',
      staff: false,
      method: 'GET',
      recent: false,
      stage: 'CREATED',
      // no refund can exist without a refund policy version (OD-W6-06): the payer's own 404
      path: (s) => `/payments/${s.paymentId}/refunds/${randomUUID()}`,
      allow: { who: ['payer', 'payerStale'], status: 404, code: 'COMMERCE_REFUND_NOT_FOUND' },
    },
    {
      operationId: 'authorizePayment',
      permission: 'payment.authorize',
      staff: false,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: (s) => `/payments/${s.paymentId}/authorize`,
      body: (s) => ({ ...versioned(s), payment_method_reference: 'pm_test_matrix' }),
      // retired in place (G-COM-005-33): its body cannot say what the payer saw, so nothing is held
      allow: { who: ['payer'], status: 400, code: 'COMMERCE_REQUEST_INVALID' },
    },
    {
      operationId: 'authorizePaymentV2',
      permission: 'payment.authorize',
      staff: false,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: (s) => `/payments/${s.paymentId}/authorize/v2`,
      body: (s) => ({ ...forHold(s), payment_method_reference: 'pm_test_matrix' }),
      allow: { who: ['payer'], status: 202 },
    },
    {
      // G-COM-002-1 (plan D-6): card entry, on the authorize key, the payer with a recent sign-in
      operationId: 'preparePaymentEntry',
      permission: 'payment.authorize',
      staff: false,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: (s) => `/payments/${s.paymentId}/payment-entry`,
      allow: { who: ['payer'], status: 201 },
    },
    {
      operationId: 'adjustAuthorization',
      permission: 'payment.authorize',
      staff: false,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/payments/${s.paymentId}/adjust-authorization`,
      body: versioned,
      // retired in place (G-COM-005-33): its body cannot say what the payer saw, so nothing is held
      allow: { who: ['payer'], status: 400, code: 'COMMERCE_REQUEST_INVALID' },
    },
    {
      operationId: 'adjustAuthorizationV2',
      permission: 'payment.authorize',
      staff: false,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/payments/${s.paymentId}/adjust-authorization/v2`,
      body: forHold,
      // no approved scope change: the hold is not raised (FIX-COM-003 D-7)
      allow: { who: ['payer'], status: 409, code: 'COMMERCE_PRECONDITION_NOT_MET' },
    },
    // ---- staff (the audited fallback; OD-W6-08 option A): two factors, staff session, recent ----
    {
      operationId: 'capturePayment',
      permission: 'payment.capture',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/capture`,
      body: versioned,
      // retired in place (G-COM-005-1): its body has no reason, so nobody can capture with it
      allow: { who: STAFF_POWER, status: 400, code: 'COMMERCE_REQUEST_INVALID' },
    },
    {
      operationId: 'capturePaymentV2',
      permission: 'payment.capture',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/capture/v2`,
      body: (s) => ({ ...versioned(s), reason: 'matrix capture' }),
      allow: { who: STAFF_POWER, status: 409, code: 'COMMERCE_POLICY_NOT_CONFIGURED' },
    },
    {
      // FIX-COM-005 (owner's answer of 2026-12-24): a staff member tries a declined charge again
      operationId: 'retryDeclinedCapture',
      permission: 'payment.capture',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/capture/retry`,
      body: (s) => ({ ...versioned(s), reason: 'matrix retry' }),
      allow: { who: STAFF_POWER, status: 409, code: 'COMMERCE_POLICY_NOT_CONFIGURED' },
    },
    {
      operationId: 'refundPayment',
      permission: 'payment.refund',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/refunds`,
      body: (s) => ({ ...versioned(s), amount: usd(100), reason: 'matrix refund' }),
      allow: { who: STAFF_POWER, status: 409, code: 'COMMERCE_POLICY_NOT_CONFIGURED' },
    },
    {
      // FIX-COM-005 (OD-COM-003-03): a staff member sends a declined refund again
      operationId: 'retryDeclinedRefund',
      permission: 'payment.refund',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/refunds/${randomUUID()}/retry`,
      body: (s) => ({ ...versioned(s), reason: 'matrix refund retry' }),
      // never a member of the payee company, as a confirmation: staffPayeeMember is denied
      allow: { who: ['staff'], status: 409, code: 'COMMERCE_POLICY_NOT_CONFIGURED' },
    },
    {
      // G-COM-005-13: a staff member withdraws a refund that was never sent
      operationId: 'withdrawUnsentRefund',
      permission: 'payment.refund',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/refunds/${randomUUID()}/withdraw`,
      body: (s) => ({ ...versioned(s), reason: 'matrix refund withdraw' }),
      // never a member of the payee company, as a confirmation: staffPayeeMember is denied
      allow: { who: ['staff'], status: 404, code: 'COMMERCE_REFUND_NOT_FOUND' },
    },
    // G-COM-005-40: two staff members record that a refund was given back another way
    ...(
      [
        [
          'proposeRefundOutside',
          '',
          {
            amount: { amount_minor: 100, currency: 'USD' },
            given_back_on: '2026-01-02',
            reference: 'matrix reference',
          },
        ],
        ['confirmRefundOutside', `/${randomUUID()}/confirm`, {}],
        ['withdrawRefundOutside', `/${randomUUID()}/withdraw`, {}],
      ] as const
    ).map(([operationId, step, fields]): Row => ({
      operationId,
      permission: 'payment.refund',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/refunds/${randomUUID()}/outside-records${step}`,
      body: (s) => ({ ...versioned(s), ...fields, reason: 'matrix refund given back otherwise' }),
      // never a member of the payee company, as a confirmation: staffPayeeMember is denied
      allow:
        // it moves nothing and never counted, so it needs no refund policy
        operationId === 'withdrawRefundOutside'
          ? { who: ['staff'], status: 404, code: 'COMMERCE_REFUND_NOT_FOUND' }
          : { who: ['staff'], status: 409, code: 'COMMERCE_POLICY_NOT_CONFIGURED' },
    })),
    // FIX-COM-005 box 4: the staff decisions about a kept hold. The job of this payment did not end, so
    // no hold is kept; a member of the payee company is refused before that
    {
      operationId: 'getKeptHoldOptions',
      permission: 'payment.staff-read',
      staff: true,
      method: 'GET',
      recent: false,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/kept-hold`,
      allow: { who: [...STAFF_POWER, 'staffStale'], status: 200 },
    },
    ...(
      [
        ['freeKeptHold', 'release', {}],
        [
          'proposeKeptHoldCharge',
          'charge',
          {
            amount: { amount_minor: 100, currency: 'USD' },
            charged_for: 'WORK',
            evidence: { kind: 'PHOTO', id: randomUUID() },
          },
        ],
        ['confirmKeptHoldCharge', 'charge/confirm', { decision_id: randomUUID() }],
        ['withdrawKeptHoldCharge', 'charge/withdraw', { decision_id: randomUUID() }],
      ] as const
    ).map(([operationId, step, fields]): Row => ({
      operationId,
      permission: 'payment.capture',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'AUTHORIZED',
      path: (s) => `/manage/payments/${s.paymentId}/kept-hold/${step}`,
      body: (s) => ({ ...versioned(s), ...fields, reason: 'matrix kept hold' }),
      allow:
        'decision_id' in fields
          ? { who: ['staff'], status: 400, code: 'COMMERCE_REQUEST_INVALID' }
          : { who: ['staff'], status: 409, code: 'COMMERCE_PRECONDITION_NOT_MET' },
    })),
    {
      operationId: 'reconcilePayment',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'UNKNOWN',
      path: (s) => `/manage/payments/${s.paymentId}/reconcile`,
      body: (s) => ({
        ...versioned(s),
        operation_id: s.operationId,
        action: 'READ',
        reason: 'the authorization answer was lost',
      }),
      // a READ asks the provider's record after the commit; as a confirmation, never by a member of
      // the payee company (G-COM-005-13): staffPayeeMember is denied
      allow: { who: ['staff'], status: 202 },
    },
    {
      operationId: 'checkPaymentDisputes',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: (s) => `/manage/payments/${s.paymentId}/disputes/check`,
      body: (s) => ({ ...versioned(s), reason: 'matrix' }),
      // never a member of the payee company, as the resolver; this payment has no dispute to check
      allow: { who: ['staff'], status: 409, code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE' },
    },
    {
      // G-COM-005-9: one more read of a capture whose amount differs; this payment has none
      operationId: 'checkCaptureAgain',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: (s) => `/manage/payments/${s.paymentId}/capture/check-again`,
      body: (s) => ({ ...versioned(s), reason: 'matrix check' }),
      // never a member of the payee company: staffPayeeMember is denied
      allow: { who: ['staff'], status: 409, code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE' },
    },
    {
      operationId: 'resolveReconciliationItem',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: (s) => `/manage/payments/${s.paymentId}/reconciliation-items/${randomUUID()}/resolve`,
      body: () => ({ expected_version: 1, reason: 'matrix' }),
      // never a member of the payee company (FIX-COM-002 Part 2): staffPayeeMember is denied
      allow: { who: ['staff'], status: 404, code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' },
    },
    {
      // G-COM-004-9: no payment is known, so the payee check of the row above cannot be made
      operationId: 'resolveUnmatchedReconciliationItem',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: () => `/manage/reconciliation-items/${randomUUID()}/resolve`,
      body: () => ({ expected_version: 1, reason: 'matrix' }),
      allow: { who: STAFF_POWER, status: 404, code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' },
    },
    {
      // FIX-COM-005 box 4: the item is unknown here, so no payment and no company can be checked
      operationId: 'settleReconciliationItemOutside',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: () => `/manage/reconciliation-items/${randomUUID()}/settle-outside`,
      body: () => ({
        expected_version: 1,
        action: 'STATE',
        finding: 'REPORT_WAS_WRONG',
        reason: 'matrix',
      }),
      allow: { who: STAFF_POWER, status: 404, code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' },
    },
    {
      // G-COM-002-9: a staff member settles a homeowner's unclear customer record
      operationId: 'recoverCustomerRecord',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: (s) =>
        `/manage/payments/${s.paymentId}/reconciliation-items/${randomUUID()}/customer-record`,
      body: () => ({ expected_version: 1, action: 'LOOK', reason: 'matrix' }),
      allow: { who: ['staff'], status: 404, code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' },
    },
    {
      // G-COM-002-11 (b): the same for a company's account; no company is known for an unknown item
      operationId: 'recoverPayeeAccount',
      permission: 'payee.onboard',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: () => `/manage/reconciliation-items/${randomUUID()}/payee-account`,
      body: () => ({ expected_version: 1, action: 'LOOK', reason: 'matrix' }),
      allow: { who: STAFF_POWER, status: 404, code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' },
    },
    {
      operationId: 'evaluatePayoutEligibility',
      permission: 'payout.evaluate',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'PAYOUT_CREATED',
      path: (s) => `/manage/payouts/${s.payoutId}/evaluate`,
      body: onPayout,
      allow: { who: STAFF_POWER, status: 200 },
    },
    {
      operationId: 'releasePayout',
      permission: 'payout.release',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'PAYOUT_HELD',
      path: (s) => `/manage/payouts/${s.payoutId}/release`,
      body: (s) => ({ ...onPayout(s), reason: 'matrix' }),
      // never a member of the payee company (OD-COM-002-03): staffPayeeMember is denied
      allow: { who: ['staff'], status: 202 },
    },
    {
      // FIX-COM-002 Part 10 (owner decision 2026-12-02): a staff member retries a failed payout
      operationId: 'retryFailedPayout',
      permission: 'payout.release',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'PAYOUT_FAILED',
      path: (s) => `/manage/payouts/${s.payoutId}/retry`,
      body: (s) => ({ ...onPayout(s), reason: 'matrix' }),
      // never a member of the payee company (OD-COM-002-03): staffPayeeMember is denied
      allow: { who: ['staff'], status: 202 },
    },
    {
      // G-COM-005-9 (owner decision 2026-12-24): a second staff member repeats a release not taken
      operationId: 'repeatPayoutRelease',
      permission: 'payout.release',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: () => `/manage/payouts/${randomUUID()}/repeat`,
      body: () => ({ expected_version: 1, reason: 'matrix' }),
      allow: { who: STAFF_POWER, status: 404, code: 'COMMERCE_PAYOUT_NOT_FOUND' },
    },
    {
      // G-COM-005-9 (rules C and D): a staff member starts a refused or withheld payout again
      operationId: 'startPayoutAgain',
      permission: 'payout.release',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: () => `/manage/payouts/${randomUUID()}/start-again`,
      body: () => ({ expected_version: 1, reason: 'matrix' }),
      allow: { who: STAFF_POWER, status: 404, code: 'COMMERCE_PAYOUT_NOT_FOUND' },
    },
    {
      // FIX-COM-002 Part 11 (owner decision 2026-12-02): a staff member starts a payee's onboarding
      operationId: 'startPayeeOnboarding',
      permission: 'payee.onboard',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: () => `/manage/payees/${randomUUID()}/onboarding`,
      body: () => ({ reason: 'matrix' }),
      allow: { who: STAFF_POWER, status: 404, code: 'COMMERCE_PAYEE_NOT_FOUND' },
    },
    {
      // FIX-OPSW-008: how far the setup is; a company the matrix does not have is not found
      operationId: 'getPayeeSetup',
      permission: 'payment.staff-read',
      staff: true,
      method: 'GET',
      recent: false,
      stage: 'CREATED',
      path: () => `/manage/payees/${randomUUID()}/onboarding`,
      allow: {
        who: ['staff', 'staffStale', 'staffPayeeMember'],
        status: 404,
        code: 'COMMERCE_PAYEE_NOT_FOUND',
      },
    },
    {
      // G-COM-002-11 (a): another setup address for a company that has its account
      operationId: 'renewPayeeOnboardingAddress',
      permission: 'payee.onboard',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'CREATED',
      path: () => `/manage/payees/${randomUUID()}/onboarding-address`,
      body: () => ({ reason: 'matrix' }),
      allow: { who: STAFF_POWER, status: 404, code: 'COMMERCE_PAYEE_NOT_FOUND' },
    },
    {
      // FIX-COM-002 Part 8 (G-COM-002-8): the payout half of the reconciliation
      operationId: 'reconcilePayout',
      permission: 'payment.reconcile',
      staff: true,
      method: 'POST',
      recent: true,
      stage: 'PAYOUT_UNKNOWN',
      path: (s) => `/manage/payouts/${s.payoutId}/reconcile`,
      body: (s) => ({
        ...onPayout(s),
        operation_id: s.operationId,
        action: 'READ',
        reason: 'matrix',
      }),
      // never a member of the payee company, not even to READ (FIX-COM-002 Part 8)
      allow: { who: ['staff'], status: 202 },
    },
    {
      operationId: 'getPayoutAsStaff',
      permission: 'payment.staff-read',
      staff: true,
      method: 'GET',
      recent: false,
      stage: 'PAYOUT_CREATED',
      path: (s) => `/manage/payouts/${s.payoutId}`,
      allow: { who: ['staff', 'staffStale', 'staffPayeeMember'], status: 200 },
    },
    // ---- the technician (FIX-TECH-013): own completed jobs' payout status in the path's company ----
    {
      operationId: 'getMyEarnings',
      permission: 'technician.self.earnings.read',
      staff: false,
      method: 'GET',
      recent: false,
      stage: 'WORK_ORDER',
      path: () => `/technician/contractors/${company.id}/earnings`,
      // staffPayeeMember holds the technician role in the company but no technician row: refused
      allow: { who: ['tech'], status: 200 },
    },
    // ---- the contractor (FIX-CON-010): the company's own payouts, amounts and statuses ----------
    {
      operationId: 'listContractorPayouts',
      permission: 'contractor.payout-report.read',
      staff: false,
      method: 'GET',
      recent: false,
      stage: 'WORK_ORDER',
      path: () => `/contractors/${company.id}/payouts`,
      // the payee company's administrator only; its technician, another company's administrator
      // and staff who are members of the payee company are refused
      allow: { who: ['payeeAdmin'], status: 200 },
    },
    {
      operationId: 'listContractorPayoutsV2',
      permission: 'contractor.payout-report.read',
      staff: false,
      method: 'GET',
      recent: false,
      stage: 'WORK_ORDER',
      path: () => `/contractors/${company.id}/payouts/v2`,
      // the payee company's administrator only; its technician, another company's administrator
      // and staff who are members of the payee company are refused
      allow: { who: ['payeeAdmin'], status: 200 },
    },
    {
      // FIX-CON-013: how far the company's own payment setup is
      operationId: 'getOwnPayeeSetup',
      permission: 'contractor.payout-report.read',
      staff: false,
      method: 'GET',
      recent: false,
      stage: 'WORK_ORDER',
      path: () => `/contractors/${company.id}/payment-setup`,
      // the payee company's administrator only, as its payout report
      allow: { who: ['payeeAdmin'], status: 200 },
    },
    {
      // FIX-CON-013 Part 2: the company's own administrator, with a recent sign-in; no staff
      operationId: 'startOwnPayeeSetup',
      permission: 'payee.onboard-own',
      staff: false,
      method: 'POST',
      recent: true,
      stage: 'WORK_ORDER',
      path: () => `/contractors/${company.id}/payment-setup`,
      body: () => ({}),
      allow: { who: ['payeeAdmin'], status: 409, code: 'COMMERCE_PAYEE_ALREADY_ONBOARDED' },
    },
    {
      // FIX-CON-013 Part 2: the company's own administrator, with a recent sign-in; no staff
      operationId: 'renewOwnPayeeSetupAddress',
      permission: 'payee.onboard-own',
      staff: false,
      method: 'POST',
      recent: true,
      stage: 'WORK_ORDER',
      path: () => `/contractors/${company.id}/payment-setup/address`,
      body: () => ({}),
      allow: { who: ['payeeAdmin'], status: 409, code: 'COMMERCE_PAYEE_SETUP_FINISHED' },
    },
    {
      operationId: 'getPaymentAsStaff',
      permission: 'payment.staff-read',
      staff: true,
      method: 'GET',
      recent: false,
      stage: 'CREATED',
      path: (s) => `/manage/payments/${s.paymentId}`,
      allow: { who: ['staff', 'staffStale', 'staffPayeeMember'], status: 200 },
    },
    {
      // FIX-OPSW-008: the open reconciliation items
      operationId: 'listReconciliationItems',
      permission: 'payment.staff-read',
      staff: true,
      method: 'GET',
      recent: false,
      stage: 'CREATED',
      path: () => '/manage/reconciliation-items?status=OPEN',
      allow: { who: ['staff', 'staffStale', 'staffPayeeMember'], status: 200 },
    },
    {
      // G-COM-006-3: every event of one item about events nobody could read
      operationId: 'listUnreadableProviderEvents',
      permission: 'payment.staff-read',
      staff: true,
      method: 'GET',
      recent: false,
      stage: 'CREATED',
      path: () => `/manage/reconciliation-items/${randomUUID()}/unreadable-events`,
      allow: {
        who: ['staff', 'staffStale', 'staffPayeeMember'],
        status: 404,
        code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND',
      },
    },
  ];

  const call = (row: Row, s: Seed, kind: Kind) =>
    a().call({
      operationId: row.operationId,
      method: row.method,
      path: `/api/v1${row.path(s)}`,
      ...(people[kind] === undefined ? {} : { principal: person(kind).principal }),
      ...(row.method === 'POST' ? { key: randomUUID(), body: row.body?.(s) ?? {} } : {}),
    });

  function denial(row: Row, kind: Kind): [number, string] {
    if (kind === 'anonymous') return [401, 'AUTH_REQUIRED'];
    if (row.staff && kind === 'staffOneFactor') return [401, 'AUTH_MULTI_FACTOR_REQUIRED'];
    if (row.staff && kind === 'staffTooOld') return [401, 'AUTH_SESSION_TOO_OLD'];
    if (row.recent && STALE.has(kind)) return [401, 'AUTH_RECENT_SIGN_IN_REQUIRED'];
    return [403, 'AUTH_FORBIDDEN'];
  }

  /** The one non-participant answer: a stranger asking for a payment that does not exist. */
  let forbiddenReference: string | undefined;
  const forbiddenAnswer = async (): Promise<string> => {
    forbiddenReference ??= answer(
      await get('getPayment', `/payments/${randomUUID()}`, person('stranger').principal),
    );
    return forbiddenReference;
  };

  test('the inventory: the matrix covers exactly the 50 Commerce routes, each with the permission it declares; the staff rows are exactly the /manage ones', () => {
    const routes = commerceRoutes(stubCommerceRoutes());
    expect(ROWS).toHaveLength(50);
    expect(new Map(ROWS.map((r) => [r.operationId, r.permission]))).toEqual(
      new Map(
        routes.map((r) => [
          r.operationId,
          (r.access as { permission: { key: string } }).permission.key,
        ]),
      ),
    );
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      expect(route.path.includes('/manage/'), route.operationId).toBe(row?.staff);
      expect(route.method, route.operationId).toBe(row?.method);
      expect(
        (route.access as { recentAuthentication?: boolean }).recentAuthentication === true,
        route.operationId,
      ).toBe(row?.recent);
    }
  });

  test('listUnreadableProviderEvents answers the events of a real item, page after page (G-COM-006-3)', async () => {
    const [item] = await sql<{ id: string }>(
      `INSERT INTO commerce.reconciliation_items (id, kind, currency, difference_minor, detected_at)
       VALUES ($1, 'UNREADABLE_PROVIDER_EVENT', 'USD', 0, now()) RETURNING id`,
      [randomUUID()],
    );
    const id = String(item?.id);
    const names = Array.from({ length: 52 }, (_, n) => `evt_page_${String(n).padStart(2, '0')}`);
    for (const name of names) {
      await sql(
        `INSERT INTO commerce.unreadable_provider_events
           (provider, provider_event_id, event_type, provider_payee_reference, reconciliation_item_id)
         VALUES ('acme', $1, 'charge.dispute.new_type', 'acct_unknown', $2)
         RETURNING provider_event_id`,
        [name, id],
      );
    }
    const page = (after: string) =>
      get(
        'listUnreadableProviderEvents',
        `/manage/reconciliation-items/${id}/unreadable-events${after}`,
        person('staff').principal,
      );
    const first = await page('');
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ total: 52, next_after: names[49] });
    expect((first.data as { events: unknown[] }).events[0]).toEqual({
      event_id: names[0],
      event_type: 'charge.dispute.new_type',
      provider_account: 'acct_unknown',
      payee_organization_id: null,
    });
    const second = await page(`?after=${String(names[49])}`);
    expect(second.status).toBe(200);
    expect(second.data).toMatchObject({
      events: [{ event_id: names[50] }, { event_id: names[51] }],
      total: 52,
      next_after: null,
    });
  });

  for (const row of ROWS) {
    test(`${row.operationId} (${row.permission}): ${String(KINDS.length)} actor kinds, allow ${row.allow.who.join('+')}`, async () => {
      const mismatches: string[] = [];
      const s = await seed(row.stage);
      const before = await fingerprint(s);
      const forbidden = new Set<string>();
      for (const kind of KINDS) {
        if (row.allow.who.includes(kind)) continue;
        const [status, code] = denial(row, kind);
        const got = await call(row, s, kind);
        if (got.status !== status || got.code !== code) {
          mismatches.push(
            `${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(status)} ${code})`,
          );
        }
        if (got.status === 403) forbidden.add(answer(got));
        executed.deny += 1;
      }
      expect(await fingerprint(s)).toBe(before);
      // D-5: every 403 of the row is ONE answer, and on a payer row an unknown id answers it too
      if (!row.staff && row.stage !== 'WORK_ORDER') {
        const unknown: Seed = { ...s, workOrderId: randomUUID(), paymentId: randomUUID() };
        forbidden.add(answer(await call(row, unknown, 'payer')));
      } else if (!row.staff) {
        forbidden.add(answer(await call(row, { ...s, workOrderId: randomUUID() }, 'payer')));
      }
      if (forbidden.size > 0) {
        expect([...forbidden]).toEqual([await forbiddenAnswer()]);
        expect(JSON.parse([...forbidden][0] ?? '[]')).toEqual([
          403,
          expect.objectContaining({ code: 'AUTH_FORBIDDEN' }),
          'application/json; charset=utf-8',
          'no-store',
          null,
        ]);
      }
      // then each allowed kind, on a fresh fixture of its own
      for (const kind of row.allow.who) {
        const fresh = kind === row.allow.who[0] ? s : await seed(row.stage);
        if (row.operationId === 'preparePaymentEntry') {
          fake.scripts.createPaymentEntry.script(
            succeed({
              kind: 'PROVIDER_HOSTED_FIELDS',
              entryReference: `seti_${randomUUID().slice(0, 8)}`,
              clientToken: 'seti_matrix_secret',
              accountReference: 'acct_matrix',
              expiresAt: new Date(Date.now() + 1_800_000),
            }),
          );
        }
        if (row.operationId === 'authorizePaymentV2') {
          fake.scripts.authorize.script(
            succeed({
              status: 'SUCCEEDED',
              providerReference: `pi_${randomUUID().slice(0, 8)}`,
              amount: money(12_550n, 'USD'),
              occurredAt: new Date(),
            }),
          );
        }
        const releases =
          row.operationId === 'releasePayout' || row.operationId === 'retryFailedPayout';
        if (releases) fake.scripts.createPayout.script(payoutAnswer('SUCCEEDED'));
        const statusReads = fake.scripts.getPayoutStatus.callCount;
        if (row.operationId === 'reconcilePayout') {
          fake.scripts.getPayoutStatus.script(fail(new Error('the provider gave no answer')));
        }
        // review finding 4: an allowed caller met by the specified refusal writes nothing either
        const refusal = row.allow.status >= 400 ? await fingerprint(fresh) : undefined;
        const got = await call(row, fresh, kind);
        if (refusal !== undefined)
          expect(await fingerprint(fresh), `${kind} refused`).toBe(refusal);
        if (got.status !== row.allow.status || got.code !== row.allow.code) {
          mismatches.push(
            `ALLOW ${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(row.allow.status)} ${String(row.allow.code)})`,
          );
        }
        if (row.operationId === 'authorizePaymentV2') {
          await until(
            () => staffView(fresh.paymentId),
            (view) => view.state === 'AUTHORIZED',
          );
        }
        // the allowed call did its work on the real payout
        if (row.operationId === 'evaluatePayoutEligibility') {
          expect((await payoutView(fresh.payoutId)).state).toBe('HOLD');
        }
        if (releases) {
          await until(
            () => payoutView(fresh.payoutId),
            (view) => view.state === 'RELEASED',
          );
        }
        if (row.operationId === 'reconcilePayout') {
          await until(
            () => Promise.resolve(fake.scripts.getPayoutStatus.callCount),
            (n) => n === statusReads + 1,
          );
        }
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    }, 60_000);
  }

  test('the matrix ran every cell: the allow and deny counts cannot shrink without this file changing', () => {
    const allowed = ROWS.reduce((n, r) => n + r.allow.who.length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
  });

  // ---- D-11 and D-12: the named person resolves an unknown payment; nothing leaks ------------------
  test('D-11 over HTTP: an unknown authorization is resolved by the named person through READ and CONFIRM, audited; weak staff sessions and the payee member are refused on the same calls', async () => {
    const s = await seed('UNKNOWN');
    const path = `/manage/payments/${s.paymentId}/reconcile`;
    const body = (action: 'READ' | 'CONFIRM', version: number, reason: string) => ({
      expected_version: version,
      operation_id: s.operationId,
      action,
      reason,
    });
    // the payer is told nothing of the item, and the answer is never a success
    const payerView = await get(
      'getPayment',
      `/payments/${s.paymentId}`,
      person('payer').principal,
    );
    expect((payerView.data as { state: string }).state).toBe('AUTHORIZATION_PENDING');
    // FIX-OPSW-008: staff see that the outcome is unknown, and find the item in the open list
    const unknown = await staffView(s.paymentId);
    expect(unknown.intents).toEqual([
      expect.objectContaining({
        provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
      }),
    ]);
    const listed = await get(
      'listReconciliationItems',
      '/manage/reconciliation-items?status=OPEN',
      person('staff').principal,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect((listed.data as { items: unknown[] }).items).toContainEqual(
      expect.objectContaining({ payment_id: s.paymentId, kind: 'PROVIDER_OUTCOME_UNKNOWN' }),
    );
    const before = await fingerprint(s);
    for (const [kind, code] of [
      ['staffOneFactor', 'AUTH_MULTI_FACTOR_REQUIRED'],
      ['staffTooOld', 'AUTH_SESSION_TOO_OLD'],
      ['staffStale', 'AUTH_RECENT_SIGN_IN_REQUIRED'],
    ] as const) {
      const refused = await post(
        'reconcilePayment',
        path,
        person(kind).principal,
        body('READ', s.version, 'x'),
      );
      expect([refused.status, refused.code], kind).toEqual([401, code]);
    }
    expect(await fingerprint(s)).toBe(before);

    // G-COM-002-5: a read that the provider refuses (a wrong key) shows on the list of failed jobs
    const alerts = () =>
      sql<{ status: string; last_error_code: string }>(
        `SELECT status, last_error_code FROM platform.job_failures WHERE job_type = 'commerce-staff-provider-reads'`,
      );
    fake.scripts.getPaymentStatus.script(scriptedFailure(PROVIDER_REJECTED, 'getPaymentStatus'));
    const refusedRead = await post(
      'reconcilePayment',
      path,
      person('staff').principal,
      body('READ', s.version, 'the key was refused'),
    );
    expect(refusedRead.status, JSON.stringify(refusedRead.body)).toBe(202);
    expect(await until(alerts, (found) => found[0]?.status === 'open')).toEqual([
      { status: 'open', last_error_code: 'PROVIDER_REJECTED' },
    ]);

    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'AUTHORIZATION',
        status: 'SUCCEEDED',
        providerReference: 'pi_matrix_read',
        amount: money(12_550n, 'USD'),
        occurredAt: new Date(),
      }),
    );
    const reads = fake.scripts.getPaymentStatus.callCount;
    const read = await post(
      'reconcilePayment',
      path,
      person('staff').principal,
      body('READ', s.version, 'the authorization answer was lost'),
    );
    expect(read.status, JSON.stringify(read.body)).toBe(202);
    await until(
      () => Promise.resolve(fake.scripts.getPaymentStatus.callCount),
      (n) => n === reads + 1,
    );
    // review finding 1: wait, bounded, until the call record holds the bound read's settlement
    await until(
      () =>
        sql<{ state: string; settled_by: string | null }>(
          'SELECT state, settled_by FROM platform.payment_provider_calls WHERE operation_id = $1::uuid',
          [s.operationId],
        ),
      (found) => found[0]?.state === 'SUCCEEDED' && found[0].settled_by !== null,
    );
    expect((await until(alerts, (found) => found[0]?.status !== 'open'))[0]?.status).toBe(
      'resolved',
    );
    const pending = await staffView(s.paymentId);
    // a read-settled fact needs a person (ADR-0019 PC-5a option B): still pending
    expect(pending.state).toBe('AUTHORIZATION_PENDING');
    expect(pending.intents).toEqual([
      expect.objectContaining({
        provider_answer: {
          status: 'CONFIRMED',
          amount: { amount_minor: 12_550, currency: 'USD' },
          needs_confirmation: true,
        },
      }),
    ]);
    // the staff member who belongs to the payee company may not confirm (non-participant answer)
    const member = await post(
      'reconcilePayment',
      path,
      person('staffPayeeMember').principal,
      body('CONFIRM', pending.version, 'x'),
    );
    expect([member.status, member.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const confirmed = await post(
      'reconcilePayment',
      path,
      person('staff').principal,
      body('CONFIRM', pending.version, 'the provider record shows the hold'),
    );
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    const now = await staffView(s.paymentId);
    expect(now.state).toBe('AUTHORIZED');
    expect(now.reconciliation_items).toEqual([expect.objectContaining({ status: 'RESOLVED' })]);
    const audit = await sql<{
      action: string;
      actor_id: string;
      reason: string | null;
      before: { state: string } | null;
      after: { state: string; confirmed_by_user_id?: string } | null;
    }>(
      `SELECT action, actor_id::text AS actor_id, reason, before_summary AS before, after_summary AS after
         FROM platform.audit_events WHERE resource_id = $1 AND action LIKE 'payment.reconcile.%'
        ORDER BY occurred_at, audit_id`,
      [s.paymentId],
    );
    const staffId = person('staff').userId;
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'payment.reconcile.read',
        actor_id: staffId,
        reason: 'the key was refused',
      }),
      expect.objectContaining({
        action: 'payment.reconcile.read',
        actor_id: staffId,
        reason: 'the authorization answer was lost',
        before: expect.objectContaining({ state: 'AUTHORIZATION_PENDING' }) as unknown,
      }),
      expect.objectContaining({
        action: 'payment.reconcile.confirm',
        actor_id: staffId,
        reason: 'the provider record shows the hold',
        before: expect.objectContaining({ state: 'AUTHORIZATION_PENDING' }) as unknown,
        after: expect.objectContaining({
          state: 'AUTHORIZED',
          confirmed_by_user_id: staffId,
        }) as unknown,
      }),
    ]);
  }, 60_000);

  // ---- Part 2b: a dispute, from the provider's signed report to the named person ------------------
  /** The D-12 scan of every payment's and payout's audit rows and events, and of every log line so far. */
  async function expectNoSecretKept(): Promise<void> {
    const records = await sql<{ id: string }>(
      'SELECT id::text AS id FROM commerce.payments UNION ALL SELECT id::text FROM commerce.payouts',
    );
    const ids = records.map((p) => p.id);
    expect(ids.length).toBeGreaterThan(0);
    const audit = await sql(
      'SELECT action, before_summary, after_summary, reason FROM platform.audit_events WHERE resource_id = ANY($1::text[])',
      [ids as unknown as string],
    );
    const outbox = await sql(
      'SELECT event_type, payload_json FROM platform.outbox_events WHERE aggregate_id::text = ANY($1::text[])',
      [ids as unknown as string],
    );
    expect(audit.length).toBeGreaterThan(0);
    expect(outbox.length).toBeGreaterThan(0);
    const logs = a().sink.records;
    expect(logs.length).toBeGreaterThan(0);
    const forbidden =
      /pm_test_matrix|cus_fixture_matrix|acct_fixture_matrix|(?:dp|po)_[0-9a-f]{8}|pi_[0-9a-f]{8}|pi_matrix_read|(?<![0-9a-f-])[0-9]{13,19}(?![0-9a-f-])/;
    for (const [name, value] of [
      ['audit', audit],
      ['outbox', outbox],
      ['logs', logs],
    ] as const) {
      const text = JSON.stringify(value);
      expect(keptKeyShapes(text), name).toEqual([]);
      expect(forbidden.exec(text)?.[0], name).toBeUndefined();
    }
  }

  test('Part 2b over HTTP: a signed dispute report reaches the named person, who alone closes its opening item; a duplicate, a re-signed body and a late report change nothing; two closings at once record one outcome', async () => {
    const s = await seed('AUTHORIZED');
    // after the matrix rows that prove the refusal with no fee version
    await activateTestPolicies();
    const charge = `pi_${randomUUID().slice(0, 8)}`;
    fake.scripts.capture.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: charge,
        amount: money(12_550n, 'USD'),
        occurredAt: new Date(),
      }),
    );
    const asked = await post(
      'capturePaymentV2',
      `/manage/payments/${s.paymentId}/capture/v2`,
      person('staff').principal,
      { ...versioned(s), reason: 'the work is done' },
    );
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    await until(
      () => staffView(s.paymentId),
      (view) => view.state === 'CAPTURED',
    );

    // the webhook route as the bootstrap composes it, with the test verifier's made-up signature
    const provider = fake.providers.provider;
    const secret = 'com005-part-2b-secret';
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: a().sink,
    });
    const recorder = composeCommerceApplication({
      database: a().database,
      logger,
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
      }),
    }).providerWebhooks.recorder;
    const server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider,
          verifier: createTestWebhookVerifier({ secret }),
          database: a().database,
          recorder,
          payeeChanged: () => Promise.resolve(),
        }),
      ),
      logger,
      database: a().database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    try {
      const { port } = await server.listen(0, '127.0.0.1');
      const dispute = `dp_${randomUUID().slice(0, 8)}`;
      const tag = randomUUID();
      const deliver = async (event: string, stage: string, signedWith = secret) => {
        const text = JSON.stringify({
          id: `evt_${tag}_${event}`,
          type: 'payment.fact',
          data: {
            subject: 'DISPUTE',
            outcome: 'CONFIRMED',
            provider_reference: dispute,
            amount: usd(12_550),
            occurred_at: new Date().toISOString(),
            dispute_stage: stage,
            disputed_reference: charge,
          },
        });
        const response = await fetch(
          `http://127.0.0.1:${String(port)}/webhooks/payments/${provider}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [TEST_SIGNATURE_HEADER]: signTestWebhook(signedWith, text),
            },
            body: text,
          },
        );
        const answered = (await response.json()) as {
          data?: { duplicate: boolean };
          error?: { code: string };
        };
        return [response.status, answered.data?.duplicate ?? answered.error?.code];
      };
      const disputes = async () =>
        ((await staffView(s.paymentId)) as unknown as { disputes: Record<string, unknown>[] })
          .disputes;

      const captured = await fingerprint(s);
      expect(await deliver('opened', 'OPENED', 'another-secret')).toEqual([
        401,
        'WEBHOOK_SIGNATURE_INVALID',
      ]);
      expect(await fingerprint(s)).toBe(captured);

      expect(await deliver('opened', 'OPENED')).toEqual([202, false]);
      expect(await disputes()).toEqual([
        expect.objectContaining({ status: 'OPENED', outcome: null }),
      ]);
      const opened = await fingerprint(s);
      expect(await deliver('opened', 'OPENED')).toEqual([202, true]);
      // the same event id with another, properly signed body
      expect(await deliver('opened', 'CLOSED_WON')).toEqual([202, true]);
      expect(await fingerprint(s)).toBe(opened);

      const view = await staffView(s.paymentId);
      expect(view.state).toBe('DISPUTED');
      const item = view.reconciliation_items.find((one) => one.kind === 'DISPUTE_OPENED');
      if (item === undefined) throw new Error('no dispute item');
      const resolveRow = ROWS.find((row) => row.operationId === 'resolveReconciliationItem');
      if (resolveRow === undefined) throw new Error('no resolve row');
      const row: Row = {
        ...resolveRow,
        path: () => `/manage/payments/${s.paymentId}/reconciliation-items/${item.id}/resolve`,
        body: () => ({ expected_version: item.version, reason: 'answered at the provider' }),
      };
      // on a real dispute item, every other actor kind is refused and writes nothing
      for (const kind of KINDS) {
        if (kind === 'staff') continue;
        const got = await call(row, s, kind);
        expect([got.status, got.code], kind).toEqual(denial(row, kind));
        if (got.status === 403) expect(answer(got), kind).toBe(await forbiddenAnswer());
      }
      expect(await fingerprint(s)).toBe(opened);

      const closed = await call(row, s, 'staff');
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      // a person closes the item, never the dispute: only the provider's report has an outcome
      expect(await disputes()).toEqual([
        expect.objectContaining({ status: 'OPENED', outcome: null }),
      ]);

      // two closing reports at once: both are accepted, neither needs a second delivery (G-COM-005-3)
      expect(
        await Promise.all([
          deliver('closed', 'CLOSED_LOST'),
          deliver('closed_again', 'CLOSED_LOST'),
        ]),
      ).toEqual([
        [202, false],
        [202, false],
      ]);
      const lost = [expect.objectContaining({ status: 'RESOLVED', outcome: 'LOST' })];
      expect(await disputes()).toEqual(lost);
      // a late report is kept as a provider event and changes nothing else
      const keptEvents = () =>
        sql<{ provider_event_id: string }>(
          'SELECT provider_event_id FROM commerce.provider_events WHERE payment_id = $1',
          [s.paymentId],
        );
      const withoutLate = async () =>
        JSON.stringify(JSON.parse(await fingerprint(s)), (_key, value: unknown) =>
          Array.isArray(value)
            ? value.filter(
                (one) =>
                  (one as { provider_event_id?: unknown } | null)?.provider_event_id !==
                  `evt_${tag}_late`,
              )
            : value,
        );
      const resolved = await withoutLate();
      const kept = (await keptEvents()).length;
      expect(await deliver('late', 'UPDATED')).toEqual([202, false]);
      expect(await disputes()).toEqual(lost);
      expect(await withoutLate()).toBe(resolved);
      expect(await keptEvents()).toHaveLength(kept + 1);
      // the staff answer names no provider reference
      expect(JSON.stringify(await staffView(s.paymentId))).not.toMatch(/dp_|pi_|evt_/);

      // the payer sees a state, never the dispute's outcome or its items
      const payer = await get('getPayment', `/payments/${s.paymentId}`, person('payer').principal);
      expect(payer.status).toBe(200);
      expect(JSON.stringify(payer.data)).not.toMatch(/LOST|reconciliation|dp_/);

      const audit = await sql<{ action: string; actor_id: string; reason: string | null }>(
        `SELECT action, actor_id::text AS actor_id, reason FROM platform.audit_events
          WHERE resource_id = $1 AND (action LIKE 'payment.dispute.%' OR action LIKE 'payment.reconciliation-item.%')
          ORDER BY occurred_at, audit_id`,
        [s.paymentId],
      );
      expect(audit.map((one) => one.action)).toEqual([
        'payment.dispute.open',
        'payment.reconciliation-item.resolve',
        'payment.dispute.resolve',
      ]);
      expect(audit[1]).toMatchObject({
        actor_id: person('staff').userId,
        reason: 'answered at the provider',
      });
      const events = await sql<{ event_type: string }>(
        "SELECT event_type FROM platform.outbox_events WHERE aggregate_id::text = $1 AND event_type LIKE 'fixora.commerce.dispute_%' ORDER BY recorded_at, id",
        [s.paymentId],
      );
      expect(events.map((one) => one.event_type)).toEqual([
        'fixora.commerce.dispute_opened',
        'fixora.commerce.dispute_resolved',
      ]);
      await expectNoSecretKept();
    } finally {
      await server.close(1000);
    }
  }, 60_000);

  test('D-12: no audit row, outbox event or log line holds a payment method, customer or provider reference, or a card-number shape', async () => {
    // its own fixtures (a held payment and an unknown one), whatever else the file ran first
    await seed('AUTHORIZED');
    await seed('UNKNOWN');
    await expectNoSecretKept();
  });
});
