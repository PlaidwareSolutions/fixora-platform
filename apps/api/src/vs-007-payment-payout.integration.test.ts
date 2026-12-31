import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { type WireInteger, money } from '@fixora/money';
import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  fail,
  succeed,
} from '@fixora/platform-payments/testing';
import { createQueueConnection } from '@fixora/platform-queues';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { paymentWebhookRoutes } from './routes/payments-webhook.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { scopeSeenFor } from './test-support/commerce-payouts.js';
import { ADDRESS } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { LEAKING_VALUES, keptKeyShapes } from './test-support/kept-secrets.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from './test-support/supply-world.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';
import { SAMPLE_MINIMUM_PRICE } from './test-support/minimum-price.js';
import { visitDayHasCome } from './test-support/visit-day.js';

/**
 * FIX-VS-007 Part 1 (plan `docs/implementation/FIX-VS-007-plan.md`): the server-side proof of the
 * Phase H journey and its six scenarios (transaction, refund, scope change, failed payment, failed
 * payout, reconciliation) and of the payment-adjustment half of the Phase G gate (W5-C6). Six jobs
 * go from a homeowner's booking to their end over the real HTTP pipeline, PostgreSQL, the real
 * Customer & Identity `Authorizer` and the REAL Fulfillment, Service Execution, Supply, Trust & Risk
 * and Commerce compositions. Each actor acts only through its own session.
 *
 * **What is not real, and where the provider jobs run.** The payment provider is the scripted one of
 * `@fixora/platform-payments/testing`; no provider, card or money exists. A real `fixora-worker`
 * process delivers every event over a real Redis (BullMQ) and runs its own consumers. That process
 * cannot hold a scripted provider (shipped code never names one), so it composes none, as every
 * environment does today. The jobs that need the provider or its results (`createCapturePayouts`,
 * `evaluatePayouts`) are therefore run HERE, in the test process, on the application the routes use
 * and on the same database. This suite does not prove that the worker process itself calls a
 * provider: FIX-COM-004's worker suites and the Staging run (Part 2) do. The worker may run its own
 * five-minute sweeps meanwhile, so the tests assert end states and provider calls, never "nothing ran".
 *
 * Every step of the journey is a real route or command, and this file only reads with SQL: its
 * transactions are read only, so a failure can end through commands alone (test 8c). The shared
 * set-up helpers (`SupplyWorld`, `setUpDiagnosisActors`, `publishedCase`) write what comes before a
 * booking with SQL: staff and company memberships, the household and the published diagnosis.
 * Fixture data only: every policy VERSION is a test value authored through Trust & Risk's own
 * commands, and none is proposed for real use. Not covered: an approved price equal to or below the
 * hold (OD-COM-003-02, undecided), browsers and Staging (Part 2).
 *
 * Needs the built packages (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a
 * dedicated test database and `REDIS_URL`.
 */

const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const ZIP_COVERED = ADDRESS.postal_code; // a fixture ZIP, not a pilot ZIP
const DAY = 86_400_000;
const HOUR = 3_600_000;
const COM = 'fixora.commerce.';
/** TEST DATA: the FIX-VS-006 totals. */
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const FIRST = 12_550;
const RAISED = 14_550;
const priceOf = (minor: number) => ({
  total: usd(minor),
  lines: [{ kind: 'LABOR', amount: usd(minor) }],
});
/** TEST VALUES: a 10% fee and the provider's own card fee of 3.00 USD. */
const FEE_BPS = 1_000;
const CARD_FEE = 300;
const payoutAmount = (charged: number): number => charged - charged / 10 - CARD_FEE;
const WEBHOOK_SECRET = 'vs007-test-webhook-secret';
const REASON = 'fixture reason for the FIX-VS-007 proof';

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

/** One recorded step of the proof: the completion record's actor, step and outcome (requirement step 3). */
interface Evidence {
  readonly n: number;
  readonly scenario: string;
  readonly step: string;
  readonly actor: string;
  readonly operation: string;
  readonly status: number | null;
  readonly code: string | null;
  readonly outcome: string;
  readonly at: string;
  /** The correlation id the server answered with: it leads to the audit and outbox rows of the hop. */
  readonly correlation_id: string | null;
  readonly actor_user_id: string | null;
}

interface Who {
  readonly principal: Principal | undefined;
  readonly name: string;
  readonly userId?: string;
}
interface PaymentView {
  readonly id: string;
  readonly state: string;
  readonly version: number;
  readonly authorizations: readonly { sequence_number: number; amount: unknown }[];
  readonly refunds: readonly { id: string; state: string; amount: unknown }[];
  readonly fee_splits: readonly Record<string, unknown>[];
  readonly intents: readonly {
    operation_id: string;
    command: string;
    resolution: string | null;
    refund_id: string | null;
  }[];
  readonly reconciliation_items: readonly {
    id: string;
    kind: string;
    status: string;
    version: number;
  }[];
  readonly payouts: readonly { id: string; state: string; version: number; amount: unknown }[];
}
interface PayoutView {
  readonly id: string;
  readonly state: string;
  readonly version: number;
  readonly amount: unknown;
  readonly release_requests: readonly {
    operation_id: string;
    provider_read: { id: string; found: string } | null;
  }[];
}

