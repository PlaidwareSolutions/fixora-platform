import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import { PROVISIONAL_CLOSE_REASONS } from '@fixora/domain-service-execution/application';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createQueueConnection } from '@fixora/platform-queues';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { cancelledDuringTheVisit } from './test-support/cancelled-visit.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from './test-support/supply-world.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';
import { SAMPLE_MINIMUM_PRICE } from './test-support/minimum-price.js';
import { visitDayHasCome } from './test-support/visit-day.js';

/**
 * FIX-VS-005 Part 1 (plan `docs/implementation/FIX-VS-005-plan.md`): the server-side proof of the
 * first half of the Phase G exit gate. An arrived technician (reached as FIX-VS-004 reaches one)
 * accepts the work order the worker's consumer created, records a finding kept apart from the AI
 * hypothesis, confirms the scope, starts, records a task and a part, uploads evidence through the
 * storage contract and completes; the worker's Fulfillment consumer ends the assignment and the
 * technician's customer-data access with it (OD-W5-11 option A). Over the real HTTP pipeline, a real
 * PostgreSQL, the real Customer & Identity `Authorizer`, the REAL Marketplace Fulfillment and Service
 * Execution compositions (the production completion-evidence policy adapter over a real Trust & Risk
 * facade), the real outbox and a real `fixora-worker` process over a real Redis (BullMQ). Each actor
 * acts only through its own session. The hostile paths follow: fail-closed completion with no policy
 * version, completion with evidence missing, two confirmations and two completions at once, duplicate
 * delivery through the real dispatcher, the assignment-end hand-off, and a forced failure the
 * automation cannot resolve, which a named person resolves through the staff routes (OD-W5-02).
 *
 * Fixture data only: the policy VERSIONS are test fixtures authored through Trust & Risk's own
 * commands (OD-W5-08 supplies no evidence list; the value is the FIX-SVC-002 review M4 test value),
 * the close reasons are the provisional list every deployable composes (OD-SVC-003-03 option D,
 * founder round 25), codes are opaque, no name or address is real. No payment exists anywhere in the run; the one amount is the fixture price every
 * scope must carry since FIX-TECH-021 (OD-SVC-006-02 option B, founder round 21), which the
 * requirement's "no price" rule predates (plan section 5); test 8c pins that it appears nowhere else.
 *
 * Needs `pnpm build` (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a dedicated
 * test database and `REDIS_URL`.
 */

const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const ZIP_COVERED = ADDRESS.postal_code; // a fixture ZIP, not a pilot ZIP
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SVC = 'fixora.service_execution.';
const FINDING = 'VS005 fixture finding: the trap is cracked at the joint.';
/**
 * FIX-TECH-021 D-1 (OD-SVC-006-02 option B, founder round 21): every scope version carries the
 * technician's price, so no work order reaches completion without one. TEST DATA (the FIX-VS-010 and
 * FIX-SVC-002 review M4 fixture); plan section 5, the conflict with business rule 4.
 */
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const FIXTURE_PRICE = { total: usd(12550), lines: [{ kind: 'LABOR', amount: usd(12550) }] };
/** The operations whose answers carry the scope's own price (and nothing else of the run). */
const SCOPE_PRICE_OPERATIONS = new Set([
  'confirmScopeV2',
  'getCurrentScope',
  'getCurrentScopeAsTechnician',
  'getScopeHistory',
  'getScopeHistoryAsTechnician',
]);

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