describe('FIX-VS-007 part 1: payment and payout end to end (server side, scripted provider)', () => {
  let api: IdentityApi | undefined;
  let worker: WorkerProcess | undefined;
  let webhookServer: ApiServer | undefined;
  let webhookBase = '';
  const fake: ScriptedPaymentProvider = createScriptedPaymentProvider();
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const w = (): WorkerProcess => {
    if (worker === undefined) throw new Error('worker not created');
    return worker;
  };
  const commerce = () => {
    const application = a().commerce?.application;
    if (application === undefined) throw new Error('the harness composed no Commerce');
    return application;
  };
  let world: SupplyWorld;
  let staff: Person;
  let staff2: Person;
  let diagnosis: DiagnosisActors;
  let owner: { principal: Principal; userId: string };
  let member: { principal: Principal; userId: string };
  let owner2: { principal: Principal; userId: string };
  let caseId = '';
  let skillId = '';
  let companyA: Awaited<ReturnType<SupplyWorld['company']>>;
  let companyB: Awaited<ReturnType<SupplyWorld['company']>>;
  const roster = new Map<string, { person: Person; name: string; company: 'A' | 'B' }>();
  const evidence: Evidence[] = [];
  let scenario = 'setup';

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  /** The only SQL of this file: PostgreSQL itself refuses a write, so no step is a database change. */
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) =>
    inTx(async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY');
      return (await tx.query<R>(text, params)).rows;
    });
  const iso = (offsetMs: number, base = Date.now()): string =>
    new Date(base + offsetMs).toISOString();
  const until = async (
    description: string,
    check: () => Promise<boolean>,
    ms = 30_000,
  ): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  // ---- evidence ------------------------------------------------------------------------------
  function note(step: string, actor: string, operation: string, outcome: string): void {
    evidence.push({
      n: evidence.length + 1,
      scenario,
      step,
      actor,
      operation,
      status: null,
      code: null,
      outcome,
      at: new Date().toISOString(),
      correlation_id: null,
      actor_user_id: null,
    });
  }

  /** A call by a named actor through its own session, recorded as one step of the proof. */
  async function act(
    step: string,
    who: Who,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    outcome?: (result: CallResult) => string,
  ): Promise<CallResult> {
    const result = await a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(who.principal === undefined ? {} : { principal: who.principal }),
      ...(method === 'POST' ? { body: body ?? {} } : {}),
    });
    evidence.push({
      n: evidence.length + 1,
      scenario,
      step,
      actor: who.name,
      operation: operationId,
      status: result.status,
      code: result.code ?? null,
      outcome:
        outcome?.(result) ??
        (result.status < 300 ? 'ok' : `refused ${String(result.code ?? result.status)}`),
      at: new Date().toISOString(),
      correlation_id:
        (result.body.meta as { correlation_id?: string } | undefined)?.correlation_id ?? null,
      actor_user_id: who.userId ?? null,
    });
    return result;
  }
  const homeowner1 = (): Who => ({
    principal: owner.principal,
    name: 'homeowner',
    userId: owner.userId,
  });
  const householdMember = (): Who => ({
    principal: member.principal,
    name: 'household member',
    userId: member.userId,
  });
  const homeowner2 = (): Who => ({
    principal: owner2.principal,
    name: 'other-homeowner',
    userId: owner2.userId,
  });
  const engineer = (): Who => ({
    principal: staff.principal,
    name: 'named-engineer (staff)',
    userId: staff.userId,
  });
  /** Somebody who had no part in any payment here. */
  const secondStaff = (): Who => ({
    principal: staff2.principal,
    name: 'named-engineer 2 (staff)',
    userId: staff2.userId,
  });
  const techActor = (technicianId: string): Who => {
    const found = roster.get(technicianId);
    if (found === undefined) throw new Error(`no technician ${technicianId} in the roster`);
    return { principal: found.person.principal, name: found.name, userId: found.person.userId };
  };
  const colleagueOf = (id: string): string =>
    [...roster.keys()].find(
      (t) => t !== id && roster.get(t)?.company === roster.get(id)?.company,
    ) ?? '';
  const foreignOf = (id: string): string =>
    [...roster.keys()].find((t) => roster.get(t)?.company !== roster.get(id)?.company) ?? '';

  // ---- assertions ------------------------------------------------------------------------------
  const only = <T>(items: readonly T[]): T => {
    const [one] = items;
    if (one === undefined) throw new Error('expected at least one item');
    return one;
  };
  const refused = (result: CallResult, status: number, code: string): void => {
    expect([result.status, result.code], JSON.stringify(result.body)).toEqual([status, code]);
  };
  /** A release refused because the payout is not eligible, and not because of the person who asks. */
  const notEligible = (result: CallResult): void => {
    refused(result, 409, 'COMMERCE_INVALID_STATE_TRANSITION');
    expect(result.body).toMatchObject({
      error: { details: { aggregate: 'Payout', from: 'NOT_ELIGIBLE' } },
    });
  };
  const ok = (result: CallResult, status = 200): void => {
    expect([result.status, result.code], JSON.stringify(result.body)).toEqual([status, undefined]);
  };
  /** The server's refusal bytes without the per-request identifiers. */
  const refusalBytes = (result: CallResult): string =>
    JSON.stringify({ status: result.status, error: result.body.error });
  const allIdentical = (results: readonly CallResult[]): void => {
    const first = refusalBytes(only(results));
    for (const result of results) expect(refusalBytes(result)).toBe(first);
  };

  // ---- fixtures ------------------------------------------------------------------------------
  async function activatePolicy(
    policyName: string,
    values: Record<string, unknown>,
  ): Promise<void> {
    const risk = a().risk.commands;
    const created = await inTx((tx) =>
      risk.createPolicyVersion(tx, {
        policyName,
        scope: {},
        values,
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'fixture version for the FIX-VS-007 proof',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    await inTx((tx) =>
      risk.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: 'fixture version for the FIX-VS-007 proof',
        actor: approver,
      }),
    );
    note(
      `policy ${policyName} authored, approved and activated`,
      'trust-risk (two people)',
      'activatePolicyVersion',
      'ACTIVE',
    );
  }

  async function setCoverage(zips: readonly string[]): Promise<void> {
    for (const company of [companyA, companyB]) {
      const before = await world.get(
        company.admin,
        'getContractorServiceZones',
        `/contractors/${company.id}/service-zones`,
      );
      const region = randomUUID();
      a().supply.control.regions.add(region);
      const set = await world.post(
        company.admin,
        'setContractorServiceZones',
        `/contractors/${company.id}/service-zones`,
        {
          expected_version: before.data.version,
          zones: zips.map((postal_code) => ({ service_region_id: region, postal_code })),
        },
      );
      if (set.status !== 200)
        throw new Error(`setContractorServiceZones answered ${String(set.status)}`);
    }
  }

  /** A technician walked through the real onboarding path to ACTIVE, with one skill and availability. */
  async function technician(company: typeof companyA, name: string): Promise<string> {
    const control = a().supply.control;
    control.requirements = { codes: [FIXTURE_CODE] };
    const ref = await world.technicianAt(company, 'ACTIVE');
    control.requirements = 'real';
    if (ref.person === undefined) throw new Error('no technician person');
    const known = await world.get(company.admin, 'getTechnician', `/technicians/${ref.id}`);
    ok(
      await world.post(staff, 'reviseTechnicianSkills', `/manage/technicians/${ref.id}/skills`, {
        expected_version: known.data.version,
        skill_ids: [skillId],
        reason_code: 'FIXTURE_REASON',
      }),
    );
    const slot = await world.get(company.admin, 'getTechnician', `/technicians/${ref.id}`);
    const set = await world.post(
      ref.person,
      'setMyAvailability',
      `/technicians/${ref.id}/my-availability`,
      {
        expected_version: slot.data.version,
        windows: [{ starts_at: iso(-DAY), ends_at: iso(30 * DAY) }],
      },
    );
    if (set.status !== 200) throw new Error(`setMyAvailability answered ${String(set.status)}`);
    roster.set(ref.id, { person: ref.person, name, company: company === companyA ? 'A' : 'B' });
    return ref.id;
  }

  /** FIX-FUL-006: the fixture ZIP in the seeded home region, through the geography staff routes. */
  async function coverHomeRegion(zips: readonly string[]): Promise<void> {
    const listed = await a().call({
      operationId: 'listMarkets',
      method: 'GET',
      path: '/api/v1/manage/markets',
      principal: staff.principal,
    });
    const region = (
      listed.data.markets as {
        service_regions: { service_region_id: string; version: number; postal_codes: string[] }[];
      }[]
    )[0]?.service_regions[0];
    if (region === undefined) throw new Error('no seeded home region');
    const covered = await a().call({
      operationId: 'updateServiceRegionCoverage',
      method: 'POST',
      path: `/api/v1/manage/service-regions/${region.service_region_id}/coverage`,
      principal: staff.principal,
      body: {
        expected_version: region.version,
        postal_codes: [...new Set([...region.postal_codes, ...zips])],
      },
    });
    if (covered.status !== 200) throw new Error(`coverage answered ${String(covered.status)}`);
  }

  // ---- reaching an arrived technician (the FIX-VS-004 path, compact) ---------------------------
  const bookedBlocks = new Set<string>();
  async function offeredBlock(days: number): Promise<{ starts_at: string; ends_at: string }> {
    const answer = await a().call({
      operationId: 'getBookingOffer',
      method: 'GET',
      path: `/api/v1/booking/offer?property_id=${diagnosis.propertyId}&diagnostic_case_id=${caseId}`,
      principal: owner.principal,
    });
    const blocks =
      (
        answer.data.booking_offer as {
          allowed_windows: { starts_at: string; ends_at: string }[];
        } | null
      )?.allowed_windows ?? [];
    const from = Date.now() + (days - 1) * DAY;
    const free = blocks.filter((b) => !bookedBlocks.has(b.starts_at));
    const found = free.find((b) => Date.parse(b.starts_at) >= from) ?? free.at(-1);
    if (found === undefined) throw new Error('no free offered block for the case');
    bookedBlocks.add(found.starts_at);
    return { starts_at: found.starts_at, ends_at: found.ends_at };
  }
  interface Job {
    readonly name: string;
    requestId: string;
    technicianId: string;
    workOrderId: string;
    /** The work order's version, kept from the last answer. */
    version: number;
    /** What the homeowner has approved and Commerce must charge. */
    price: WireInteger;
    paymentId: string;
    payoutId: string;
  }
  const t = (job: Job): Who => techActor(job.technicianId);
  const companyOf = (job: Job) =>
    roster.get(job.technicianId)?.company === 'A' ? companyA : companyB;
  const admin = (job: Job): Who => ({
    principal: companyOf(job).admin.principal,
    name: "contractor's administrator",
    userId: companyOf(job).admin.userId,
  });
  const otherAdmin = (job: Job): Who => {
    const other = companyOf(job) === companyA ? companyB : companyA;
    return {
      principal: other.admin.principal,
      name: "another contractor's administrator",
      userId: other.admin.userId,
    };
  };

  /** Every request booked so far: one case is booked several times, and each booking names the earlier ones. */
  const bookedRequests: string[] = [];

  /**
   * Book, match, offer, accept, schedule, en route, arrive (FIX-VS-004), then the work order the
   * worker's consumer creates: accept and confirm the scope with its price. The card is held here
   * (OD-W6-03), before the work starts. Every hop through its actor's own route.
   */
  async function confirmedJob(name: string, days: number): Promise<Job> {
    const window = await offeredBlock(days);
    const booked = await act(
      `${name}: homeowner books`,
      homeowner1(),
      'createServiceRequest',
      'POST',
      '/service-requests',
      {
        property_id: diagnosis.propertyId,
        diagnostic_case_id: caseId,
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [window],
        known_request_ids: bookedRequests,
      },
    );
    ok(booked, 201);
    const requestId = (booked.data.request as { id: string }).id;
    bookedRequests.push(requestId);
    let offerId = '';
    for (const [operationId, suffix] of [
      ['startMatching', 'start-matching'],
      ['generateMatchCandidates', 'generate-candidates'],
      ['offerJob', 'offer'],
    ] as const) {
      const r = await act(
        `${name}: ops ${suffix}`,
        engineer(),
        operationId,
        'POST',
        `/manage/service-requests/${requestId}/${suffix}`,
      );
      ok(r);
      if (operationId === 'offerJob') offerId = (r.data.offer as { id: string }).id;
    }
    const [row] = await sql<{ technician_id: string }>(
      'SELECT technician_id FROM fulfillment.job_offers WHERE id = $1',
      [offerId],
    );
    const technicianId = row?.technician_id ?? '';
    const tech = techActor(technicianId);
    ok(
      await act(
        `${name}: technician accepts the offer`,
        tech,
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${offerId}/accept`,
      ),
    );
    const scheduled = await act(
      `${name}: technician schedules the visit`,
      tech,
      'scheduleAppointment',
      'POST',
      `/technician/service-requests/${requestId}/appointment`,
      { starts_at: window.starts_at, ends_at: iso(2 * HOUR, Date.parse(window.starts_at)) },
    );
    ok(scheduled, 201);
    const appointmentId = (scheduled.data.appointment as { id: string }).id;
    // the journey's own `sql` only reads
    await visitDayHasCome((text, values) => world.sql(text, values), appointmentId);
    for (const [operationId, suffix] of [
      ['markTechnicianEnRoute', 'en-route'],
      ['markTechnicianArrived', 'arrived'],
    ] as const) {
      ok(
        await act(
          `${name}: technician marks ${suffix}`,
          tech,
          operationId,
          'POST',
          `/technician/appointments/${appointmentId}/${suffix}`,
        ),
      );
    }
    const workOrder = () =>
      sql<{ id: string; version: number }>(
        `SELECT w.id, w.version FROM service.work_orders w
           JOIN fulfillment.assignments s ON s.id = w.assignment_id
          WHERE s.service_request_id = $1 AND s.ended_at IS NULL`,
        [requestId],
      );
    await until(
      "the worker's TECHNICIAN_ASSIGNED consumer to create the work order",
      async () => (await workOrder()).length === 1,
    );
    note(
      `${name}: the worker creates the work order`,
      'service-execution.technician-assigned',
      'CreateWorkOrder',
      'CREATED',
    );
    const made = only(await workOrder());
    const job: Job = {
      name,
      requestId,
      technicianId,
      workOrderId: made.id,
      version: made.version,
      price: FIRST,
      paymentId: '',
      payoutId: '',
    };
    await onWorkOrder(job, 'acceptWorkOrder', '/accept');
    await onWorkOrder(job, 'confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Clear the line.',
      price: priceOf(FIRST),
    });
    return job;
  }

  /** One step of the assigned technician on the work order, at its current version. */
  async function onWorkOrder(
    job: Job,
    operationId: string,
    suffix: string,
    body: Record<string, unknown> = {},
    status = 200,
  ): Promise<CallResult> {
    const r = await act(
      `${job.name}: technician ${operationId}`,
      t(job),
      operationId,
      'POST',
      `/technician/work-orders/${job.workOrderId}${suffix}`,
      { expected_version: job.version, ...body },
      (res) =>
        `work order ${String((res.data.work_order as { state?: string } | undefined)?.state)}`,
    );
    ok(r, status);
    job.version = (r.data.work_order as { version: number }).version;
    return r;
  }

  /** The after photo, then the completion; the worker carries `WORK_COMPLETED` to Commerce. */
  async function completed(job: Job): Promise<void> {
    const base = `/technician/work-orders/${job.workOrderId}`;
    const asked = await act(
      `${job.name}: technician asks to upload the after photo`,
      t(job),
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 10 },
    );
    ok(asked, 201);
    const evidenceId = (asked.data.evidence as { id: string }).id;
    // the technician's device uploads to the storage contract's key (the in-memory store)
    store.put(`work-orders/${job.workOrderId}/after/${evidenceId}`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    ok(
      await act(
        `${job.name}: technician attaches the after photo`,
        t(job),
        'attachCompletionEvidence',
        'POST',
        `${base}/evidence/${evidenceId}/attach`,
      ),
    );
    const ready = await act(
      `${job.name}: technician reads what completion needs`,
      t(job),
      'getCompletionEvidence',
      'GET',
      `${base}/evidence`,
    );
    expect(ready.data.can_complete_work, JSON.stringify(ready.body)).toBe(true);
    job.version = Number(ready.data.work_order_version);
    await onWorkOrder(job, 'completeWork', '/complete');
    await until(
      `the worker to bring the completion of ${job.name} to Commerce`,
      async () =>
        (
          await sql('SELECT 1 FROM commerce.work_order_service_facts WHERE work_order_id = $1', [
            job.workOrderId,
          ])
        ).length === 1,
    );
    note(
      `${job.name}: the worker records the completed work in Commerce`,
      'commerce.work-completed',
      'RecordServiceFact',
      'WORK_COMPLETED',
    );
  }

  // ---- the money ---------------------------------------------------------------------------------
  const read = async <T>(operationId: string, path: string): Promise<T> => {
    const r = await a().call({
      operationId,
      method: 'GET',
      path: `/api/v1${path}`,
      principal: staff.principal,
    });
    ok(r);
    return r.data as T;
  };
  const paymentOf = (job: Job) =>
    read<PaymentView>('getPaymentAsStaff', `/manage/payments/${job.paymentId}`);
  const payoutOf = (job: Job) =>
    read<PayoutView>('getPayoutAsStaff', `/manage/payouts/${job.payoutId}`);
  /** The provider call runs after the response: polled until the staff read shows its outcome. */
  const paymentIn = (job: Job, state: string) =>
    expect.poll(async () => (await paymentOf(job)).state, { timeout: 20_000 }).toBe(state);
  const payoutIn = (job: Job, state: string) =>
    expect.poll(async () => (await payoutOf(job)).state, { timeout: 20_000 }).toBe(state);
  const items = async (job: Job): Promise<string[]> =>
    (await paymentOf(job)).reconciliation_items.map((one) => `${one.kind}:${one.status}`);

  let answers = 0;
  /** Every reference the scripted provider ever answered: none may be found in a log, event or audit row. */
  const references = new Set<string>();
  const reference = (prefix: string): string => {
    answers += 1;
    const made = `${prefix}_vs007fixture${String(answers).padStart(4, '0')}`;
    references.add(made);
    return made;
  };
  const taken = (providerReference: string, minor: number) => ({
    status: 'SUCCEEDED' as const,
    providerReference,
    amount: money(BigInt(minor), 'USD'),
    occurredAt: new Date(),
  });
  /** No answer in time. The error carries what may never be kept; test 12 looks for it. */
  const lost = () =>
    fail(new Error(['the provider did not answer in time', ...LEAKING_VALUES].join(' ')));
  const declined = (providerReference: string) => ({
    status: 'DECLINED' as const,
    providerReference,
    amount: null,
    occurredAt: new Date(),
  });

  /** The homeowner's own steps: a payment for the approved scope and the card on the provider's form. */
  async function payment(job: Job): Promise<void> {
    const made = await act(
      `${job.name}: homeowner starts the payment`,
      homeowner1(),
      'createPayment',
      'POST',
      `/work-orders/${job.workOrderId}/payments`,
    );
    ok(made, 201);
    job.paymentId = (made.data.payment as { id: string }).id;
    const company = companyOf(job).id;
    if (!knownCustomers.has(company)) {
      // the first card at this company: the provider makes the customer first
      knownCustomers.add(company);
      fake.scripts.createCustomerReference.script(
        succeed({ customerReference: reference('cus'), occurredAt: new Date() }),
      );
    }
    fake.scripts.createPaymentEntry.script(
      succeed({
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: reference('seti'),
        clientToken: reference('seti_token'),
        accountReference: accounts.get(company) ?? '',
        expiresAt: new Date(Date.now() + 30 * 60_000),
      }),
    );
    ok(
      await act(
        `${job.name}: homeowner opens the provider's card form`,
        homeowner1(),
        'preparePaymentEntry',
        'POST',
        `/payments/${job.paymentId}/payment-entry`,
      ),
      201,
    );
  }
  const knownCustomers = new Set<string>();
  const accounts = new Map<string, string>();

  const authorize = async (job: Job): Promise<CallResult> =>
    act(
      `${job.name}: homeowner lets Fixora hold the price`,
      homeowner1(),
      'authorizePaymentV2',
      'POST',
      `/payments/${job.paymentId}/authorize/v2`,
      {
        expected_version: (await paymentOf(job)).version,
        scope_version_id: await scopeSeenFor(a(), job.paymentId),
        payment_method_reference: reference('pm'),
      },
    );
  /** A held card, the way every job but the failing ones starts. */
  async function held(job: Job): Promise<string> {
    await payment(job);
    const hold = reference('pi');
    fake.scripts.authorize.script(succeed(taken(hold, job.price)));
    ok(await authorize(job), 202);
    await paymentIn(job, 'AUTHORIZED');
    expect(fake.sentInputs('authorize').at(-1)).toMatchObject({
      amount: money(BigInt(job.price), 'USD'),
    });
    return hold;
  }
  /** A staff money action on the job's payment, at its current version. */
  const onPayment = async (
    job: Job,
    operationId: string,
    suffix: string,
    body: Record<string, unknown> = {},
    who: Who = engineer(),
  ): Promise<CallResult> =>
    act(
      `${job.name}: ${who.name} ${operationId}`,
      who,
      operationId,
      'POST',
      `/manage/payments/${job.paymentId}${suffix}`,
      { expected_version: (await paymentOf(job)).version, reason: REASON, ...body },
    );
  const onPayout = async (
    job: Job,
    operationId: string,
    suffix: string,
    body: Record<string, unknown> = { reason: REASON },
    who: Who = engineer(),
  ): Promise<CallResult> =>
    act(
      `${job.name}: ${who.name} ${operationId}`,
      who,
      operationId,
      'POST',
      `/manage/payouts/${job.payoutId}${suffix}`,
      { expected_version: (await payoutOf(job)).version, ...body },
    );

  /** The provider job: the card fee of the one new charge is read and its payout created. */
  async function payoutCreated(job: Job, charge: string): Promise<void> {
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: charge,
        amount: money(BigInt(job.price), 'USD'),
        occurredAt: new Date(),
        processingFee: money(BigInt(CARD_FEE), 'USD'),
      }),
    );
    const run = await commerce().jobs.createCapturePayouts();
    expect(run).toMatchObject({ providerComposed: true, outcomes: { created: 1 } });
    const payout = only((await paymentOf(job)).payouts);
    job.payoutId = payout.id;
    expect(payout).toMatchObject({
      state: 'NOT_ELIGIBLE',
      amount: usd(payoutAmount(job.price)),
    });
    note(
      `${job.name}: the payout is created`,
      'commerce job',
      'CreateCapturePayouts',
      'NOT_ELIGIBLE',
    );
  }
  /** The payout job, with the real Trust & Risk rule, claims and blocks (G-COM-004-11). */
  async function evaluated(): Promise<Readonly<Record<string, number>>> {
    const run = await commerce().jobs.evaluatePayouts();
    note('the payout job evaluates', 'commerce.reconcile-payments', 'EvaluatePayouts', 'run');
    return run.outcomes;
  }

  // ---- the provider's reports ----------------------------------------------------------------------
  /** A signed report on the real webhook route. Answers the status and `duplicate` or the error code. */
  async function report(
    eventId: string,
    data: Record<string, unknown>,
    signedWith = WEBHOOK_SECRET,
  ): Promise<[number, unknown]> {
    const text = JSON.stringify({
      id: eventId,
      type: 'payment.fact',
      data: { outcome: 'CONFIRMED', operation_id: null, occurred_at: iso(0), ...data },
    });
    const response = await fetch(`${webhookBase}/webhooks/payments/${fake.providers.provider}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TEST_SIGNATURE_HEADER]: signTestWebhook(signedWith, text),
      },
      body: text,
    });
    const answered = (await response.json()) as {
      data?: { duplicate: boolean };
      error?: { code: string };
    };
    const outcome = answered.data?.duplicate ?? answered.error?.code;
    note(
      `the provider reports ${String(data.subject)}`,
      'provider webhook',
      'ProcessProviderWebhook',
      `${String(response.status)} ${outcome === true ? 'duplicate' : outcome === false ? 'recorded' : String(outcome)}`,
    );
    return [response.status, outcome];
  }

  // ---- reading the records -------------------------------------------------------------------------
  /** Everything Commerce holds of a job's payment, with its events, audit rows and provider calls. */
  async function fingerprint(job: Job): Promise<string> {
    const q = (text: string) => sql(text, [job.paymentId]);
    return JSON.stringify({
      payment: await q('SELECT state, version FROM commerce.payments WHERE id = $1'),
      holds: await q(
        'SELECT id FROM commerce.payment_authorizations WHERE payment_id = $1 ORDER BY id',
      ),
      captures: await q(
        'SELECT id FROM commerce.payment_captures WHERE payment_id = $1 ORDER BY id',
      ),
      refunds: await q('SELECT id, status FROM commerce.refunds WHERE payment_id = $1 ORDER BY id'),
      payouts: await q(
        'SELECT id, state, version FROM commerce.payouts WHERE payment_id = $1 ORDER BY id',
      ),
      intents: await q(
        'SELECT operation_id, resolution FROM commerce.provider_call_intents WHERE payment_id = $1 ORDER BY operation_id',
      ),
      releases: await q(
        `SELECT operation_id, resolution FROM commerce.payout_release_intents
          WHERE payout_id IN (SELECT id FROM commerce.payouts WHERE payment_id = $1) ORDER BY operation_id`,
      ),
      items: await q(
        'SELECT id, status, version FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY id',
      ),
      audit: await q(
        `SELECT count(*)::int AS n FROM platform.audit_events
          WHERE resource_id = ($1::uuid)::text OR resource_id IN (SELECT id::text FROM commerce.payouts WHERE payment_id = $1)`,
      ),
      events: await q(
        `SELECT count(*)::int AS n FROM platform.outbox_events
          WHERE aggregate_id = $1 OR aggregate_id IN (SELECT id FROM commerce.payouts WHERE payment_id = $1)`,
      ),
    });
  }

  // ---- the worker and its queue ----------------------------------------------------------------
  /** Removes every BullMQ key of the development queue prefix (the FIX-VS-005 caveat applies). */
  const queueKeys = async (): Promise<void> => {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  };
  beforeAll(async () => {
    await queueKeys();
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: 3_600_000,
      fulfillmentReal: {},
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...FULFILLMENT_POLICY_DEFINITIONS,
        ...SERVICE_POLICY_DEFINITIONS,
        ...COMMERCE_POLICY_DEFINITIONS,
      ]),
      serviceExecution: {
        policy: 'real',
        objectStore: store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
      },
      commerce: { providers: fake.providers },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    staff2 = await world.staffUser();
    const control = a().supply.control;
    control.requirements = 'real';
    control.block = 'real';
    control.gate = 'allow';
    await coverHomeRegion([ZIP_COVERED]);
    diagnosis = await setUpDiagnosisActors(a());
    const person = (actor: DiagnosisActors['actors']['owner']) => {
      if (actor.principal === undefined || actor.userId === undefined) throw new Error('no actor');
      return { principal: actor.principal, userId: actor.userId };
    };
    owner = person(diagnosis.actors.owner);
    member = person(diagnosis.actors.member);
    owner2 = person(diagnosis.actors.stranger);
    // the trade before the case, which names it
    const trade = await world.post(staff, 'createTrade', '/manage/trades', {
      trade_code: 'PLUMBING',
    });
    ok(trade, 201);
    caseId = (await publishedCase(a(), diagnosis, undefined, 'PLUMBING')).caseId;
    const skill = await world.post(
      staff,
      'createSkill',
      `/manage/trades/${String(trade.data.id)}/skills`,
      { skill_code: 'PLUMBING_GENERAL' },
    );
    ok(skill, 201);
    skillId = String(skill.data.id);
    companyA = await world.company();
    companyB = await world.company();
    // the person who works the Operations queue: proposed by one administrator, approved by another
    const agent = await activeUser(a());
    const proposed = await world.post(staff, 'proposeRoleChange', '/manage/role-change-requests', {
      kind: 'assign',
      user_id: agent.userId,
      role_key: 'ops_agent',
      reason: REASON,
    });
    ok(proposed, 201);
    ok(
      await world.post(
        await world.staffUser(),
        'approveRoleChange',
        `/manage/role-change-requests/${String(proposed.data.role_change_request_id)}/approve`,
        { reason: REASON },
      ),
    );
    opsAgent = { principal: agent.principal, name: 'operations agent', userId: agent.userId };
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    await w().start();
    // the webhook route as the bootstrap composes it, over the same Commerce application, with the
    // test verifier in place of the provider's signature
    webhookServer = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: fake.providers.provider,
          verifier: createTestWebhookVerifier({ secret: WEBHOOK_SECRET }),
          database: a().database,
          recorder: commerce().providerWebhooks.recorder,
          payeeChanged: commerce().payeeStatus.askAfterReport,
        }),
      ),
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: a().sink,
      }),
      database: a().database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    webhookBase = `http://127.0.0.1:${String((await webhookServer.listen(0, '127.0.0.1')).port)}`;
  }, 180_000);

  afterAll(async () => {
    try {
      await webhookServer?.close(1000);
      await worker?.stop();
    } finally {
      await api?.close();
      await queueKeys();
    }
  });

  let opsAgent: Who;
  let A: Job;
  let B: Job;
  let C: Job;
  let D: Job;
  let E: Job;
  let F: Job;

  test('0. fixtures: every policy version through Trust & Risk by two people, four technicians of two companies through the real onboarding, and both companies set up to be paid', async () => {
    scenario = '0 fixtures';
    await activatePolicy(technicianCompliancePolicy.name, {
      requiredCredentialCodes: [FIXTURE_CODE],
      requiredSkillIds: [],
    });
    await activatePolicy('fulfillment.matching', {
      offerExpiryMinutes: 120,
      maxSimultaneousOffers: 2,
      maxCandidatesTried: 3,
      orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
    });
    await activatePolicy('fulfillment.scheduling', {
      bookableTradeCodes: ['PLUMBING'],
      arrivalWindowMinutes: 120,
      leadDays: 1,
      horizonDays: 14,
      maxReschedulesPerSide: 2,
    });
    await activatePolicy('fulfillment.booking-blocks', {
      morningStartMinute: 480,
      morningEndMinute: 720,
      afternoonStartMinute: 720,
      afternoonEndMinute: 1020,
      offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    });
    await activatePolicy('fulfillment.eligibility-freshness', {
      eligibilityFindingMaxAgeSeconds: 300,
    });
    // G-SVC-006-1: a SAMPLE minimum job price, marked as a placeholder (OD-W6-05), so the journey meets the rule
    await activatePolicy('service.minimum-job-price', { ...SAMPLE_MINIMUM_PRICE });
    await activatePolicy('service.completion-evidence', {
      minimumBeforeCount: 0,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    });
    await activatePolicy('commerce.platform-fee', { feeRateBps: FEE_BPS });
    await activatePolicy('commerce.refund', { staffRefundsAllowed: true });
    await activatePolicy('commerce.payout-release', {
      requireCustomerSignoff: false,
      reviewPeriodSeconds: 0,
    });
    await technician(companyA, 'technician-A1');
    await technician(companyA, 'technician-A2');
    await technician(companyB, 'technician-B1');
    await technician(companyB, 'technician-B2');
    await setCoverage([ZIP_COVERED]);
    expect(roster.size).toBe(4);
    // whoever sets a company up releases none of its payouts (OD-COM-002-06): another staff member does it
    const { principal, userId } = await world.staffUser();
    const setupPerson: Who = { principal, userId, name: 'setup person (staff)' };
    for (const company of [companyA, companyB]) {
      const account = reference('acct');
      accounts.set(company.id, account);
      fake.scripts.onboardPayee.script(
        succeed({
          payeeReference: account,
          onboarding: {
            url: 'https://provider.example/onboard/fixture',
            expiresAt: new Date(Date.now() + HOUR),
          },
          occurredAt: new Date(),
        }),
      );
      ok(
        await act(
          'staff set up a company to be paid',
          setupPerson,
          'startPayeeOnboarding',
          'POST',
          `/manage/payees/${company.id}/onboarding`,
          { reason: REASON },
        ),
        201,
      );
    }
  });

  // ---- job A: transaction and scope change ---------------------------------------------------------
  test('1. transaction: the card is held for exactly the confirmed price; a declined card holds nothing, and the homeowner tries again', async () => {
    scenario = '1 transaction';
    A = await confirmedJob('A', 3);
    await payment(A);
    fake.scripts.authorize.script(succeed(declined(reference('pi'))));
    ok(await authorize(A), 202);
    await paymentIn(A, 'AUTH_FAILED');
    expect((await paymentOf(A)).authorizations).toEqual([]);
    const refusedPayment = A.paymentId;
    await held(A);
    expect(A.paymentId).not.toBe(refusedPayment);
    expect((await paymentOf(A)).authorizations).toEqual([
      expect.objectContaining({ sequence_number: 1, amount: usd(FIRST) }),
    ]);
    expect(fake.scripts.authorize.callCount).toBe(2);
    await onWorkOrder(A, 'startWork', '/start');
  });

  test('2. scope change (the payment-adjustment half of the Phase G gate, W5-C6): the hold rises only after the homeowner approves, once, to the new price; the old price can no longer be charged', async () => {
    scenario = '2 scope change';
    const raise = async () =>
      act(
        'A: homeowner lets Fixora raise the hold',
        homeowner1(),
        'adjustAuthorizationV2',
        'POST',
        `/payments/${A.paymentId}/adjust-authorization/v2`,
        {
          expected_version: (await paymentOf(A)).version,
          scope_version_id: await scopeSeenFor(a(), A.paymentId),
        },
      );
    const asked = await onWorkOrder(
      A,
      'requestScopeChangeV2',
      '/scope-changes/v2',
      { work_description: 'Replace the trap (fixture).', price: priceOf(RAISED) },
      201,
    );
    const change = asked.data.scope_change as { id: string; version: number };
    refused(await raise(), 409, 'COMMERCE_APPROVED_PRICE_UNAVAILABLE');
    expect(fake.scripts.adjustAuthorization.callCount).toBe(0);
    const approved = await act(
      'A: homeowner approves the scope change',
      homeowner1(),
      'approveScopeChange',
      'POST',
      `/work-orders/${A.workOrderId}/scope-changes/${change.id}/approve`,
      {
        expected_version: change.version,
        proposed_scope_version_id: (asked.data.scope_version as { id: string }).id,
      },
    );
    ok(approved);
    A.version = (approved.data.work_order as { version: number }).version;
    // approved but not held yet: the charge is refused, whatever the old hold covers
    const early = await onPayment(A, 'capturePaymentV2', '/capture/v2');
    expect(early.status, JSON.stringify(early.body)).toBe(409);
    expect(fake.scripts.capture.callCount).toBe(0);
    const held1 = only(fake.sentInputs('authorize').slice(-1)) as { operationId: string };
    fake.scripts.adjustAuthorization.script(succeed(taken(reference('pi'), RAISED)));
    ok(await raise(), 202);
    await expect
      .poll(async () => (await paymentOf(A)).authorizations.map((one) => one.amount), {
        timeout: 20_000,
      })
      .toEqual([usd(FIRST), usd(RAISED)]);
    expect(fake.sentInputs('adjustAuthorization')).toEqual([
      expect.objectContaining({ amount: money(BigInt(RAISED), 'USD') }),
    ]);
    expect(fake.sentOperationIds('adjustAuthorization')).not.toContain(held1.operationId);
    A.price = RAISED;
    // a second raise for the same approval asks the provider for nothing
    expect((await raise()).status).toBe(409);
    expect(fake.scripts.adjustAuthorization.callCount).toBe(1);
  });

  let chargeA = '';
  test('3. the work is completed, staff charge the approved price once, and the fee and the contractor share follow the active rule version', async () => {
    scenario = '3 charge';
    await completed(A);
    chargeA = reference('ch');
    fake.scripts.capture.script(succeed(taken(chargeA, RAISED)));
    ok(await onPayment(A, 'capturePaymentV2', '/capture/v2'), 202);
    await paymentIn(A, 'CAPTURED');
    expect(fake.sentInputs('capture')).toEqual([
      expect.objectContaining({
        amount: money(BigInt(RAISED), 'USD'),
        platformFee: money(BigInt(RAISED / 10), 'USD'),
      }),
    ]);
    expect((await paymentOf(A)).fee_splits).toEqual([
      expect.objectContaining({
        basis: usd(RAISED),
        rate_bps: FEE_BPS,
        platform_fee: usd(RAISED / 10),
        payee_amount: usd(RAISED - RAISED / 10),
        policy_name: 'commerce.platform-fee',
        policy_version: 1,
      }),
    ]);
    // charging again is refused and asks for nothing
    expect((await onPayment(A, 'capturePaymentV2', '/capture/v2')).status).toBe(409);
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('4. payout: an open claim stops it, its end lifts only its own hold; a person releases it once; it is recorded sent, then paid, only from the provider', async () => {
    scenario = '4 payout';
    const claim = async (step: string) => {
      const opened = await act(
        `A: staff open ${step}`,
        engineer(),
        'openClaim',
        'POST',
        '/manage/claims',
        { work_order_id: A.workOrderId },
      );
      ok(opened, 201);
      return { id: opened.data.claim_id as string, version: Number(opened.data.version ?? 1) };
    };
    const openHolds = async () =>
      (
        await sql<{ claim_id: string }>(
          'SELECT claim_id::text AS claim_id FROM commerce.payout_claim_holds WHERE work_order_id = $1 AND released_at IS NULL ORDER BY claim_id',
          [A.workOrderId],
        )
      ).map((one) => one.claim_id);
    const withdraw = async (one: { id: string; version: number }) => {
      ok(
        await act(
          'A: staff withdraw a claim opened in error',
          engineer(),
          'withdrawClaim',
          'POST',
          `/manage/claims/${one.id}/withdrawal`,
          { expected_version: one.version },
        ),
      );
    };
    const first = await claim('a claim');
    const second = await claim('a second claim');
    await until('the worker to bring both claims to Commerce', async () => {
      const holds = await openHolds();
      return holds.length === 2;
    });
    await payoutCreated(A, chargeA);
    await evaluated();
    expect((await payoutOf(A)).state).toBe('NOT_ELIGIBLE');
    const byHand = await onPayout(A, 'evaluatePayoutEligibility', '/evaluate', {});
    expect(byHand.data).toMatchObject({
      eligibility: { eligible: false, reasons: ['CLAIM_OPEN'] },
    });
    notEligible(await onPayout(A, 'releasePayout', '/release'));

    await withdraw(first);
    await until('the worker to lift the first hold', async () => (await openHolds()).length === 1);
    expect(await openHolds()).toEqual([second.id]);
    await evaluated();
    expect((await payoutOf(A)).state).toBe('NOT_ELIGIBLE');
    await withdraw(second);
    await until('the worker to lift the second hold', async () => (await openHolds()).length === 0);

    await evaluated();
    // eligible is not paid: it waits for a person (OD-W6-07 option A)
    expect((await payoutOf(A)).state).toBe('HOLD');
    expect(fake.scripts.createPayout.callCount).toBe(0);
    const sent = reference('po');
    fake.scripts.createPayout.script(succeed(taken(sent, payoutAmount(RAISED))));
    ok(await onPayout(A, 'releasePayout', '/release'), 202);
    await payoutIn(A, 'RELEASED');
    expect(fake.sentInputs('createPayout')).toEqual([
      expect.objectContaining({
        payeeReference: accounts.get(companyOf(A).id),
        amount: money(BigInt(payoutAmount(RAISED)), 'USD'),
      }),
    ]);
    // the technician and the company see the same state; only the company sees an amount
    const earnings = await act(
      'A: technician reads their earnings',
      t(A),
      'getMyEarnings',
      'GET',
      `/technician/contractors/${companyOf(A).id}/earnings`,
    );
    ok(earnings);
    expect(earnings.data.jobs).toEqual([
      expect.objectContaining({
        work_order_id: A.workOrderId,
        payouts: [expect.objectContaining({ status: 'RELEASED' })],
      }),
    ]);
    expect(JSON.stringify(earnings.body)).not.toMatch(/amount/);

    const operationId = fake.sentOperationIds('createPayout').at(-1);
    const paid = {
      subject: 'PAYOUT_PAID',
      provider_reference: sent,
      amount: usd(payoutAmount(RAISED)),
      operation_id: operationId,
    };
    expect(await report('evt_a_paid', paid)).toEqual([202, false]);
    await payoutIn(A, 'PAID');
    const settled = await fingerprint(A);
    expect(await report('evt_a_paid', paid)).toEqual([202, true]);
    expect(await fingerprint(A)).toBe(settled);
    const listed = await act(
      "A: contractor's administrator reads the payout report",
      admin(A),
      'listContractorPayoutsV2',
      'GET',
      `/contractors/${companyOf(A).id}/payouts/v2`,
    );
    ok(listed);
    expect(listed.data.payouts).toEqual([
      expect.objectContaining({
        payout_id: A.payoutId,
        status: 'PAID',
        amount: usd(payoutAmount(RAISED)),
      }),
    ]);
  });

  // ---- job B: webhooks and refunds -------------------------------------------------------------------
  let chargeB = '';
  test("5. webhooks: a report that overtakes the charge's own answer, the same report again, and the same event signed again with another body charge and record once", async () => {
    scenario = '5 webhooks';
    B = await confirmedJob('B', 5);
    await held(B);
    await onWorkOrder(B, 'startWork', '/start');
    await completed(B);
    chargeB = reference('ch');
    const calls = fake.scripts.capture.callCount;
    let letGo: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    // the provider's answer to the charge stays out until the test lets it go
    fake.scripts.capture.script(succeed(waiting.then(() => taken(chargeB, FIRST)) as never));
    try {
      ok(await onPayment(B, 'capturePaymentV2', '/capture/v2'), 202);
      await expect.poll(() => fake.scripts.capture.callCount).toBe(calls + 1);
      const made = {
        subject: 'CAPTURE',
        provider_reference: chargeB,
        amount: usd(FIRST),
        operation_id: fake.sentOperationIds('capture').at(-1),
      };
      const before = await fingerprint(B);
      expect(await report('evt_b_charge', made, 'another-secret')).toEqual([
        401,
        'WEBHOOK_SIGNATURE_INVALID',
      ]);
      expect(await fingerprint(B)).toBe(before);
      expect(await report('evt_b_charge', made)).toEqual([202, false]);
      expect(await report('evt_b_charge', made)).toEqual([202, true]);
      expect(await report('evt_b_charge', { ...made, amount: usd(1) })).toEqual([202, true]);
    } finally {
      letGo();
    }
    await paymentIn(B, 'CAPTURED');
    // the call's own answer agrees with the report: one charge of the approved price, nobody is called
    await until('the charge to be settled', async () =>
      (await paymentOf(B)).intents.every((one) => one.resolution !== null),
    );
    expect(
      await sql(
        `SELECT amount_minor::int AS charged FROM commerce.payment_captures WHERE payment_id = $1`,
        [B.paymentId],
      ),
    ).toEqual([{ charged: FIRST }]);
    expect(await items(B)).toEqual([]);
    expect(fake.scripts.capture.callCount).toBe(calls + 1);
  });

  test('6. refund: part of the charge, then the rest, each once; never more than was charged, and the refunded job pays no contractor', async () => {
    scenario = '6 refund';
    await payoutCreated(B, chargeB);
    const refund = (minor: number) =>
      onPayment(B, 'refundPayment', '/refunds', { amount: usd(minor) });
    fake.scripts.refund.script(succeed(taken(reference('re'), 2_000)));
    ok(await refund(2_000), 202);
    await paymentIn(B, 'PARTIALLY_REFUNDED');
    const settled = await fingerprint(B);
    const tooMuch = await refund(FIRST);
    expect(tooMuch.status, JSON.stringify(tooMuch.body)).toBe(409);
    expect(await fingerprint(B)).toBe(settled);
    fake.scripts.refund.script(succeed(taken(reference('re'), FIRST - 2_000)));
    ok(await refund(FIRST - 2_000), 202);
    await paymentIn(B, 'REFUNDED');
    expect((await paymentOf(B)).refunds.map((one) => one.amount)).toEqual(
      expect.arrayContaining([usd(2_000), usd(FIRST - 2_000)]),
    );
    expect(fake.sentInputs('refund')).toEqual([
      expect.objectContaining({ amount: money(2_000n, 'USD') }),
      expect.objectContaining({ amount: money(BigInt(FIRST - 2_000), 'USD') }),
    ]);
    // the homeowner sees the end of it
    const seen = await act(
      'B: homeowner reads the payment',
      homeowner1(),
      'getPayment',
      'GET',
      `/payments/${B.paymentId}`,
    );
    expect(seen.data.state).toBe('REFUNDED');
    const payouts = fake.scripts.createPayout.callCount;
    await evaluated();
    expect((await payoutOf(B)).state).toBe('NOT_ELIGIBLE');
    notEligible(await onPayout(B, 'releasePayout', '/release'));
    expect(fake.scripts.createPayout.callCount).toBe(payouts);
  });

  // ---- job C: failed payment and failed payout ---------------------------------------------------------
  /** The named person finds the job in the list of open items (OD-W6-08). */
  async function onStaffList(job: Job, kind: string): Promise<void> {
    const listed = await act(
      `${job.name}: staff find it in the open list`,
      engineer(),
      'listReconciliationItems',
      'GET',
      '/manage/reconciliation-items?status=OPEN',
    );
    ok(listed);
    expect(listed.data.items).toContainEqual(
      expect.objectContaining({ payment_id: job.paymentId, kind }),
    );
  }
  /**
   * The worker's Operations intake opens a case (FIX-OPS-004), which a person finds, takes and closes;
   * `repair` is what is done about it, once the case has been found and taken.
   */
  async function workedAsCase(
    subject: 'PAYMENT' | 'PAYOUT',
    id: string,
    repair?: () => Promise<void>,
  ): Promise<void> {
    const M = '/manage/ops';
    const queues = await act(
      'operations agent lists the queues',
      opsAgent,
      'listOpsQueues',
      'GET',
      `${M}/queues`,
    );
    ok(queues);
    const queue = only(
      (queues.data.queues as { id: string; queue_key: string }[]).filter(
        (one) => one.queue_key === 'PAYMENT',
      ),
    );
    const cases = async () => {
      const page = await a().call({
        operationId: 'listOpsQueueCases',
        method: 'GET',
        path: `/api/v1${M}/queues/${queue.id}/cases?limit=100`,
        ...(opsAgent.principal === undefined ? {} : { principal: opsAgent.principal }),
      });
      ok(page);
      return (
        page.data.cases as {
          id: string;
          subject_type: string;
          subject_id: string;
          version: number;
        }[]
      ).filter((one) => one.subject_type === subject && one.subject_id === id);
    };
    await until(
      `the worker to open the case of the ${subject}`,
      async () => (await cases()).length > 0,
    );
    const found = only(await cases());
    let version = found.version;
    for (const [operationId, suffix, body] of [
      ['assignOpsCase', '/assignment', { assignee_user_id: opsAgent.userId }],
      ['resolveOpsCase', '/resolution', {}],
      ['closeOpsCase', '/closure', {}],
    ] as const) {
      const r = await act(
        `operations agent ${operationId}`,
        opsAgent,
        operationId,
        'POST',
        `${M}/cases/${found.id}${suffix}`,
        { expected_version: version, ...body },
      );
      ok(r);
      version = (r.data.case as { version: number }).version;
      if (operationId === 'assignOpsCase') await repair?.();
    }
  }
  let chargeC = '';
  test('7. failed payment: a declined charge is never shown as paid, reaches the staff list, and a person charges again; the card is charged once', async () => {
    scenario = '7 failed payment';
    C = await confirmedJob('C', 7);
    const hold = await held(C);
    await onWorkOrder(C, 'startWork', '/start');
    await completed(C);
    fake.scripts.capture.script(succeed(declined(hold)));
    ok(await onPayment(C, 'capturePaymentV2', '/capture/v2'), 202);
    await expect.poll(() => items(C), { timeout: 20_000 }).toEqual(['PROVIDER_DECLINED:OPEN']);
    expect((await paymentOf(C)).state).not.toBe('CAPTURED');
    await onStaffList(C, 'PROVIDER_DECLINED');
    chargeC = reference('ch');
    fake.scripts.capture.script(succeed(taken(chargeC, FIRST)));
    ok(await onPayment(C, 'retryDeclinedCapture', '/capture/retry'), 202);
    await paymentIn(C, 'CAPTURED');
    expect(await items(C)).toEqual(['PROVIDER_DECLINED:RESOLVED']);
    await workedAsCase('PAYMENT', C.paymentId);
    const [first, second] = fake.sentOperationIds('capture').slice(-2);
    expect(second).not.toBe(first);
  });

  test('8. failed payout: the provider refuses it, a person finds it and sends it again as a new request; the contractor is paid once', async () => {
    scenario = '8 failed payout';
    await payoutCreated(C, chargeC);
    await evaluated();
    expect((await payoutOf(C)).state).toBe('HOLD');
    const calls = fake.scripts.createPayout.callCount;
    fake.scripts.createPayout.script(succeed(declined(reference('po'))));
    ok(await onPayout(C, 'releasePayout', '/release'), 202);
    await payoutIn(C, 'FAILED');
    // nothing retries by itself
    await evaluated();
    expect(fake.scripts.createPayout.callCount).toBe(calls + 1);
    // the provider's answer is known, so this is no reconciliation item: the worker opens an
    // Operations case about the payout, and that is what a person finds
    expect((await items(C)).filter((one) => one.endsWith(':OPEN'))).toEqual([]);
    const sent = reference('po');
    fake.scripts.createPayout.script(succeed(taken(sent, payoutAmount(FIRST))));
    await workedAsCase('PAYOUT', C.payoutId, async () => {
      ok(await onPayout(C, 'retryFailedPayout', '/retry'), 202);
      await payoutIn(C, 'RELEASED');
    });
    const [first, second] = fake.sentOperationIds('createPayout').slice(-2);
    expect(second).not.toBe(first);
    expect(
      await report('evt_c_paid', {
        subject: 'PAYOUT_PAID',
        provider_reference: sent,
        amount: usd(payoutAmount(FIRST)),
        operation_id: second,
      }),
    ).toEqual([202, false]);
    await payoutIn(C, 'PAID');
    expect(fake.scripts.createPayout.callCount).toBe(calls + 2);
  });

  // ---- jobs E and F: the forced failures (box 3, the half of CI) --------------------------------------
  const recordRead = (operationId: string) =>
    until(
      'the provider record to be read',
      async () =>
        (
          await sql(
            'SELECT 1 FROM platform.payment_provider_calls WHERE operation_id = $1 AND state = $2',
            [operationId, 'SUCCEEDED'],
          )
        ).length === 1,
    );
  /** A lost answer: a person reads the provider's own record, then confirms what it shows. */
  async function reconciled(
    job: Job,
    subject: 'AUTHORIZATION' | 'CAPTURE' | 'REFUND',
    found: string,
    minor = FIRST,
  ): Promise<void> {
    const operationId = only(
      (await paymentOf(job)).intents.filter((one) => one.resolution === null),
    ).operation_id;
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject,
        status: 'SUCCEEDED',
        providerReference: found,
        amount: money(BigInt(minor), 'USD'),
        occurredAt: new Date(),
      }),
    );
    ok(
      await onPayment(job, 'reconcilePayment', '/reconcile', {
        operation_id: operationId,
        action: 'READ',
      }),
      202,
    );
    await recordRead(operationId);
    // read is not recorded: a person confirms (ADR-0019 PC-5a option B)
    expect((await paymentOf(job)).intents).toContainEqual(
      expect.objectContaining({ operation_id: operationId, resolution: null }),
    );
    ok(
      await onPayment(job, 'reconcilePayment', '/reconcile', {
        operation_id: operationId,
        action: 'CONFIRM',
      }),
    );
  }

  /** The one open item of the job says that money may be in the wrong place: one person states what the provider shows, and another one confirms it. */
  async function endedByTwo(job: Job): Promise<void> {
    const item = only(
      (await paymentOf(job)).reconciliation_items.filter((one) => one.status === 'OPEN'),
    );
    const step = (what: string, who: Who, body: Record<string, unknown>) =>
      act(
        `${job.name}: ${what}`,
        who,
        'settleReconciliationItemOutside',
        'POST',
        `/manage/reconciliation-items/${item.id}/settle-outside`,
        { expected_version: item.version, reason: REASON, ...body },
      );
    refused(
      await act(
        `${job.name}: one staff member alone cannot close the item`,
        engineer(),
        'resolveReconciliationItem',
        'POST',
        `/manage/payments/${job.paymentId}/reconciliation-items/${item.id}/resolve`,
        { expected_version: item.version, reason: REASON },
      ),
      409,
      'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
    );
    const stated = await step('staff state what the provider shows', engineer(), {
      action: 'STATE',
      finding: 'REPORT_WAS_WRONG',
    });
    ok(stated);
    const { statement } = stated.data.reconciliation_item as { statement: { id: string } };
    ok(
      await step('a second staff member confirms it', secondStaff(), {
        action: 'CONFIRM',
        statement_id: statement.id,
      }),
    );
  }
  test('8a. forced failure: a charge whose answer is lost, a sent payout the provider reports failed and a second payout whose answer is lost; staff find each and end it, the card is charged once and the contractor is paid once', async () => {
    scenario = '8a forced failure: timeouts, payout reported failed';
    E = await confirmedJob('E', 10);
    await held(E);
    await onWorkOrder(E, 'startWork', '/start');
    await completed(E);
    const charges = fake.scripts.capture.callCount;
    fake.scripts.capture.script(lost());
    ok(await onPayment(E, 'capturePaymentV2', '/capture/v2'), 202);
    await expect
      .poll(() => items(E), { timeout: 20_000 })
      .toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
    const seen = await act(
      'E: homeowner reads the payment whose charge is unclear',
      homeowner1(),
      'getPayment',
      'GET',
      `/payments/${E.paymentId}`,
    );
    expect(seen.data.state).toBe('CAPTURE_PENDING');
    await onStaffList(E, 'PROVIDER_OUTCOME_UNKNOWN');
    const charge = reference('ch');
    await reconciled(E, 'CAPTURE', charge);
    await paymentIn(E, 'CAPTURED');
    expect(await items(E)).toEqual(['PROVIDER_OUTCOME_UNKNOWN:RESOLVED']);
    expect(fake.scripts.capture.callCount).toBe(charges + 1);

    // the payout is sent, and later the provider reports that it did not arrive
    await payoutCreated(E, charge);
    await evaluated();
    expect((await payoutOf(E)).state).toBe('HOLD');
    const payouts = fake.scripts.createPayout.callCount;
    const amount = money(BigInt(payoutAmount(FIRST)), 'USD');
    const first = reference('po');
    fake.scripts.createPayout.script(succeed(taken(first, payoutAmount(FIRST))));
    ok(await onPayout(E, 'releasePayout', '/release'), 202);
    await payoutIn(E, 'RELEASED');
    const asked = only(fake.sentOperationIds('createPayout').slice(-1));
    const failed = {
      subject: 'PAYOUT_PAID',
      outcome: 'DECLINED',
      provider_reference: first,
      amount: usd(payoutAmount(FIRST)),
      operation_id: asked,
    };
    expect(await report('evt_e_failed', failed)).toEqual([202, false]);
    await payoutIn(E, 'FAILED');
    const settled = await fingerprint(E);
    expect(await report('evt_e_failed', failed)).toEqual([202, true]);
    expect(await fingerprint(E)).toBe(settled);
    // nothing sends it again by itself
    await evaluated();
    expect((await payoutOf(E)).state).toBe('FAILED');
    expect(fake.scripts.createPayout.callCount).toBe(payouts + 1);

    // a person takes the case and sends it again, and this time the answer is lost
    const openItems = async () => (await items(E)).filter((one) => one.endsWith(':OPEN'));
    fake.scripts.createPayout.script(lost());
    await workedAsCase('PAYOUT', E.payoutId, async () => {
      ok(await onPayout(E, 'retryFailedPayout', '/retry'), 202);
      await expect.poll(openItems, { timeout: 20_000 }).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
    });
    expect((await payoutOf(E)).state).toBe('RELEASE_PENDING');
    await onStaffList(E, 'PROVIDER_OUTCOME_UNKNOWN');
    const again = only(fake.sentOperationIds('createPayout').slice(-1));
    expect(again).not.toBe(asked);
    const second = reference('po');
    /** The provider's own record of the second payout, read by a person. */
    const askProvider = async () => {
      const reads = fake.scripts.getPayoutStatus.callCount;
      fake.scripts.getPayoutStatus.script(
        succeed({
          found: true,
          subject: 'PAYOUT_RELEASE',
          status: 'SUCCEEDED',
          providerReference: second,
          amount,
          occurredAt: new Date(),
        }),
      );
      ok(
        await onPayout(E, 'reconcilePayout', '/reconcile', {
          operation_id: again,
          action: 'READ',
          reason: REASON,
        }),
        202,
      );
      await expect.poll(() => fake.scripts.getPayoutStatus.callCount).toBe(reads + 1);
    };
    const confirm = (providerReadId?: string) =>
      onPayout(E, 'reconcilePayout', '/reconcile', {
        operation_id: again,
        action: 'CONFIRM',
        reason: REASON,
        ...(providerReadId === undefined ? {} : { provider_read_id: providerReadId }),
      });
    await askProvider();
    await recordRead(again);
    // read is not recorded: a person confirms
    expect((await payoutOf(E)).state).toBe('RELEASE_PENDING');
    ok(await confirm());
    await payoutIn(E, 'RELEASED');
    expect(await openItems()).toEqual([]);

    // a payout a person settled is moved by a person only: the paid report goes to the list, and
    // staff compare it with the provider's record
    expect(
      await report('evt_e_paid', {
        subject: 'PAYOUT_PAID',
        provider_reference: second,
        amount: usd(payoutAmount(FIRST)),
        operation_id: again,
      }),
    ).toEqual([202, false]);
    expect((await payoutOf(E)).state).toBe('RELEASED');
    expect(await openItems()).toEqual(['PROVIDER_ANSWER_CONFLICT:OPEN']);
    await onStaffList(E, 'PROVIDER_ANSWER_CONFLICT');
    await askProvider();
    const shown = async () =>
      (await payoutOf(E)).release_requests.find((one) => one.operation_id === again)?.provider_read;
    await expect.poll(async () => (await shown())?.found).toBe('PAID');
    ok(await confirm((await shown())?.id));
    await payoutIn(E, 'PAID');
    await endedByTwo(E);
    expect(await openItems()).toEqual([]);
    expect(fake.scripts.createPayout.callCount).toBe(payouts + 2);
  });

  test('8b. forced failure: a refund whose answer is lost and a refund the provider declines; staff find both, and the homeowner gets the whole charge back once', async () => {
    scenario = '8b forced failure: refunds';
    F = await confirmedJob('F', 12);
    await held(F);
    await onWorkOrder(F, 'startWork', '/start');
    await completed(F);
    fake.scripts.capture.script(succeed(taken(reference('ch'), FIRST)));
    ok(await onPayment(F, 'capturePaymentV2', '/capture/v2'), 202);
    await paymentIn(F, 'CAPTURED');
    const refunds = fake.scripts.refund.callCount;
    const refund = (minor: number) =>
      onPayment(F, 'refundPayment', '/refunds', { amount: usd(minor) });
    const openItems = async () => (await items(F)).filter((one) => one.endsWith(':OPEN'));

    fake.scripts.refund.script(lost());
    ok(await refund(2_000), 202);
    await expect.poll(openItems, { timeout: 20_000 }).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
    expect((await paymentOf(F)).state).toBe('CAPTURED');
    await onStaffList(F, 'PROVIDER_OUTCOME_UNKNOWN');
    const paid = reference('re');
    await reconciled(F, 'REFUND', paid, 2_000);
    await paymentIn(F, 'PARTIALLY_REFUNDED');
    expect(await openItems()).toEqual([]);

    const rest = FIRST - 2_000;
    const no = reference('re');
    fake.scripts.refund.script(succeed(declined(no)));
    ok(await refund(rest), 202);
    await expect.poll(openItems, { timeout: 20_000 }).toEqual(['PROVIDER_DECLINED:OPEN']);
    // never shown as refunded
    const seen = await act(
      'F: homeowner reads the payment whose refund was declined',
      homeowner1(),
      'getPayment',
      'GET',
      `/payments/${F.paymentId}`,
    );
    expect(seen.data.state).toBe('PARTIALLY_REFUNDED');
    await onStaffList(F, 'PROVIDER_DECLINED');
    const refused = only(
      (await paymentOf(F)).refunds.filter(
        (one) => JSON.stringify(one.amount) === JSON.stringify(usd(rest)),
      ),
    );
    // the provider's "declined" is no proof: its record of every refund of this payment is looked at first
    const again = () => onPayment(F, 'retryDeclinedRefund', `/refunds/${refused.id}/retry`);
    const early = await again();
    expect([early.status, JSON.stringify(early.body)]).toEqual([
      409,
      expect.stringContaining('EARLIER_REFUND_NOT_CHECKED'),
    ]);
    const { operation_id: asked } = only(
      (await paymentOf(F)).intents.filter((one) => one.refund_id === refused.id),
    );
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'DECLINED',
        providerReference: no,
        amount: null,
        occurredAt: new Date(),
      }),
    );
    fake.scripts.listRefunds.script(
      succeed({
        complete: true,
        refunds: [
          { providerReference: paid, status: 'SUCCEEDED', amount: money(2_000n, 'USD') },
          { providerReference: no, status: 'DECLINED', amount: money(BigInt(rest), 'USD') },
        ],
      }),
    );
    ok(
      await onPayment(F, 'reconcilePayment', '/reconcile', { operation_id: asked, action: 'READ' }),
      202,
    );
    await until(
      'the check of the declined refund to be kept',
      async () =>
        (
          await sql('SELECT 1 FROM commerce.refund_checks WHERE operation_id = $1 AND clear', [
            asked,
          ])
        ).length === 1,
    );
    fake.scripts.refund.script(succeed(taken(reference('re'), rest)));
    ok(await again(), 202);
    await paymentIn(F, 'REFUNDED');
    expect(await openItems()).toEqual([]);
    expect(fake.scripts.refund.callCount).toBe(refunds + 3);
    const [, second, third] = fake.sentOperationIds('refund').slice(-3);
    expect(third).not.toBe(second);
    // what counts as given back is the charge, once
    expect(
      await sql(
        "SELECT sum(amount_minor)::int AS given FROM commerce.refunds WHERE payment_id = $1 AND status = 'COMPLETED'",
        [F.paymentId],
      ),
    ).toEqual([{ given: FIRST }]);
  });

  test('8c. every forced failure ended through a staff command: each item was closed by a named person whose own audited step it was, no request is left open, and a write from this file is refused by the database', async () => {
    scenario = '8c ended by commands';
    for (const job of [C, E, F]) {
      const closed = await sql<{ id: string; kind: string; by: string | null; steps: number }>(
        `SELECT i.id::text AS id, i.kind, i.resolved_by_user_id::text AS by,
                (SELECT count(*)::int FROM platform.audit_events e
                  WHERE e.actor_type = 'user' AND e.actor_id = i.resolved_by_user_id::text
                    AND e.resource_id IN (i.payment_id::text, i.payout_id::text)
                    AND e.occurred_at = i.updated_at) AS steps
           FROM commerce.reconciliation_items i WHERE i.payment_id = $1`,
        [job.paymentId],
      );
      expect(closed.length, job.name).toBeGreaterThan(0);
      for (const one of closed) {
        expect([staff.userId, staff2.userId], `${job.name} ${one.kind}`).toContain(one.by);
        expect(one.steps, `${job.name} ${one.kind}`).toBeGreaterThan(0);
      }
      const now = JSON.parse(await fingerprint(job)) as {
        intents: { resolution: string | null }[];
        releases: { resolution: string | null }[];
      };
      expect(
        [...now.intents, ...now.releases].filter((one) => one.resolution === null),
        job.name,
      ).toEqual([]);
      // and no Operations case about the payment or its payout still waits
      expect(
        await sql(
          `SELECT subject_type, state FROM operations.ops_cases WHERE state <> 'CLOSED'
              AND (subject_id = $1 OR subject_id IN (SELECT id FROM commerce.payouts WHERE payment_id = $1))`,
          [job.paymentId],
        ),
        job.name,
      ).toEqual([]);
    }
    // the database refuses a write from this file, so every end above is a command's
    await expect(
      sql("UPDATE commerce.reconciliation_items SET status = 'RESOLVED'"),
    ).rejects.toMatchObject({ cause: { sqlstate: '25006' } });
  });

  // ---- job D: reconciliation -------------------------------------------------------------------------
  test('9. reconciliation: a timeout is never shown as success and is settled by a person from the provider record; a report of another amount moves nothing and reaches a person', async () => {
    scenario = '9 reconciliation';
    D = await confirmedJob('D', 9);
    await payment(D);
    const authorizations = fake.scripts.authorize.callCount;
    fake.scripts.authorize.script(lost());
    ok(await authorize(D), 202);
    await expect
      .poll(() => items(D), { timeout: 20_000 })
      .toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
    const seen = await act(
      'D: homeowner reads the payment whose answer was lost',
      homeowner1(),
      'getPayment',
      'GET',
      `/payments/${D.paymentId}`,
    );
    expect(seen.data).toMatchObject({ state: 'AUTHORIZATION_PENDING', authorizations: [] });
    await onStaffList(D, 'PROVIDER_OUTCOME_UNKNOWN');
    const hold = reference('pi');
    await reconciled(D, 'AUTHORIZATION', hold);
    await paymentIn(D, 'AUTHORIZED');
    expect(await items(D)).toEqual(['PROVIDER_OUTCOME_UNKNOWN:RESOLVED']);
    // the hold was asked for once, however it was learned
    expect(fake.scripts.authorize.callCount).toBe(authorizations + 1);

    await onWorkOrder(D, 'startWork', '/start');
    await completed(D);
    const charge = reference('ch');
    fake.scripts.capture.script(succeed(taken(charge, FIRST)));
    const charges = fake.scripts.capture.callCount;
    ok(await onPayment(D, 'capturePaymentV2', '/capture/v2'), 202);
    await paymentIn(D, 'CAPTURED');
    const money0 = async () => {
      const p = await paymentOf(D);
      return JSON.stringify([p.state, p.fee_splits, p.refunds]);
    };
    const before = await money0();
    expect(
      await report('evt_d_mismatch', {
        subject: 'CAPTURE',
        provider_reference: charge,
        amount: usd(9_900),
        operation_id: fake.sentOperationIds('capture').at(-1),
      }),
    ).toEqual([202, false]);
    await expect
      .poll(async () => (await items(D)).filter((one) => one.endsWith(':OPEN')).length, {
        timeout: 20_000,
      })
      .toBe(1);
    expect(await money0()).toBe(before);
    const item = only(
      (await paymentOf(D)).reconciliation_items.filter((one) => one.status === 'OPEN'),
    );
    await onStaffList(D, item.kind);
    await endedByTwo(D);
    expect(await money0()).toBe(before);
    expect(fake.scripts.capture.callCount).toBe(charges + 1);
    // the reconciliation ends with nothing open anywhere
    for (const job of [A, B, C, D, E, F]) {
      expect(
        (await items(job)).filter((one) => one.endsWith(':OPEN')),
        job.name,
      ).toEqual([]);
    }
  });

  // ---- all jobs ------------------------------------------------------------------------------------------
  test('10. authorization: a household member, another homeowner, another company and a colleague technician are refused with the same bytes on nine money routes, and nothing is written', async () => {
    scenario = '10 authorization';
    const before = await Promise.all([A, B, C, D, E, F].map(fingerprint));
    const colleague = techActor(colleagueOf(A.technicianId));
    const paymentRoutes = [
      ['getPayment', 'GET', `/payments/${D.paymentId}`, undefined],
      ['getPaymentStatus', 'GET', `/work-orders/${D.workOrderId}/payment-status`, undefined],
      ['createPayment', 'POST', `/work-orders/${D.workOrderId}/payments`, {}],
      ['preparePaymentEntry', 'POST', `/payments/${D.paymentId}/payment-entry`, {}],
      [
        'authorizePaymentV2',
        'POST',
        `/payments/${D.paymentId}/authorize/v2`,
        {
          expected_version: 1,
          scope_version_id: await scopeSeenFor(a(), D.paymentId),
          payment_method_reference: 'pm_vs007_refused',
        },
      ],
      [
        'adjustAuthorizationV2',
        'POST',
        `/payments/${D.paymentId}/adjust-authorization/v2`,
        { expected_version: 1, scope_version_id: await scopeSeenFor(a(), D.paymentId) },
      ],
      [
        'capturePaymentV2',
        'POST',
        `/manage/payments/${D.paymentId}/capture/v2`,
        { expected_version: 1, reason: REASON },
      ],
      [
        'refundPayment',
        'POST',
        `/manage/payments/${D.paymentId}/refunds`,
        { expected_version: 1, amount: usd(1), reason: REASON },
      ],
      [
        'releasePayout',
        'POST',
        `/manage/payouts/${A.payoutId}/release`,
        { expected_version: 1, reason: REASON },
      ],
    ] as const;
    const outsiders = [householdMember(), homeowner2(), otherAdmin(D), admin(D), colleague, t(D)];
    for (const [operationId, method, path, body] of paymentRoutes) {
      const answers: CallResult[] = [];
      for (const who of outsiders) {
        const r = await act(
          `${who.name} tries ${operationId}`,
          who,
          operationId,
          method,
          path,
          body,
        );
        refused(r, 403, 'AUTH_FORBIDDEN');
        answers.push(r);
      }
      allIdentical(answers);
    }
    // the payout report belongs to the company's administrator, the earnings to its technicians
    const company = companyOf(A).id;
    for (const [who, operationId, path] of [
      [otherAdmin(A), 'listContractorPayoutsV2', `/contractors/${company}/payouts/v2`],
      [t(A), 'listContractorPayoutsV2', `/contractors/${company}/payouts/v2`],
      [homeowner1(), 'listContractorPayoutsV2', `/contractors/${company}/payouts/v2`],
      [
        techActor(foreignOf(A.technicianId)),
        'getMyEarnings',
        `/technician/contractors/${company}/earnings`,
      ],
    ] as const) {
      refused(
        await act(`${who.name} tries ${operationId}`, who, operationId, 'GET', path),
        403,
        'AUTH_FORBIDDEN',
      );
    }
    // a colleague of the same company reads an own list without this job
    const own = await act(
      'colleague reads their own earnings',
      colleague,
      'getMyEarnings',
      'GET',
      `/technician/contractors/${company}/earnings`,
    );
    ok(own);
    expect(JSON.stringify(own.body)).not.toContain(A.workOrderId);
    expect(await Promise.all([A, B, C, D, E, F].map(fingerprint))).toEqual(before);
  });

  const MONEY_STEPS: Readonly<Record<string, string>> = {
    createPayment: 'payment.create',
    authorizePaymentV2: 'payment.authorize',
    adjustAuthorizationV2: 'payment.authorization.adjust',
    capturePaymentV2: 'payment.capture',
    retryDeclinedCapture: 'payment.capture.retry',
    refundPayment: 'payment.refund',
    releasePayout: 'payout.release',
    retryFailedPayout: 'payout.release.retry',
    retryDeclinedRefund: 'payment.refund.retry',
  };
  /** An item that two people end: the statement and the confirmation leave a row each; one person alone leaves none. */
  const itemStep = ({ operation, step }: Evidence): string | undefined => {
    if (operation === 'resolveReconciliationItem') return 'payment.reconciliation-item.resolve';
    if (operation !== 'settleReconciliationItemOutside') return undefined;
    return step.endsWith('confirms it')
      ? 'payment.reconciliation-item.resolve'
      : 'payment.reconciliation-item.state-outside';
  };
  test('11. the audit trail and the events: every money step left exactly one audit row naming who did it and why; a refused one left none; every event was published by the worker', async () => {
    scenario = '11 audit and events';
    const rowsOf = (correlation: string | null, action: string) =>
      sql<{ actor_id: string; reason: string | null }>(
        'SELECT actor_id::text AS actor_id, reason FROM platform.audit_events WHERE correlation_id::text = $1 AND action = $2',
        [correlation, action],
      );
    const checked = new Set<string>();
    for (const step of evidence.slice()) {
      const reconciling = { reconcilePayment: 'payment', reconcilePayout: 'payout' }[
        step.operation
      ];
      const action =
        reconciling !== undefined && step.status !== null && step.status < 300
          ? `${reconciling}.reconcile.${step.status === 202 ? 'read' : 'confirm'}`
          : (MONEY_STEPS[step.operation] ?? itemStep(step));
      if (action === undefined || step.status === null) continue;
      const found = await rowsOf(step.correlation_id, action);
      if (step.status >= 300) {
        expect(found, `${step.step}: refused`).toEqual([]);
        continue;
      }
      checked.add(step.operation);
      expect(
        found.map((one) => one.actor_id),
        step.step,
      ).toEqual([step.actor_user_id]);
      if (step.actor.startsWith('named-engineer')) {
        expect(found[0]?.reason, step.step).toBe(REASON);
      }
    }
    expect([...checked].sort()).toEqual(
      [
        ...Object.keys(MONEY_STEPS),
        'reconcilePayment',
        'reconcilePayout',
        'settleReconciliationItemOutside',
      ].sort(),
    );

    // `recorded_at` has whole milliseconds and `id` is random, so two events of one change can tie:
    // a tie is read in the order the change appends them. Events of different instants keep theirs.
    const SAME_INSTANT_ORDER = [
      'payment_created',
      'payment_authorized',
      'payment_captured',
      'reconciliation_exception_created',
      'payment_capture_failed',
      'refund_requested',
      'refund_completed',
      'payout_eligible',
      'payout_held',
      'payout_failed',
      'payout_released',
      'payout_paid',
    ];
    const eventsOf = async (job: Job) =>
      (
        await sql<{ name: string }>(
          `SELECT event_type || '@' || event_version AS name FROM platform.outbox_events
            WHERE event_type LIKE 'fixora.commerce.%'
              AND (aggregate_id = $1 OR payload_json->>'payment_id' = $1::text
                   OR aggregate_id IN (SELECT id FROM commerce.payouts WHERE payment_id = $1))
            ORDER BY recorded_at, array_position($2::text[], event_type), id`,
          [job.paymentId, `{${SAME_INSTANT_ORDER.map((name) => `${COM}${name}`).join(',')}}`],
        )
      ).map((one) => one.name.replace(COM, ''));
    const seen = Object.fromEntries(
      await Promise.all(
        [A, B, C, D, E, F].map(async (job) => [job.name, await eventsOf(job)] as const),
      ),
    );
    note('the Commerce events of each job', 'outbox', 'read', JSON.stringify(seen));
    const HELD_PAYOUT = ['payout_eligible@1', 'payout_held@1'];
    expect(seen).toEqual({
      // two holds: the first price, then the raise after the approved change
      A: [
        'payment_created@1',
        'payment_authorized@1',
        'payment_authorized@1',
        'payment_captured@1',
        ...HELD_PAYOUT,
        'payout_released@1',
        'payout_paid@1',
      ],
      // refunded in full: no contractor is owed anything
      B: [
        'payment_created@1',
        'payment_authorized@1',
        'payment_captured@1',
        'refund_requested@1',
        'refund_completed@1',
        'refund_requested@1',
        'refund_completed@1',
      ],
      // the declined charge, then the refused payout; the payout is reported sent once, for the second request
      C: [
        'payment_created@1',
        'payment_authorized@1',
        'reconciliation_exception_created@2',
        'payment_capture_failed@1',
        'payment_captured@1',
        ...HELD_PAYOUT,
        'payout_failed@1',
        'payout_released@1',
        'payout_paid@1',
      ],
      // the timeout, then the report of another amount
      D: [
        'payment_created@1',
        'reconciliation_exception_created@2',
        'payment_authorized@1',
        'payment_captured@1',
        'reconciliation_exception_created@2',
      ],
      // the lost charge; the payout reported failed; the second payout, lost, reported paid,
      // and confirmed by a person (the item that records the confirmation)
      E: [
        'payment_created@1',
        'payment_authorized@1',
        'reconciliation_exception_created@2',
        'payment_captured@1',
        ...HELD_PAYOUT,
        'payout_released@1',
        'payout_failed@1',
        'reconciliation_exception_created@2',
        'payout_released@1',
        'reconciliation_exception_created@2',
        'reconciliation_exception_created@2',
        'payout_paid@1',
      ],
      // the lost refund, then the declined one and its second try
      F: [
        'payment_created@1',
        'payment_authorized@1',
        'payment_captured@1',
        'refund_requested@1',
        'reconciliation_exception_created@2',
        'refund_completed@1',
        'refund_requested@1',
        'reconciliation_exception_created@2',
        'refund_requested@1',
        'refund_completed@1',
      ],
    });

    await until(
      'the worker to publish every event',
      async () =>
        (await sql('SELECT 1 FROM platform.outbox_events WHERE published_at IS NULL LIMIT 1'))
          .length === 0,
    );
  });

  test('12. no card number, secret, provider reference or street address in any log line of the API, the webhook route or the worker, any event or any audit row of the run; the scan finds a planted one', async () => {
    scenario = '12 scan';
    const kept = {
      audit: JSON.stringify(
        await sql(
          'SELECT action, reason, before_summary, after_summary FROM platform.audit_events',
        ),
      ),
      events: JSON.stringify(
        await sql('SELECT event_type, payload_json, metadata_json FROM platform.outbox_events'),
      ),
      apiLogs: JSON.stringify(a().sink.records),
      workerLogs: w().text(),
      evidence: JSON.stringify(evidence),
    };
    const findings = (text: string): string[] => [
      ...[...references, WEBHOOK_SECRET, 'pm_vs007_refused', ADDRESS.line1].filter((one) =>
        text.includes(one),
      ),
      ...keptKeyShapes(text),
      // a card number: 13 to 19 digits on their own, passing the card check sum
      ...[...text.matchAll(/(?<![\w-])\d{13,19}(?![\w-])/g)]
        .map((m) => m[0])
        .filter((digits) => luhn(digits)),
    ];
    for (const [name, text] of Object.entries(kept)) {
      expect(text.length, name).toBeGreaterThan(100);
      expect(findings(text), name).toEqual([]);
    }
    // the provider errors of the forced failures carried these; each would be found
    for (const planted of [only([...references]), ...LEAKING_VALUES]) {
      expect(findings(`${kept.audit} "${planted}"`), planted).not.toEqual([]);
    }
  });

  test('13. the evidence table: actor, step and outcome for every hop (printed for the completion record)', () => {
    const lines = evidence.map(
      (e) =>
        `${String(e.n).padStart(3)} | ${e.scenario} | ${e.step} | ${e.actor} | ${e.operation} | ${String(e.status ?? '-')}${e.code === null ? '' : ` ${e.code}`} | ${e.outcome} | ${e.at}`,
    );
    process.stdout.write(
      `FIX-VS-007 part 1 evidence (${String(evidence.length)} hops)\n${lines.join('\n')}\n`,
    );
    const file = process.env.VS007_EVIDENCE_FILE;
    if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
    expect(evidence.length).toBeGreaterThan(100);
  });
});

/** The card check sum (Luhn): a long number that is not a card number is not reported. */
function luhn(digits: string): boolean {
  const sum = digits
    .split('')
    .reverse()
    .reduce((total, digit, index) => {
      const value = Number(digit) * (index % 2 === 1 ? 2 : 1);
      return total + (value > 9 ? value - 9 : value);
    }, 0);
  return sum % 10 === 0;
}