describe('FIX-VS-005 part 1: service execution end to end (server side)', () => {
  let api: IdentityApi | undefined;
  let worker: WorkerProcess | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const w = (): WorkerProcess => {
    if (worker === undefined) throw new Error('worker not created');
    return worker;
  };
  let world: SupplyWorld;
  let staff: Person;
  let diagnosis: DiagnosisActors;
  let owner: { principal: Principal; userId: string };
  let owner2: { principal: Principal; userId: string };
  let stranger: Person;
  let caseId = '';
  let skillId = '';
  let companyA: Awaited<ReturnType<SupplyWorld['company']>>;
  let companyB: Awaited<ReturnType<SupplyWorld['company']>>;
  const roster = new Map<string, { person: Person; name: string; company: 'A' | 'B' }>();
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const evidence: Evidence[] = [];
  /** Every response body of the run, by operation, for the no-amount scan (business rule 4). */
  const bodies: { operation: string; body: string }[] = [];
  /** The operations outside the scope ones whose answers carried an amount (8c; its control in 8e). */
  const outsideScope = (list: readonly { operation: string; body: string }[]): string[] => [
    ...new Set(
      list
        .filter((b) => /amount_minor|"currency"/.test(b.body))
        .map((b) => b.operation)
        .filter((op) => !SCOPE_PRICE_OPERATIONS.has(op)),
    ),
  ];
  let scenario = 'setup';

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);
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
    bodies.push({ operation: operationId, body: JSON.stringify(result.body) });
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
  const nobody: Who = { principal: undefined, name: 'anonymous' };
  const strangerActor = (): Who => ({
    principal: stranger.principal,
    name: 'stranger',
    userId: stranger.userId,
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
        reason: 'fixture version for the FIX-VS-005 proof',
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
        reason: 'fixture version for the FIX-VS-005 proof',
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
    await sql('INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)', [
      ref.id,
      skillId,
    ]);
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
  /** A block the server offers for the case that no earlier request of this file took (FIX-VS-004). */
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

  interface Visit {
    requestId: string;
    technicianId: string;
    assignmentId: string;
    appointmentId: string;
  }

  /** Every request booked so far: one case is booked several times, and each booking names the earlier ones. */
  const bookedRequests: string[] = [];

  /** Book, match, offer, accept, schedule, en route, arrive: every hop through its actor's own route. */
  async function arrivedTechnician(prefix: string, days: number): Promise<Visit> {
    const window = await offeredBlock(days);
    const booked = await act(
      `${prefix}: homeowner books from the published result`,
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
    for (const [operationId, suffix] of [
      ['startMatching', 'start-matching'],
      ['generateMatchCandidates', 'generate-candidates'],
    ] as const) {
      ok(
        await act(
          `${prefix}: ops ${suffix}`,
          engineer(),
          operationId,
          'POST',
          `/manage/service-requests/${requestId}/${suffix}`,
        ),
      );
    }
    const offered = await act(
      `${prefix}: ops offers the next candidate`,
      engineer(),
      'offerJob',
      'POST',
      `/manage/service-requests/${requestId}/offer`,
    );
    ok(offered);
    const offerId = (offered.data.offer as { id: string }).id;
    const [row] = await sql<{ technician_id: string }>(
      'SELECT technician_id FROM fulfillment.job_offers WHERE id = $1',
      [offerId],
    );
    const technicianId = row?.technician_id ?? '';
    const t = techActor(technicianId);
    ok(
      await act(
        `${prefix}: technician accepts the offer`,
        t,
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${offerId}/accept`,
      ),
    );
    const scheduled = await act(
      `${prefix}: technician schedules the visit`,
      t,
      'scheduleAppointment',
      'POST',
      `/technician/service-requests/${requestId}/appointment`,
      { starts_at: window.starts_at, ends_at: iso(2 * HOUR, Date.parse(window.starts_at)) },
    );
    ok(scheduled, 201);
    const appointmentId = (scheduled.data.appointment as { id: string }).id;
    await visitDayHasCome(sql, appointmentId);
    for (const [operationId, suffix] of [
      ['markTechnicianEnRoute', 'en-route'],
      ['markTechnicianArrived', 'arrived'],
    ] as const) {
      ok(
        await act(
          `${prefix}: technician marks ${suffix}`,
          t,
          operationId,
          'POST',
          `/technician/appointments/${appointmentId}/${suffix}`,
        ),
      );
    }
    const [assignment] = await sql<{ id: string }>(
      'SELECT id FROM fulfillment.assignments WHERE service_request_id = $1 AND ended_at IS NULL',
      [requestId],
    );
    return { requestId, technicianId, assignmentId: assignment?.id ?? '', appointmentId };
  }

  // ---- reading the records -------------------------------------------------------------------
  const workOrderOfAssignment = async (assignmentId: string) =>
    (
      await sql<{ id: string; version: number; state: string }>(
        'SELECT id, version, state FROM service.work_orders WHERE assignment_id = $1',
        [assignmentId],
      )
    )[0];
  /** What a work order may have changed: its row, every child row, its events, audit and refusals. */
  async function fingerprint(workOrderId: string): Promise<string> {
    const q = (text: string) => sql(text, [workOrderId]);
    return JSON.stringify({
      workOrder: await q('SELECT state, version FROM service.work_orders WHERE id = $1'),
      findings: await q(
        'SELECT id FROM service.technician_findings WHERE work_order_id = $1 ORDER BY id',
      ),
      scopes: await q('SELECT id FROM service.scope_versions WHERE work_order_id = $1 ORDER BY id'),
      confirmations: await q(
        'SELECT count(*)::int AS n FROM service.scope_confirmations c JOIN service.scope_versions v ON v.id = c.scope_version_id WHERE v.work_order_id = $1',
      ),
      tasks: await q('SELECT id FROM service.work_tasks WHERE work_order_id = $1 ORDER BY id'),
      parts: await q('SELECT id FROM service.installed_parts WHERE work_order_id = $1 ORDER BY id'),
      evidence: await q(
        'SELECT id, processing_status FROM service.completion_evidence WHERE work_order_id = $1 ORDER BY id',
      ),
      completions: await q(
        'SELECT count(*)::int AS n FROM service.technician_completions WHERE work_order_id = $1',
      ),
      refusals: await q(
        'SELECT count(*)::int AS n FROM service.refused_completions WHERE work_order_id = $1',
      ),
      outbox: await q(
        "SELECT count(*)::int AS n FROM platform.outbox_events WHERE aggregate_id = $1 OR payload_json->>'work_order_id' = $1::text",
      ),
      audit: await q('SELECT count(*)::int AS n FROM platform.audit_events WHERE resource_id = $1'),
    });
  }
  /** The Service Execution events about a work order, oldest first, without the prefix. */
  const serviceEvents = async (workOrderId: string): Promise<string[]> =>
    (
      await sql<{ event_type: string }>(
        `SELECT event_type FROM platform.outbox_events
          WHERE (aggregate_id = $1 OR payload_json->>'work_order_id' = $1::text) AND event_type LIKE 'fixora.service_execution.%'
          ORDER BY recorded_at, id`,
        [workOrderId],
      )
    ).map((r) => r.event_type.replace(SVC, ''));
  /** Every page of a staff list, through its keyset cursor. */
  async function staffList(
    step: string,
    operationId: string,
    path: string,
    key: string,
    who: Who = engineer(),
  ): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    let after: string | null = null;
    do {
      const page = await act(
        step,
        who,
        operationId,
        'GET',
        `${path}${after === null ? '' : `?after=${after}`}`,
      );
      ok(page);
      rows.push(...(page.data[key] as Record<string, unknown>[]));
      after = (page.data.next_after as string | null | undefined) ?? null;
    } while (after !== null);
    return rows;
  }

  // ---- the worker and its queue ----------------------------------------------------------------
  /**
   * Removes every BullMQ key of the development queue prefix in the suite's Redis. Safe only when no
   * other Redis-using suite shares that Redis database at the same time: `vitest.integration.config.ts`
   * asks for two workers, and `effectiveWorkers` (`@fixora/test-utils`) falls back to ONE worker unless
   * `FIXORA_INTEGRATION_REDIS_ISOLATION=1` gives each worker its own Redis database (as CI sets), the
   * same guarantee FIX-VS-004 and FIX-VS-010 rely on.
   */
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
      ]),
      serviceExecution: {
        policy: 'real',
        objectStore: store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
        // OD-SVC-003-03 option D (founder round 25): the provisional list, as bootstrap composes it
        closeReasons: PROVISIONAL_CLOSE_REASONS,
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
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
    owner2 = person(diagnosis.actors.stranger);
    stranger = await activeUser(a());
    const trade = await sql<{ id: string }>(
      `INSERT INTO supply.trades (trade_code) VALUES ('PLUMBING')
         ON CONFLICT (trade_code) DO UPDATE SET trade_code = EXCLUDED.trade_code RETURNING id`,
    );
    caseId = (await publishedCase(a(), diagnosis, undefined, 'PLUMBING')).caseId;
    const skill = await sql<{ id: string }>(
      `INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_GENERAL') RETURNING id`,
      [trade[0]?.id ?? ''],
    );
    skillId = skill[0]?.id ?? '';
    companyA = await world.company();
    companyB = await world.company();
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    await w().start();
  }, 180_000);

  afterAll(async () => {
    try {
      await worker?.stop();
    } finally {
      await api?.close();
      await queueKeys();
    }
  });

  // =================================================================================================
  // 1. fixtures
  // =================================================================================================
  test('1. fixtures: the Wave 4 policy versions through Trust & Risk (no completion-evidence version yet), four technicians (two companies) through the real onboarding path, coverage', async () => {
    scenario = '1 fixtures';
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
    // G-SVC-006-1: a SAMPLE minimum job price, marked as a placeholder (OD-W6-05), so the journey meets the rule
    await activatePolicy('service.minimum-job-price', { ...SAMPLE_MINIMUM_PRICE });
    await activatePolicy('fulfillment.eligibility-freshness', {
      eligibilityFindingMaxAgeSeconds: 300,
    });
    await technician(companyA, 'technician-A1');
    await technician(companyA, 'technician-A2');
    await technician(companyB, 'technician-B1');
    await technician(companyB, 'technician-B2');
    await setCoverage([ZIP_COVERED]);
    expect(roster.size).toBe(4);
    // OD-W5-08 fail closed: no completion-evidence version exists before test 2e activates one
    expect(
      await sql(
        "SELECT 1 FROM risk.policy_versions v JOIN risk.policy_definitions d ON d.id = v.policy_definition_id WHERE d.name = 'service.completion-evidence'",
      ),
    ).toEqual([]);
  });

  // =================================================================================================
  // 2. the journey
  // =================================================================================================
  let visit: Visit = { requestId: '', technicianId: '', assignmentId: '', appointmentId: '' };
  let workOrderId = '';
  let version = 0;
  let scopeVersionId = '';
  const base = () => `/technician/work-orders/${workOrderId}`;
  const t = () => techActor(visit.technicianId);

  test("2a. work order: an arrived technician; the worker's TECHNICIAN_ASSIGNED consumer creates exactly one work order; the homeowner and the assignee read it, nobody else", async () => {
    scenario = '2 journey';
    visit = await arrivedTechnician('journey', 3);
    expect(visit.assignmentId).not.toBe('');
    // FIX-SVC-004 D-7: the real worker's consumer creates the work order of the assignment
    await until(
      "the worker's TECHNICIAN_ASSIGNED consumer to create the work order",
      async () => (await workOrderOfAssignment(visit.assignmentId)) !== undefined,
    );
    const made = await workOrderOfAssignment(visit.assignmentId);
    workOrderId = made?.id ?? '';
    version = made?.version ?? 0;
    expect(made?.state).toBe('CREATED');
    note(
      'the worker creates the work order',
      'service-execution.technician-assigned',
      'CreateWorkOrder',
      'CREATED',
    );
    const [created] = await sql<{ actor_type: string; actor_id: string; causation_id: string }>(
      "SELECT actor_type, actor_id, causation_id::text FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.service_execution.work_order_created'",
      [workOrderId],
    );
    const [assigned] = await sql<{ id: string }>(
      "SELECT id FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.marketplace_fulfillment.technician_assigned'",
      [visit.assignmentId],
    );
    expect(created).toEqual({
      actor_type: 'system',
      actor_id: systemActorId('service-execution.technician-assigned'),
      causation_id: assigned?.id,
    });
    // the OD-W5-02 staff route returns the same one work order, unchanged (no second)
    const again = await act(
      'named engineer asks for the work order of the assignment',
      engineer(),
      'createWorkOrder',
      'POST',
      '/manage/work-orders',
      { assignment_id: visit.assignmentId },
    );
    ok(again);
    expect((again.data.work_order as { id: string }).id).toBe(workOrderId);
    expect(
      await sql('SELECT 1 FROM service.work_orders WHERE service_request_id = $1', [
        visit.requestId,
      ]),
    ).toHaveLength(1);
    // the homeowner lists and reads it; the assignee reads it
    const listed = await act(
      'homeowner lists the work orders of the request',
      homeowner1(),
      'listWorkOrdersForServiceRequest',
      'GET',
      `/service-requests/${visit.requestId}/work-orders`,
    );
    ok(listed);
    expect(JSON.stringify(listed.data)).toContain(workOrderId);
    const read = await act(
      'homeowner reads the work order',
      homeowner1(),
      'getWorkOrder',
      'GET',
      `/work-orders/${workOrderId}`,
      undefined,
      (r) => `work order ${String(r.data.state)}`,
    );
    ok(read);
    expect(read.data.state).toBe('CREATED');
    ok(
      await act('technician reads the work order', t(), 'getWorkOrderAsTechnician', 'GET', base()),
    );
    // cross-actor reads: the homeowner path refuses the other household and the stranger alike
    const outsiders = [
      await act(
        'other homeowner reads the work order',
        homeowner2(),
        'getWorkOrder',
        'GET',
        `/work-orders/${workOrderId}`,
      ),
      await act(
        'stranger reads the work order',
        strangerActor(),
        'getWorkOrder',
        'GET',
        `/work-orders/${workOrderId}`,
      ),
      await act(
        'technician reads the homeowner work order route',
        t(),
        'getWorkOrder',
        'GET',
        `/work-orders/${workOrderId}`,
      ),
    ];
    for (const r of outsiders) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(outsiders);
    // the technician path refuses a colleague, another company's technician, the homeowner, a stranger
    const techOutsiders = [
      await act(
        'colleague reads the work order',
        techActor(colleagueOf(visit.technicianId)),
        'getWorkOrderAsTechnician',
        'GET',
        base(),
      ),
      await act(
        'technician of another company reads the work order',
        techActor(foreignOf(visit.technicianId)),
        'getWorkOrderAsTechnician',
        'GET',
        base(),
      ),
      await act(
        'homeowner reads the technician work order',
        homeowner1(),
        'getWorkOrderAsTechnician',
        'GET',
        base(),
      ),
      await act(
        'stranger reads the technician work order',
        strangerActor(),
        'getWorkOrderAsTechnician',
        'GET',
        base(),
      ),
    ];
    for (const r of techOutsiders) expect(r.status).toBe(403);
    allIdentical(techOutsiders);
    refused(
      await act(
        'anonymous reads the work order',
        nobody,
        'getWorkOrder',
        'GET',
        `/work-orders/${workOrderId}`,
      ),
      401,
      'AUTH_REQUIRED',
    );
  });

  let briefBefore = '';
  let diagnosisBefore = '';
  test('2b. accept and finding: only the assignee accepts and records; the technician-confirmed finding is kept apart from the AI hypothesis, which it never changes', async () => {
    const before = await fingerprint(workOrderId);
    const tries = [
      await act(
        'colleague accepts the work order',
        techActor(colleagueOf(visit.technicianId)),
        'acceptWorkOrder',
        'POST',
        `${base()}/accept`,
        { expected_version: version },
      ),
      await act(
        'technician of another company accepts the work order',
        techActor(foreignOf(visit.technicianId)),
        'acceptWorkOrder',
        'POST',
        `${base()}/accept`,
        { expected_version: version },
      ),
      await act(
        'homeowner accepts the work order',
        homeowner1(),
        'acceptWorkOrder',
        'POST',
        `${base()}/accept`,
        { expected_version: version },
      ),
      await act(
        'stranger accepts the work order',
        strangerActor(),
        'acceptWorkOrder',
        'POST',
        `${base()}/accept`,
        { expected_version: version },
      ),
    ];
    for (const r of tries) expect(r.status).toBe(403);
    allIdentical(tries);
    expect(await fingerprint(workOrderId)).toBe(before);
    const accepted = await act(
      'technician accepts the work order',
      t(),
      'acceptWorkOrder',
      'POST',
      `${base()}/accept`,
      { expected_version: version },
      (r) => `work order ${String((r.data.work_order as { state?: string }).state)}`,
    );
    ok(accepted);
    version = (accepted.data.work_order as { version: number }).version;
    // the AI hypothesis, as the technician reads it: preliminary, never technician-confirmed
    const brief = await act(
      'technician reads the diagnostic brief (the AI hypothesis)',
      t(),
      'getTechnicianDiagnosticBrief',
      'GET',
      `/technician/service-requests/${visit.requestId}/diagnostic-brief`,
    );
    ok(brief);
    expect(brief.data).toMatchObject({ label: 'PRELIMINARY', technician_confirmed: false });
    briefBefore = JSON.stringify(brief.data);
    const diagnosisRows = () =>
      sql(
        `SELECT (SELECT row_to_json(c)::text FROM diagnosis.diagnostic_cases c WHERE c.id = $1) AS case_row,
                (SELECT count(*)::int FROM platform.outbox_events WHERE aggregate_id = $1) AS events`,
        [caseId],
      );
    diagnosisBefore = JSON.stringify(await diagnosisRows());
    const recorded = await act(
      'technician records a finding',
      t(),
      'recordTechnicianFinding',
      'POST',
      `${base()}/findings`,
      { expected_version: version, description: FINDING, observed_at: new Date().toISOString() },
      (r) => `finding ${String((r.data.finding as { source_type?: string }).source_type)}`,
    );
    ok(recorded);
    version = (recorded.data.work_order as { version: number }).version;
    expect(recorded.data.finding).toMatchObject({
      source_type: 'TECHNICIAN_CONFIRMED',
      description: FINDING,
    });
    // the finding is the technician's record only: the brief and the diagnosis are exactly as before
    const after = await act(
      'technician reads the diagnostic brief again',
      t(),
      'getTechnicianDiagnosticBrief',
      'GET',
      `/technician/service-requests/${visit.requestId}/diagnostic-brief`,
    );
    expect(JSON.stringify(after.data)).toBe(briefBefore);
    expect(JSON.stringify(after.data)).not.toContain(FINDING);
    expect(JSON.stringify(await diagnosisRows())).toBe(diagnosisBefore);
    const findings = await act(
      'technician reads the findings',
      t(),
      'getTechnicianFindings',
      'GET',
      `${base()}/findings`,
    );
    ok(findings);
    expect(
      (findings.data.findings as { source_type: string; description: string }[]).map((f) => [
        f.source_type,
        f.description,
      ]),
    ).toEqual([['TECHNICIAN_CONFIRMED', FINDING]]);
    // the household reads findings only once the work is completed (FIX-HO-014 D-2)
    refused(
      await act(
        'homeowner reads the findings before completion',
        homeowner1(),
        'getTechnicianFindingsAsHomeowner',
        'GET',
        `/work-orders/${workOrderId}/findings`,
      ),
      403,
      'AUTH_FORBIDDEN',
    );
  });

  test('2c (4a). scope: two confirmations at once with one version, exactly one wins and the loser is told the truth; the scope carries the fixture price only (FIX-TECH-021) and an unpriced one is refused', async () => {
    scenario = '4 concurrency (scope)';
    const before = await fingerprint(workOrderId);
    // FIX-TECH-021 D-1: a scope without a price is refused and writes nothing
    refused(
      await act(
        'technician confirms the scope without a price',
        t(),
        'confirmScope',
        'POST',
        `${base()}/scope/confirm`,
        { expected_version: version, work_description: 'Clear the line.' },
      ),
      409,
      'SERVICE_PRECONDITION_NOT_MET',
    );
    expect(await fingerprint(workOrderId)).toBe(before);
    const results = await Promise.all(
      ['Clear the line.', 'Clear the line and reseat the trap.'].map((description) =>
        act(
          'technician confirms the scope (simultaneous)',
          t(),
          'confirmScopeV2',
          'POST',
          `${base()}/scope/confirm/v2`,
          { expected_version: version, work_description: description, price: FIXTURE_PRICE },
          (r) =>
            `work order ${String((r.data.work_order as { state?: string } | undefined)?.state)}`,
        ),
      ),
    );
    const winners = results.filter((r) => r.status === 200);
    const losers = results.filter((r) => r.status !== 200);
    expect([winners.length, losers.length], JSON.stringify(results.map((r) => r.body))).toEqual([
      1, 1,
    ]);
    const loser = only(losers);
    refused(loser, 409, 'VERSION_CONFLICT');
    const won = only(winners);
    scopeVersionId = (won.data.scope_version as { id: string }).id;
    version = (won.data.work_order as { version: number }).version;
    expect(won.data.scope_version).toMatchObject({ price: FIXTURE_PRICE, version_number: 1 });
    // the stored truth: one scope version, one confirmation, one SCOPE_CONFIRMED, one price
    expect(
      await sql('SELECT id FROM service.scope_versions WHERE work_order_id = $1', [workOrderId]),
    ).toEqual([{ id: scopeVersionId }]);
    expect((await serviceEvents(workOrderId)).filter((e) => e === 'scope_confirmed')).toHaveLength(
      1,
    );
    expect(
      await sql('SELECT 1 FROM service.scope_version_prices WHERE scope_version_id = $1', [
        scopeVersionId,
      ]),
    ).toHaveLength(1);
    expect(await fingerprint(workOrderId)).not.toBe(before);
    // ConfirmScope ran the visit moves already due: the work order caught up with the ARRIVED visit
    expect((await workOrderOfAssignment(visit.assignmentId))?.state).toBe('ARRIVED');
    // the loser re-reads and sees the confirmed scope (honest state); its stale retry is refused
    const scope = await act(
      'technician reads the current scope',
      t(),
      'getCurrentScopeAsTechnician',
      'GET',
      `${base()}/scope`,
    );
    ok(scope);
    const stale = await act(
      'technician confirms again with the stale version',
      t(),
      'confirmScopeV2',
      'POST',
      `${base()}/scope/confirm/v2`,
      { expected_version: version - 1, work_description: 'Again.', price: FIXTURE_PRICE },
    );
    refused(stale, 409, 'VERSION_CONFLICT');
    // the homeowner reads the scope the technician confirmed, with its price (the request's creator)
    const seen = await act(
      'homeowner reads the current scope',
      homeowner1(),
      'getCurrentScope',
      'GET',
      `/work-orders/${workOrderId}/scope`,
    );
    ok(seen);
    scenario = '2 journey';
  });

  let taskId = '';
  test('2d. start, task and part: only the assignee; a part carries no price field (a priced body is refused and writes nothing)', async () => {
    const started = await act(
      'technician starts the work',
      t(),
      'startWork',
      'POST',
      `${base()}/start`,
      { expected_version: version },
      (r) => `work order ${String((r.data.work_order as { state?: string }).state)}`,
    );
    ok(started);
    version = (started.data.work_order as { version: number }).version;
    expect((started.data.work_order as { state: string }).state).toBe('IN_PROGRESS');
    const before = await fingerprint(workOrderId);
    const taskBody = {
      expected_version: version,
      scope_version_id: scopeVersionId,
      description: 'Replaced the cracked trap.',
      completed_at: new Date().toISOString(),
    };
    const tries = [
      await act(
        'colleague records a task',
        techActor(colleagueOf(visit.technicianId)),
        'recordWorkTask',
        'POST',
        `${base()}/tasks`,
        taskBody,
      ),
      await act(
        'homeowner records a task',
        homeowner1(),
        'recordWorkTask',
        'POST',
        `${base()}/tasks`,
        taskBody,
      ),
    ];
    for (const r of tries) expect(r.status).toBe(403);
    allIdentical(tries);
    expect(await fingerprint(workOrderId)).toBe(before);
    const task = await act(
      'technician records a task',
      t(),
      'recordWorkTask',
      'POST',
      `${base()}/tasks`,
      taskBody,
    );
    ok(task);
    version = (task.data.work_order as { version: number }).version;
    taskId = (task.data.work_task as { id: string }).id;
    const part = {
      expected_version: version,
      description: 'P-trap (fixture part)',
      quantity: 1,
      installed_at: new Date().toISOString(),
      work_task_id: taskId,
    };
    const beforePart = await fingerprint(workOrderId);
    const priced = await act(
      'technician records a part with a price field',
      t(),
      'recordInstalledPart',
      'POST',
      `${base()}/parts`,
      { ...part, unit_price: { amount_minor: 1, currency: 'USD' } },
    );
    expect(priced.status).toBe(400);
    expect(await fingerprint(workOrderId)).toBe(beforePart);
    const recorded = await act(
      'technician records the installed part',
      t(),
      'recordInstalledPart',
      'POST',
      `${base()}/parts`,
      part,
    );
    ok(recorded);
    version = (recorded.data.work_order as { version: number }).version;
    const parts = await act(
      'technician reads the parts',
      t(),
      'getInstalledPartsAsTechnician',
      'GET',
      `${base()}/parts`,
    );
    ok(parts);
    expect(parts.data.parts).toMatchObject([{ description: 'P-trap (fixture part)', quantity: 1 }]);
  });

  let refusalCorrelation = '';
  test('2e. fail closed (OD-W5-08): with no completion-evidence version the completion is refused, recorded for a person, listed for the named engineer only; nobody can force it; then the version is activated through Trust & Risk', async () => {
    scenario = '7 forced failure (completion undecidable)';
    const check = await act(
      'technician reads what completion needs',
      t(),
      'getCompletionEvidence',
      'GET',
      `${base()}/evidence`,
    );
    ok(check);
    expect([check.data.can_complete_work, check.data.completion_check]).toEqual([
      false,
      { status: 'CONDITIONS_UNCONFIGURED', missing_kinds: [], required_evidence: [] },
    ]);
    const before = JSON.parse(await fingerprint(workOrderId)) as Record<string, unknown>;
    const refusal = await act(
      'technician completes with no active completion-evidence version',
      t(),
      'completeWork',
      'POST',
      `${base()}/complete`,
      { expected_version: version },
    );
    refused(refusal, 422, 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED');
    refusalCorrelation = String(only(evidence.slice(-1)).correlation_id);
    // FIX-SVC-007 D-4: the refusal wrote exactly one refused-completion record and nothing else
    const after = JSON.parse(await fingerprint(workOrderId)) as Record<string, unknown>;
    expect(after.refusals).toEqual([{ n: 1 }]);
    expect({ ...after, refusals: null }).toEqual({ ...before, refusals: null });
    expect((await workOrderOfAssignment(visit.assignmentId))?.state).toBe('IN_PROGRESS');
    // the named engineer reads it on the staff list (OD-W5-02); only staff may
    const rows = await staffList(
      'named engineer lists the refused completions',
      'listRefusedCompletions',
      '/manage/refused-completions',
      'refused_completions',
    );
    const mine = rows.filter((r) => r.work_order_id === workOrderId);
    expect(mine).toEqual([
      expect.objectContaining({
        service_request_id: visit.requestId,
        work_order_state: 'IN_PROGRESS',
        refusal_code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
        basis: 'NO_ACTIVE_VERSION',
        policy_decision_id: null,
      }),
    ]);
    expect(JSON.stringify(mine)).not.toContain(visit.technicianId);
    expect(JSON.stringify(mine)).not.toContain(visit.assignmentId);
    for (const who of [t(), homeowner1()]) {
      refused(
        await act(
          `${who.name} lists the refused completions`,
          who,
          'listRefusedCompletions',
          'GET',
          '/manage/refused-completions',
        ),
        403,
        'AUTH_FORBIDDEN',
      );
    }
    // what the person's routes do NOT offer: the sign-off has no edge out of IN_PROGRESS (the state
    // machine refuses it), the technician route refuses a caller with no technician identity, and the
    // stranded close refuses a work order whose assignment is still live (OD-SVC-003-05 option A)
    const forcedBefore = await fingerprint(workOrderId);
    const forced = await act(
      'named engineer records a sign-off on the refused work order',
      engineer(),
      'recordCustomerSignoff',
      'POST',
      `/manage/work-orders/${workOrderId}/customer-signoff`,
      {
        expected_version: version,
        instruction_reference: 'By phone (fixture).',
        instruction_received_at: new Date().toISOString(),
      },
    );
    refused(forced, 409, 'SERVICE_INVALID_STATE_TRANSITION');
    expect(
      (
        await act(
          'named engineer completes as the technician',
          engineer(),
          'completeWork',
          'POST',
          `${base()}/complete`,
          { expected_version: version },
        )
      ).status,
    ).toBe(403);
    refused(
      await act(
        'named engineer closes the live, still-assigned work order',
        engineer(),
        'closeWorkOrderAfterAssignmentEnded',
        'POST',
        `/manage/work-orders/${workOrderId}/close-after-assignment-ended`,
        { expected_version: version, reason_code: 'OTHER' },
      ),
      409,
      'SERVICE_PRECONDITION_NOT_MET',
    );
    expect(await fingerprint(workOrderId)).toBe(forcedBefore);
    // the resolution the person cannot make: a version authored, approved by a second person and
    // activated through Trust & Risk's own commands (the FIX-SVC-002 review M4 TEST value)
    await activatePolicy('service.completion-evidence', {
      minimumBeforeCount: 0,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    });
    scenario = '2 journey';
  });

  test('3. completion with the AFTER evidence missing is refused with the exact code; it writes no service row, no event and no refusal record; only the Trust & Risk deny decision is kept', async () => {
    scenario = '3 evidence missing';
    const check = await act(
      'technician reads what completion needs',
      t(),
      'getCompletionEvidence',
      'GET',
      `${base()}/evidence`,
    );
    expect(check.data.completion_check).toEqual({
      status: 'CONDITIONS_NOT_MET',
      missing_kinds: ['AFTER'],
      required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 0 }],
    });
    const before = await fingerprint(workOrderId);
    const decisionsBefore = await sql(
      "SELECT id FROM risk.policy_decisions WHERE subject_type = 'work_order' AND subject_id = $1",
      [workOrderId],
    );
    const short = await act(
      'technician completes with the AFTER evidence missing',
      t(),
      'completeWork',
      'POST',
      `${base()}/complete`,
      { expected_version: version },
    );
    refused(short, 422, 'SERVICE_COMPLETION_CONDITIONS_NOT_MET');
    expect(short.body).toMatchObject({ error: { details: { missing_kinds: ['AFTER'] } } });
    expect(await fingerprint(workOrderId)).toBe(before);
    const decisions = await sql<{ outcome: string; reason_codes: string[] }>(
      "SELECT outcome, reason_codes FROM risk.policy_decisions WHERE subject_type = 'work_order' AND subject_id = $1 ORDER BY evaluated_at",
      [workOrderId],
    );
    expect(decisions.length - decisionsBefore.length).toBe(1);
    expect(decisions.at(-1)).toEqual({ outcome: 'deny', reason_codes: ['AFTER_EVIDENCE_SHORT'] });
  });

  let evidenceId = '';
  test('2f. evidence through the storage contract: the upload is requested by the assignee only, the attach refuses an object not in the store, then verifies the stored one', async () => {
    scenario = '2 journey';
    const ask = { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 10 };
    const before = await fingerprint(workOrderId);
    const tries = [
      await act(
        'colleague asks to upload evidence',
        techActor(colleagueOf(visit.technicianId)),
        'requestCompletionEvidenceUpload',
        'POST',
        `${base()}/evidence`,
        ask,
      ),
      await act(
        'homeowner asks to upload evidence',
        homeowner1(),
        'requestCompletionEvidenceUpload',
        'POST',
        `${base()}/evidence`,
        ask,
      ),
    ];
    for (const r of tries) expect(r.status).toBe(403);
    allIdentical(tries);
    expect(await fingerprint(workOrderId)).toBe(before);
    const asked = await act(
      'technician asks to upload the after photo',
      t(),
      'requestCompletionEvidenceUpload',
      'POST',
      `${base()}/evidence`,
      ask,
    );
    ok(asked, 201);
    evidenceId = (asked.data.evidence as { id: string }).id;
    // nothing uploaded yet: the attach is refused and the evidence is not verified
    const early = await act(
      'technician attaches before the upload',
      t(),
      'attachCompletionEvidence',
      'POST',
      `${base()}/evidence/${evidenceId}/attach`,
    );
    refused(early, 409, 'SERVICE_EVIDENCE_NOT_UPLOADED');
    expect(
      (
        await act(
          'technician reads what completion needs',
          t(),
          'getCompletionEvidence',
          'GET',
          `${base()}/evidence`,
        )
      ).data.can_complete_work,
    ).toBe(false);
    // the client uploads to the storage contract's key (the in-memory store of the harness)
    store.put(`work-orders/${workOrderId}/after/${evidenceId}`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    note(
      'the client uploads the object to the storage contract key',
      'technician device',
      'objectStore.put',
      'stored',
    );
    ok(
      await act(
        'technician attaches the after photo',
        t(),
        'attachCompletionEvidence',
        'POST',
        `${base()}/evidence/${evidenceId}/attach`,
      ),
    );
    const ready = await act(
      'technician reads what completion needs',
      t(),
      'getCompletionEvidence',
      'GET',
      `${base()}/evidence`,
    );
    expect([ready.data.can_complete_work, ready.data.completion_check]).toEqual([
      true,
      {
        status: 'READY',
        missing_kinds: [],
        required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 1 }],
      },
    ]);
    version = Number(ready.data.work_order_version);
  });

  let completedCorrelation = '';
  test('2g (4b). completion: two completions at once with one version, exactly one wins and the loser is told the truth; one completion, one WORK_COMPLETED; the homeowner reads the completed work', async () => {
    scenario = '4 concurrency (completion)';
    const results = await Promise.all(
      [1, 2].map(() =>
        act(
          'technician completes the work (simultaneous)',
          t(),
          'completeWork',
          'POST',
          `${base()}/complete`,
          { expected_version: version },
          (r) =>
            `work order ${String((r.data.work_order as { state?: string } | undefined)?.state)}`,
        ),
      ),
    );
    const winners = results.filter((r) => r.status === 200);
    const losers = results.filter((r) => r.status !== 200);
    expect([winners.length, losers.length]).toEqual([1, 1]);
    refused(only(losers), 409, 'VERSION_CONFLICT');
    const won = only(winners);
    completedCorrelation = String(
      evidence.find(
        (e) => e.step === 'technician completes the work (simultaneous)' && e.status === 200,
      )?.correlation_id,
    );
    expect((won.data.work_order as { state: string }).state).toBe('COMPLETED');
    version = (won.data.work_order as { version: number }).version;
    expect(
      await sql('SELECT 1 FROM service.technician_completions WHERE work_order_id = $1', [
        workOrderId,
      ]),
    ).toHaveLength(1);
    expect((await serviceEvents(workOrderId)).filter((e) => e === 'work_completed')).toHaveLength(
      1,
    );
    // the loser's retry is refused and writes nothing: SERVICE_INVALID_STATE_TRANSITION while the
    // assignment is live, or, once the worker's hand-off (test 5) has ended it, the non-participant's
    // AUTH_FORBIDDEN; which one depends only on how fast the worker is
    const settled = await fingerprint(workOrderId);
    const again = await act(
      'technician completes again',
      t(),
      'completeWork',
      'POST',
      `${base()}/complete`,
      { expected_version: version },
    );
    expect(['409 SERVICE_INVALID_STATE_TRANSITION', '403 AUTH_FORBIDDEN']).toContain(
      `${String(again.status)} ${String(again.code)}`,
    );
    expect(await fingerprint(workOrderId)).toBe(settled);
    // still exactly one refused-completion record (the fail-closed one of 2e)
    expect(
      await sql('SELECT 1 FROM service.refused_completions WHERE work_order_id = $1', [
        workOrderId,
      ]),
    ).toHaveLength(1);
    scenario = '2 journey';
    // the homeowner reads each completed record; the finding is the technician's, labelled so
    const wo = await act(
      'homeowner reads the work order',
      homeowner1(),
      'getWorkOrder',
      'GET',
      `/work-orders/${workOrderId}`,
      undefined,
      (r) => `work order ${String(r.data.state)}`,
    );
    expect(wo.data.state).toBe('COMPLETED');
    const findings = await act(
      'homeowner reads the findings',
      homeowner1(),
      'getTechnicianFindingsAsHomeowner',
      'GET',
      `/work-orders/${workOrderId}/findings`,
    );
    ok(findings);
    expect(findings.data.findings).toMatchObject([
      { source_type: 'TECHNICIAN_CONFIRMED', description: FINDING },
    ]);
    const parts = await act(
      'homeowner reads the parts',
      homeowner1(),
      'getInstalledPartsAsHomeowner',
      'GET',
      `/work-orders/${workOrderId}/parts`,
    );
    ok(parts);
    expect(parts.data.parts).toMatchObject([{ description: 'P-trap (fixture part)', quantity: 1 }]);
    ok(
      await act(
        'homeowner reads the outcome',
        homeowner1(),
        'getServiceOutcome',
        'GET',
        `/work-orders/${workOrderId}/outcome`,
      ),
    );
    for (const [operationId, suffix] of [
      ['getTechnicianFindingsAsHomeowner', '/findings'],
      ['getInstalledPartsAsHomeowner', '/parts'],
    ] as const) {
      const outsiders = [
        await act(
          `other homeowner: ${operationId}`,
          homeowner2(),
          operationId,
          'GET',
          `/work-orders/${workOrderId}${suffix}`,
        ),
        await act(
          `stranger: ${operationId}`,
          strangerActor(),
          operationId,
          'GET',
          `/work-orders/${workOrderId}${suffix}`,
        ),
      ];
      for (const r of outsiders) refused(r, 403, 'AUTH_FORBIDDEN');
      allIdentical(outsiders);
    }
  });

  // =================================================================================================
  // 5. the assignment-end hand-off (OD-W5-11 option A)
  // =================================================================================================
  test("5. hand-off: the worker's WORK_COMPLETED consumer ends the assignment; the technician's customer-data reads and writes are refused with a stranger's bytes; the homeowner still reads", async () => {
    scenario = '5 assignment end';
    await until(
      'the WORK_COMPLETED consumer to end the assignment',
      async () =>
        (
          await sql(
            'SELECT 1 FROM fulfillment.assignments WHERE id = $1 AND ended_at IS NOT NULL',
            [visit.assignmentId],
          )
        ).length === 1,
    );
    note(
      'the worker ends the assignment',
      'fulfillment.work-completed',
      'EndAssignmentOnCompletion',
      'WORK_COMPLETED',
    );
    expect(
      await sql<{ end_reason: string }>(
        'SELECT end_reason FROM fulfillment.assignments WHERE id = $1',
        [visit.assignmentId],
      ),
    ).toEqual([{ end_reason: 'WORK_COMPLETED' }]);
    // the request stays where it was; the work order stays COMPLETED
    expect((await workOrderOfAssignment(visit.assignmentId))?.state).toBe('COMPLETED');
    const mine = t();
    const foreign = techActor(foreignOf(visit.technicianId));
    const reads: [string, string][] = [
      [
        'getTechnicianDiagnosticBrief',
        `/technician/service-requests/${visit.requestId}/diagnostic-brief`,
      ],
      [
        'listTechnicianPropertyEquipment',
        `/technician/service-requests/${visit.requestId}/equipment`,
      ],
      ['getTechnicianAppointment', `/technician/appointments/${visit.appointmentId}`],
      ['getWorkOrderAsTechnician', base()],
      ['getCurrentScopeAsTechnician', `${base()}/scope`],
      ['getTechnicianFindings', `${base()}/findings`],
      ['getInstalledPartsAsTechnician', `${base()}/parts`],
      ['getCompletionEvidence', `${base()}/evidence`],
    ];
    for (const [operationId, path] of reads) {
      const ended = await act(
        `the former assignee: ${operationId}`,
        mine,
        operationId,
        'GET',
        path,
      );
      const outsider = await act(
        `technician of another company: ${operationId}`,
        foreign,
        operationId,
        'GET',
        path,
      );
      expect(ended.status, `${operationId} ${JSON.stringify(ended.body)}`).toBe(403);
      expect([operationId, refusalBytes(ended)]).toEqual([operationId, refusalBytes(outsider)]);
      expect(JSON.stringify(ended.body)).not.toContain(FINDING);
    }
    const before = await fingerprint(workOrderId);
    const write = await act(
      'the former assignee records a finding',
      mine,
      'recordTechnicianFinding',
      'POST',
      `${base()}/findings`,
      {
        expected_version: version,
        description: 'Late note.',
        observed_at: new Date().toISOString(),
      },
    );
    expect(write.status).toBe(403);
    expect(await fingerprint(workOrderId)).toBe(before);
    const jobs = await act(
      'the former assignee lists their jobs',
      mine,
      'listMyAssignments',
      'GET',
      '/technician/assignments',
    );
    ok(jobs);
    expect(JSON.stringify(jobs.data)).not.toContain(visit.requestId);
    // the homeowner keeps the record
    ok(
      await act(
        'homeowner reads the work order after the hand-off',
        homeowner1(),
        'getWorkOrder',
        'GET',
        `/work-orders/${workOrderId}`,
      ),
    );
  });

  // =================================================================================================
  // 6. duplicate delivery through the real dispatcher and BullMQ
  // =================================================================================================
  test('6. duplicate delivery: WORK_COMPLETED and TECHNICIAN_ASSIGNED redelivered as new jobs and with the processed marker lost change nothing', async () => {
    scenario = '6 duplicate delivery';
    const [completed] = await sql<{ id: string }>(
      "SELECT id FROM platform.outbox_events WHERE event_type = 'fixora.service_execution.work_completed' AND aggregate_id = $1",
      [workOrderId],
    );
    const [assigned] = await sql<{ id: string }>(
      "SELECT id FROM platform.outbox_events WHERE event_type = 'fixora.marketplace_fulfillment.technician_assigned' AND aggregate_id = $1",
      [visit.assignmentId],
    );
    const world0 = async () =>
      JSON.stringify({
        workOrder: await fingerprint(workOrderId),
        workOrders: await sql(
          'SELECT id, state, version FROM service.work_orders WHERE service_request_id = $1',
          [visit.requestId],
        ),
        assignment: await sql(
          'SELECT ended_at::text, end_reason FROM fulfillment.assignments WHERE id = $1',
          [visit.assignmentId],
        ),
        request: await sql(
          'SELECT state, version FROM fulfillment.service_requests WHERE id = $1',
          [visit.requestId],
        ),
        assignmentEvents: await sql(
          'SELECT count(*)::int AS n FROM platform.outbox_events WHERE aggregate_id = $1',
          [visit.assignmentId],
        ),
        needsPerson: await sql(
          'SELECT count(*)::int AS n FROM service.needs_person_records WHERE service_request_id = $1',
          [visit.requestId],
        ),
      });
    const before = await world0();
    async function redeliver(
      eventId: string,
      consumer: string,
      markerLost: boolean,
    ): Promise<string> {
      await w().stop();
      await queueKeys();
      if (markerLost) {
        const removed = await sql(
          'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 RETURNING 1',
          [`event-consumer:${consumer}`, eventId],
        );
        expect(removed).toHaveLength(1);
      }
      await sql(
        'UPDATE platform.outbox_events SET published_at = NULL, next_attempt_at = NULL WHERE id = $1',
        [eventId],
      );
      const from = w().lines.length;
      await w().start();
      const line = await w().waitFor(
        (l) =>
          w().lines.indexOf(l) >= from &&
          l.message === 'event consumer' &&
          l.consumer === consumer &&
          l.event_id === eventId,
        `the ${consumer} consumer to see the redelivery`,
        30_000,
      );
      note(
        markerLost
          ? `${consumer}: redelivery with the processed marker lost`
          : `${consumer}: redelivery as a new job`,
        'fixora-worker',
        consumer,
        String(line.outcome),
      );
      return String(line.outcome);
    }
    for (const [eventId, consumer] of [
      [completed?.id ?? '', 'fulfillment.work-completed'],
      [assigned?.id ?? '', 'service-execution.technician-assigned'],
    ] as const) {
      expect(await redeliver(eventId, consumer, false)).toBe('duplicate');
      expect(await world0()).toBe(before);
      // the handler runs again and its durable key holds: the assignment is ended once, one work order
      expect(await redeliver(eventId, consumer, true)).toBe('skipped');
      expect(await world0()).toBe(before);
    }
  }, 180_000);

  // =================================================================================================
  // 7. a failure the automation cannot resolve reaches a person, who resolves it through the staff routes
  // =================================================================================================
  test('7. forced failure: the request is cancelled mid-work, so no completion will ever end the job; the stranded work order reaches the named engineer, who closes it with a reason from the provisional list, audited with the list name and version', async () => {
    scenario = '7 forced failure (stranded work order)';
    const second = await arrivedTechnician('forced failure', 5);
    await until(
      'the second work order',
      async () => (await workOrderOfAssignment(second.assignmentId)) !== undefined,
    );
    const made = await workOrderOfAssignment(second.assignmentId);
    const id = made?.id ?? '';
    let v = made?.version ?? 0;
    const tech = techActor(second.technicianId);
    for (const [step, operationId, suffix, body] of [
      ['technician accepts the work order', 'acceptWorkOrder', '/accept', {}],
      [
        'technician confirms the scope',
        'confirmScopeV2',
        '/scope/confirm/v2',
        { work_description: 'Clear the line.', price: FIXTURE_PRICE },
      ],
      ['technician starts the work', 'startWork', '/start', {}],
    ] as const) {
      const r = await act(
        `forced failure: ${step}`,
        tech,
        operationId,
        'POST',
        `/technician/work-orders/${id}${suffix}`,
        { expected_version: v, ...body },
      );
      ok(r);
      v = (r.data.work_order as { version: number }).version;
    }
    // not stranded while the assignment is live: on no list, and the close is refused
    const stranded = () =>
      staffList(
        'named engineer lists the stranded work orders',
        'listEndedAssignmentWorkOrders',
        '/manage/ended-assignment-work-orders',
        'work_orders',
      );
    expect((await stranded()).some((r) => r.work_order_id === id)).toBe(false);
    // the worker reads the start before the cancellation. Were the assignment already ended when it reads
    // it, the work would be announced as stopped (the G-FUL-002-1 step 3 tests cover that order)
    await until('the worker to read the start of the work', async () => {
      const [read] = await sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM platform.idempotency_records r
           JOIN platform.outbox_events o ON r.idempotency_key = o.id::text
          WHERE r.operation = 'event-consumer:service-execution.work-started'
            AND r.status = 'completed' AND o.aggregate_id = $1`,
        [id],
      );
      return read?.n === 1;
    });
    // the forced failure: the assignment ends during the work. The homeowner's cancellation did that
    // until G-FUL-002-1 refused it; the rows are written as such a cancellation left them
    await cancelledDuringTheVisit(sql, second.requestId, () =>
      act(
        'homeowner asks to cancel the request during the work and is refused',
        homeowner1(),
        'cancelServiceRequest',
        'POST',
        `/service-requests/${second.requestId}/cancel`,
        { reason_code: 'NO_LONGER_NEEDED' },
      ),
    );
    const [ended] = await sql<{ end_reason: string }>(
      'SELECT end_reason FROM fulfillment.assignments WHERE id = $1',
      [second.assignmentId],
    );
    expect(ended?.end_reason).toBe('REQUEST_CANCELLED');
    // the technician can no longer act on it, and the automation will not move it
    const frozen = await fingerprint(id);
    const late = await act(
      'technician completes after the cancellation',
      tech,
      'completeWork',
      'POST',
      `/technician/work-orders/${id}/complete`,
      { expected_version: v },
    );
    expect(late.status).toBe(403);
    expect(await fingerprint(id)).toBe(frozen);
    expect((await workOrderOfAssignment(second.assignmentId))?.state).toBe('IN_PROGRESS');
    // it reaches a person: the stranded list (OD-SVC-003-05 option A; the OD-W5-02 person path)
    const first = await stranded();
    const row = first.find((r) => r.work_order_id === id);
    expect(row).toMatchObject({
      service_request_id: second.requestId,
      state: 'IN_PROGRESS',
      assignment_end_reason: 'REQUEST_CANCELLED',
      status: 'CLOSABLE',
    });
    const rowVersion = row?.work_order_version as number;
    const close = (who: Who, step: string) =>
      act(
        step,
        who,
        'closeWorkOrderAfterAssignmentEnded',
        'POST',
        `/manage/work-orders/${id}/close-after-assignment-ended`,
        { expected_version: rowVersion, reason_code: 'HOMEOWNER_CANCELLED_MID_VISIT' },
      );
    // the homeowner and the technician are refused on the staff route
    for (const who of [homeowner1(), tech]) {
      expect((await close(who, `${who.name} closes the stranded work order`)).status).toBe(403);
    }
    expect(await fingerprint(id)).toBe(frozen);
    // the person resolves it with a code of the provisional list (OD-SVC-003-03 option D)
    const listed = await act(
      'named engineer reads the close reasons offered',
      engineer(),
      'listEndedAssignmentWorkOrders',
      'GET',
      '/manage/ended-assignment-work-orders',
    );
    expect(listed.data.reason_codes).toContain('HOMEOWNER_CANCELLED_MID_VISIT');
    const closed = await close(engineer(), 'named engineer closes the stranded work order');
    ok(closed);
    expect((closed.data.work_order as { state: string }).state).toBe('CANCELLED');
    expect((await stranded()).some((r) => r.work_order_id === id)).toBe(false);
    const audit = await sql<{
      actor_id: string;
      reason: string;
      request_id: string | null;
      list_name: string;
      list_version: string;
    }>(
      `SELECT actor_id::text, reason, request_id, after_summary->>'reason_list_name' AS list_name,
              after_summary->>'reason_list_version' AS list_version
         FROM platform.audit_events WHERE resource_id = $1 AND action = 'work-order.ended-assignment.close'`,
      [id],
    );
    expect(audit).toEqual([
      {
        actor_id: staff.userId,
        reason: 'HOMEOWNER_CANCELLED_MID_VISIT',
        request_id: expect.any(String) as string,
        list_name: 'service.work-order-close-reasons',
        list_version: 'provisional-2026-11-28',
      },
    ]);
    // nobody was asked for a completion that could not happen: no technician completion, no event
    expect(
      await sql('SELECT 1 FROM service.technician_completions WHERE work_order_id = $1', [id]),
    ).toEqual([]);
    expect(await serviceEvents(id)).not.toContain('work_completed');
  }, 120_000);

  // =================================================================================================
  // 8. the evidence of the run and what the run must never have done
  // =================================================================================================
  /** The events each successful hop of the journey leaves (the two of one transaction in either order). */
  const F = 'fixora.marketplace_fulfillment.';
  const EVENTS_OF_STEP: Readonly<Record<string, readonly string[]>> = {
    'journey: homeowner books from the published result': [`${F}service_requested`],
    'journey: ops start-matching': [`${F}matching_started`],
    'journey: ops generate-candidates': [`${F}match_candidates_generated`],
    'journey: ops offers the next candidate': [`${F}job_offered`],
    'journey: technician accepts the offer': [`${F}job_accepted`, `${F}technician_assigned`],
    'journey: technician schedules the visit': [`${F}appointment_scheduled`],
    'journey: technician marks en-route': [`${F}technician_en_route`],
    'journey: technician marks arrived': [`${F}technician_arrived`],
    'technician accepts the work order': [`${SVC}work_order_accepted`],
    'technician records a finding': [`${SVC}technician_finding_recorded`],
    'technician confirms the scope (simultaneous)': [`${SVC}scope_confirmed`],
    'technician starts the work': [`${SVC}work_started`],
    'technician records a task': [`${SVC}work_task_completed`],
    'technician records the installed part': [`${SVC}part_installed`],
    'technician attaches the after photo': [`${SVC}completion_evidence_attached`],
    'technician completes the work (simultaneous)': [`${SVC}work_completed`],
  };

  test('8a. every successful hop of the journey names its actor: its correlation id leads to exactly the events it left, by that actor; the two consumers acted as their registered system actors under the causing hop', async () => {
    const hops = evidence.filter(
      (e) =>
        (e.scenario === '2 journey' || e.scenario.startsWith('4 concurrency')) &&
        e.status !== null &&
        e.status < 300 &&
        e.correlation_id !== null,
    );
    expect(hops.length).toBeGreaterThanOrEqual(25);
    const seen: Record<string, string[]> = {};
    for (const hop of hops) {
      const events = await sql<{ event_type: string; actor_type: string; actor_id: string | null }>(
        "SELECT event_type, actor_type, actor_id FROM platform.outbox_events WHERE correlation_id = $1 AND actor_type <> 'system' ORDER BY recorded_at, id",
        [hop.correlation_id],
      );
      for (const e of events) {
        expect([hop.step, e.actor_type, e.actor_id]).toEqual([hop.step, 'user', hop.actor_user_id]);
      }
      const types = events.map((e) => e.event_type).sort();
      expect([hop.step, types]).toEqual([hop.step, [...(EVENTS_OF_STEP[hop.step] ?? [])].sort()]);
      if (types.length > 0) seen[hop.step] = types;
    }
    expect(Object.keys(seen).sort()).toEqual(Object.keys(EVENTS_OF_STEP).sort());
    // FIX-SVC-004 D-7: the work order was created by the TECHNICIAN_ASSIGNED consumer under the accept
    const accept = hops.find((h) => h.step === 'journey: technician accepts the offer');
    const underAccept = await sql<{ event_type: string; actor_id: string }>(
      "SELECT event_type, actor_id FROM platform.outbox_events WHERE correlation_id = $1 AND actor_type = 'system'",
      [accept?.correlation_id ?? null],
    );
    expect(underAccept).toEqual([
      {
        event_type: `${SVC}work_order_created`,
        actor_id: systemActorId('service-execution.technician-assigned'),
      },
    ]);
    // FIX-SVC-004 D-10: the assignment end publishes no event (the Fulfillment catalogue's NO_EVENT);
    // its record is the assignment row and exactly one claimed operation of the consumer
    expect(
      await sql(
        "SELECT 1 FROM platform.outbox_events WHERE correlation_id = $1 AND actor_type = 'system'",
        [completedCorrelation],
      ),
    ).toEqual([]);
    expect(
      await sql<{ command: string }>(
        "SELECT command FROM fulfillment.aggregate_operations WHERE aggregate_type = 'Assignment' AND aggregate_id = $1 AND command = 'EndAssignmentOnCompletion'",
        [visit.assignmentId],
      ),
    ).toEqual([{ command: 'EndAssignmentOnCompletion' }]);
    // the fail-closed refusal left no event
    expect(
      await sql('SELECT 1 FROM platform.outbox_events WHERE correlation_id = $1', [
        refusalCorrelation,
      ]),
    ).toEqual([]);
  });

  test('8b. a refused call leaves no event: every refusal of the run has a correlation id with no outbox row', async () => {
    const refusals = evidence.filter(
      (e) => e.status !== null && e.status >= 400 && e.correlation_id !== null,
    );
    expect(refusals.length).toBeGreaterThanOrEqual(40);
    const ids = refusals.flatMap((e) => (e.correlation_id === null ? [] : [e.correlation_id]));
    const leaked = await sql<{ event_type: string }>(
      'SELECT event_type FROM platform.outbox_events WHERE correlation_id = ANY($1::uuid[])',
      [`{${ids.join(',')}}`],
    );
    expect(leaked).toEqual([]);
  });

  test('8c. no payment and no amount beyond the scope price the product requires: only the scope answers and the scope event carry the fixture price; no part, task, evidence, completion or hand-off names an amount; no Commerce payment exists', async () => {
    const priced = bodies.filter((b) => /amount_minor|"currency"/.test(b.body));
    expect(priced.length).toBeGreaterThan(0);
    expect(outsideScope(bodies)).toEqual([]);
    // every amount the run shows is the fixture's own
    for (const b of priced) {
      for (const m of b.body.matchAll(/"amount_minor":(\d+)/g)) expect(m[1]).toBe('12550');
    }
    const orders = (
      await sql<{ id: string }>(
        'SELECT id FROM service.work_orders WHERE service_request_id IN (SELECT id FROM fulfillment.service_requests WHERE requester_user_id = $1)',
        [owner.userId],
      )
    ).map((r) => r.id);
    expect(orders.length).toBeGreaterThanOrEqual(2);
    const list = `{${orders.join(',')}}`;
    const payloads = await sql<{ event_type: string; p: string }>(
      "SELECT event_type, payload_json::text AS p FROM platform.outbox_events WHERE aggregate_id = ANY($1::uuid[]) OR payload_json->>'work_order_id' = ANY($1::text[])",
      [list],
    );
    expect(payloads.length).toBeGreaterThan(5);
    const amounts = payloads
      .filter((row) => /amount_minor|currency/.test(row.p))
      .map((row) => row.event_type);
    expect([...new Set(amounts)].filter((type) => type !== `${SVC}scope_confirmed`)).toEqual([]);
    expect(
      await sql('SELECT 1 FROM commerce.payments WHERE work_order_id = ANY($1::uuid[])', [list]),
    ).toEqual([]);
    expect(
      await sql(
        "SELECT 1 FROM platform.outbox_events WHERE event_type LIKE 'fixora.commerce.%' AND payload_json->>'work_order_id' = ANY($1::text[])",
        [list],
      ),
    ).toEqual([]);
  });

  test('8d. no real-looking data reaches a log, the worker output or the evidence record: the street address and every sign-in token are absent; nothing needed a person on the happy path', async () => {
    const logs = JSON.stringify(a().sink.records) + w().text();
    const record = JSON.stringify(evidence);
    for (const text of [logs, record]) {
      expect(text).not.toContain(ADDRESS.line1);
      expect(text).not.toContain(FINDING);
      for (const person of [
        owner,
        owner2,
        stranger,
        staff,
        ...[...roster.values()].map((r) => r.person),
      ]) {
        expect(text).not.toContain(person.principal.token);
      }
    }
    // the automation succeeded on both requests: no needs-person record for them
    expect(
      await sql(
        'SELECT 1 FROM service.needs_person_records WHERE service_request_id IN (SELECT id FROM fulfillment.service_requests WHERE requester_user_id = $1)',
        [owner.userId],
      ),
    ).toEqual([]);
  });

  test('8e. the proof is not blind: its detectors fire on a changed world', async () => {
    scenario = '8 controls';
    const before = await fingerprint(workOrderId);
    expect(await fingerprint(workOrderId)).toBe(before);
    await sql('UPDATE service.work_orders SET version = version + 1 WHERE id = $1', [workOrderId]);
    expect(await fingerprint(workOrderId)).not.toBe(before);
    await sql('UPDATE service.work_orders SET version = version - 1 WHERE id = $1', [workOrderId]);
    expect(await fingerprint(workOrderId)).toBe(before);
    // the byte comparison tells two different refusals apart
    const anonymous = await act(
      'control: anonymous reads',
      nobody,
      'getWorkOrder',
      'GET',
      `/work-orders/${workOrderId}`,
    );
    const forbidden = await act(
      'control: other homeowner reads',
      homeowner2(),
      'getWorkOrder',
      'GET',
      `/work-orders/${workOrderId}`,
    );
    expect(refusalBytes(anonymous)).not.toBe(refusalBytes(forbidden));
    expect(() => {
      allIdentical([anonymous, forbidden]);
    }).toThrow();
    // the amount scan of 8c flags an amount on an operation outside the scope ones (an injected entry)
    const injected = [
      ...bodies,
      {
        operation: 'getInstalledPartsAsHomeowner',
        body: JSON.stringify({ parts: [{ unit_price: usd(1) }] }),
      },
    ];
    expect(outsideScope(bodies)).toEqual([]);
    expect(outsideScope(injected)).toEqual(['getInstalledPartsAsHomeowner']);
  });

  test('8f. enumeration resistance: for the SAME actor a forbidden work order and an unknown id are refused with identical bytes', async () => {
    const pairs: [Who, string, (id: string) => string][] = [
      [homeowner2(), 'getWorkOrder', (id) => `/work-orders/${id}`],
      [
        techActor(foreignOf(visit.technicianId)),
        'getWorkOrderAsTechnician',
        (id) => `/technician/work-orders/${id}`,
      ],
    ];
    for (const [who, operationId, path] of pairs) {
      const forbidden = await act(
        `${who.name} reads an existing work order`,
        who,
        operationId,
        'GET',
        path(workOrderId),
      );
      const unknown = await act(
        `${who.name} reads an unknown work order`,
        who,
        operationId,
        'GET',
        path(randomUUID()),
      );
      expect(forbidden.status).toBe(403);
      allIdentical([forbidden, unknown]);
    }
  });

  test('9. the evidence table: actor, step and outcome for every hop (printed for the completion record)', () => {
    const lines = evidence.map(
      (e) =>
        `${String(e.n).padStart(3)} | ${e.scenario} | ${e.step} | ${e.actor} | ${e.operation} | ${String(e.status ?? '-')}${e.code === null ? '' : ` ${e.code}`} | ${e.outcome} | ${e.at}`,
    );
    process.stdout.write(
      `FIX-VS-005 part 1 evidence (${String(evidence.length)} hops)\n${lines.join('\n')}\n`,
    );
    const file = process.env.VS005_EVIDENCE_FILE;
    if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
    expect(evidence.length).toBeGreaterThan(100);
    expect(new Set(evidence.map((e) => e.n)).size).toBe(evidence.length);
  });
});
