import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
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
  sessionAs,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from './test-support/supply-world.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';
import { visitDayHasCome } from './test-support/visit-day.js';

/**
 * FIX-VS-006 Part 1 (plan `docs/implementation/FIX-VS-006-plan.md`): the server-side proof of the
 * scope-change half of the Phase G exit gate. Two arrived technicians (reached as FIX-VS-004 reaches
 * one; the work order created by the worker's consumer, FIX-SVC-004 D-7) confirm a scope, start and
 * propose a changed scope. On the first work order the homeowner who made the request approves it and
 * the work resumes under the new, immutable version; on the second the homeowner rejects it, the
 * technician records the path and a person confirms it (OD-W5-06 option A), and the work resumes on
 * the last approved scope. Over the real HTTP pipeline, PostgreSQL, the real Customer & Identity
 * `Authorizer`, the REAL Marketplace Fulfillment and Service Execution compositions, the real outbox
 * and a real `fixora-worker` over a real Redis (BullMQ), whose Commerce consumer receives the approval
 * event and applies nothing (Wave 6). Each actor acts only through its own session. The hostile
 * paths: extra work without approval, a stale-version decision, two approvals at once, every
 * non-entitled caller (a household member, another household, a colleague technician, another
 * company's technician, a stranger, anonymous, a stale sign-in), and the unanswered change and the
 * recorded rejection path each reaching the named engineer through the staff lists (OD-W5-02 A).
 *
 * Fixture data only: the policy VERSIONS are test fixtures authored through Trust & Risk's own
 * commands (the FIX-VS-004 values), codes are opaque, no name or address is real. No payment exists
 * anywhere in the run; the amounts are the fixture prices every scope version must carry since
 * FIX-TECH-021 (OD-SVC-006-02 option B), which the requirement's "no price" rule predates (G-VS-005-1;
 * plan section 5); test 5c pins where they appear.
 *
 * Needs the built packages (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a
 * dedicated test database and `REDIS_URL`.
 */

const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const ZIP_COVERED = ADDRESS.postal_code; // a fixture ZIP, not a pilot ZIP
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SVC = 'fixora.service_execution.';
const F = 'fixora.marketplace_fulfillment.';
const CHANGE_TEXT = 'VS006 fixture change: replace the trap and the tailpiece.';
/**
 * FIX-TECH-021 D-1 (OD-SVC-006-02 option B, founder round 21): every scope version carries the
 * technician's price. TEST DATA: the FIX-SVC-006 suite's totals (G-VS-005-1, plan section 5).
 */
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const FIRST_PRICE = { total: usd(12550), lines: [{ kind: 'LABOR', amount: usd(12550) }] };
const CHANGED_PRICE = { total: usd(14550), lines: [{ kind: 'LABOR', amount: usd(14550) }] };
/** The operations whose answers carry a scope version's own price (and nothing else of the run). */
const SCOPE_PRICE_OPERATIONS = new Set([
  'confirmScopeV2',
  'requestScopeChangeV2',
  'getCurrentScope',
  'getCurrentScopeAsTechnician',
  'getScopeHistory',
  'getScopeHistoryAsTechnician',
  'getCustomerApprovalStatus',
]);
/** A sign-in an hour old: fine for every route but a recent-sign-in one (ADR-0014 decision 2). */
const STALE_SESSION = {
  authenticatedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  factors: ['email_code', 'totp'],
  emailVerified: false,
  sessionStartedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
} as const;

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

interface Change {
  readonly id: string;
  readonly version: number;
  readonly status: string;
  readonly base_scope_version_id: string;
  readonly proposed_scope_version_id: string;
}

describe('FIX-VS-006 part 1: scope change approval end to end (server side)', () => {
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
  let member: { principal: Principal; userId: string };
  let owner2: { principal: Principal; userId: string };
  let stranger: Person;
  let caseId = '';
  let skillId = '';
  let companyA: Awaited<ReturnType<SupplyWorld['company']>>;
  let companyB: Awaited<ReturnType<SupplyWorld['company']>>;
  const roster = new Map<string, { person: Person; name: string; company: 'A' | 'B' }>();
  const evidence: Evidence[] = [];
  /** Every response body of the run, by operation, for the amount scan (5c). */
  const bodies: { operation: string; body: string }[] = [];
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
  const staleOwner = (): Who => ({
    principal: sessionAs(owner.principal, 'stale'),
    name: 'homeowner (sign-in an hour old)',
    userId: owner.userId,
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
        reason: 'fixture version for the FIX-VS-006 proof',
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
        reason: 'fixture version for the FIX-VS-006 proof',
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
    requestId: string;
    technicianId: string;
    assignmentId: string;
    workOrderId: string;
    version: number;
    /** The confirmed scope version (V1) and the first task done under it. */
    v1: string;
    v1Task: string;
  }

  /** Every request booked so far: one case is booked several times, and each booking names the earlier ones. */
  const bookedRequests: string[] = [];

  /**
   * Book, match, offer, accept, schedule, en route, arrive (FIX-VS-004), then the work order the
   * worker's consumer created: accept, confirm the scope with its price, start, one task under V1.
   * Every hop through its actor's own route.
   */
  async function jobInProgress(prefix: string, days: number): Promise<Job> {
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
    const assignmentId = assignment?.id ?? '';
    // FIX-SVC-004 D-7: the real worker's consumer creates the work order of the assignment
    await until(
      "the worker's TECHNICIAN_ASSIGNED consumer to create the work order",
      async () =>
        (await sql('SELECT 1 FROM service.work_orders WHERE assignment_id = $1', [assignmentId]))
          .length === 1,
    );
    const [made] = await sql<{ id: string; version: number }>(
      'SELECT id, version FROM service.work_orders WHERE assignment_id = $1',
      [assignmentId],
    );
    note(
      `${prefix}: the worker creates the work order`,
      'service-execution.technician-assigned',
      'CreateWorkOrder',
      'CREATED',
    );
    const workOrderId = made?.id ?? '';
    let v = made?.version ?? 0;
    let v1 = '';
    for (const [step, operationId, suffix, body] of [
      ['technician accepts the work order', 'acceptWorkOrder', '/accept', {}],
      [
        'technician confirms the scope with its price',
        'confirmScopeV2',
        '/scope/confirm/v2',
        { work_description: 'Clear the line.', price: FIRST_PRICE },
      ],
      ['technician starts the work', 'startWork', '/start', {}],
    ] as const) {
      const r = await act(
        `${prefix}: ${step}`,
        t,
        operationId,
        'POST',
        `/technician/work-orders/${workOrderId}${suffix}`,
        { expected_version: v, ...body },
        (res) =>
          `work order ${String((res.data.work_order as { state?: string } | undefined)?.state)}`,
      );
      ok(r);
      v = (r.data.work_order as { version: number }).version;
      if (operationId === 'confirmScopeV2') v1 = (r.data.scope_version as { id: string }).id;
    }
    const task = await act(
      `${prefix}: technician records a task under the confirmed scope`,
      t,
      'recordWorkTask',
      'POST',
      `/technician/work-orders/${workOrderId}/tasks`,
      {
        expected_version: v,
        scope_version_id: v1,
        description: 'Cleared the line.',
        completed_at: new Date().toISOString(),
      },
    );
    ok(task);
    v = (task.data.work_order as { version: number }).version;
    return {
      requestId,
      technicianId,
      assignmentId,
      workOrderId,
      version: v,
      v1,
      v1Task: (task.data.work_task as { id: string }).id,
    };
  }

  /** The technician proposes the changed scope (V2) with its price: the change waits PENDING. */
  async function requestChange(prefix: string, job: Job): Promise<{ change: Change; v2: string }> {
    const asked = await act(
      `${prefix}: technician requests the scope change`,
      techActor(job.technicianId),
      'requestScopeChangeV2',
      'POST',
      `/technician/work-orders/${job.workOrderId}/scope-changes/v2`,
      { expected_version: job.version, work_description: CHANGE_TEXT, price: CHANGED_PRICE },
      (r) => `work order ${String((r.data.work_order as { state?: string } | undefined)?.state)}`,
    );
    ok(asked, 201);
    job.version = (asked.data.work_order as { version: number }).version;
    expect((asked.data.work_order as { state: string }).state).toBe('SCOPE_CHANGE_PENDING');
    const change = asked.data.scope_change as Change;
    const v2 = (asked.data.scope_version as { id: string }).id;
    expect(change).toMatchObject({
      status: 'PENDING',
      base_scope_version_id: job.v1,
      proposed_scope_version_id: v2,
    });
    return { change, v2 };
  }

  // ---- reading the records -------------------------------------------------------------------
  /** What a work order may have changed: its row, every child row, its events, audit and decisions. */
  async function fingerprint(workOrderId: string): Promise<string> {
    const q = (text: string) => sql(text, [workOrderId]);
    return JSON.stringify({
      workOrder: await q('SELECT state, version FROM service.work_orders WHERE id = $1'),
      scopes: await q(
        'SELECT id, version_number FROM service.scope_versions WHERE work_order_id = $1 ORDER BY version_number',
      ),
      changes: await q(
        'SELECT id, status, version, decided_by_user_id FROM service.scope_changes WHERE work_order_id = $1 ORDER BY requested_at',
      ),
      paths: await q(
        'SELECT id, choice, confirmed_at::text FROM service.rejection_path_choices WHERE work_order_id = $1 ORDER BY id',
      ),
      tasks: await q('SELECT id FROM service.work_tasks WHERE work_order_id = $1 ORDER BY id'),
      parts: await q('SELECT id FROM service.installed_parts WHERE work_order_id = $1 ORDER BY id'),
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
  const auditOf = (workOrderId: string, action: string) =>
    sql<{ actor_id: string; correlation_id: string; after: Record<string, unknown> }>(
      'SELECT actor_id::text, correlation_id, after_summary AS after FROM platform.audit_events WHERE resource_id = $1 AND action = $2 ORDER BY occurred_at',
      [workOrderId, action],
    );
  /**
   * The append-only refusal of the history tables (migrations 0053 and 0065): the platform's
   * constraint error whose driver cause is SQLSTATE 23514 on the table's `_append_only` constraint.
   */
  const appendOnlyRefusal = (error: unknown): boolean => {
    const e = error as { code?: unknown; cause?: { sqlstate?: unknown; constraint?: unknown } };
    return (
      e.code === 'DATABASE_CONSTRAINT_VIOLATION' &&
      e.cause?.sqlstate === '23514' &&
      typeof e.cause.constraint === 'string' &&
      /^scope_version(s|_price_lines)_append_only$/.test(e.cause.constraint)
    );
  };
  /** The scope versions of a work order with their prices and price lines, as stored. */
  const versionsOf = async (workOrderId: string): Promise<string> =>
    JSON.stringify(
      await sql(
        `SELECT v.id, v.version_number, v.based_on_scope_version_id, v.work_description,
                p.total_minor::text AS total_minor, p.currency,
                (SELECT json_agg(json_build_array(l.line_kind, l.amount_minor::text, l.currency) ORDER BY l.line_kind)
                   FROM service.scope_version_price_lines l WHERE l.scope_version_id = v.id) AS lines
           FROM service.scope_versions v
           LEFT JOIN service.scope_version_prices p ON p.scope_version_id = v.id
          WHERE v.work_order_id = $1 ORDER BY v.version_number`,
        [workOrderId],
      ),
    );
  /** Every page of a staff list, through its keyset cursor. */
  async function staffList(
    step: string,
    operationId: string,
    path: string,
    key: string,
  ): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    let after: string | null = null;
    do {
      const page = await act(
        step,
        engineer(),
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
  const pendingList = () =>
    staffList(
      'named engineer lists the pending scope changes',
      'listPendingScopeChanges',
      '/manage/pending-scope-changes',
      'pending',
    );
  const pathList = () =>
    staffList(
      'named engineer lists the rejection paths awaiting a person',
      'listUnconfirmedRejectionPaths',
      '/manage/unconfirmed-rejection-paths',
      'rejection_paths',
    );

  /**
   * Two decisions that provably overlap: the test holds the work order's row (FOR NO KEY UPDATE, so
   * the foreign-key checks of the commands' inserts still pass) until both requests wait on its
   * compare-and-set UPDATE, i.e. both have read the same version; then it lets go. Whichever runs
   * first wins; the other's UPDATE finds a newer version: exactly `VERSION_CONFLICT`.
   */
  async function overlapping<T>(workOrderId: string, race: () => Promise<T>): Promise<T> {
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => undefined;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    let holderPid = 0;
    const holder = inTx(async (tx) => {
      const [me] = (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
      holderPid = me?.pid ?? 0;
      await tx.query('SELECT 1 FROM service.work_orders WHERE id = $1 FOR NO KEY UPDATE', [
        workOrderId,
      ]);
      held();
      await released;
    });
    // a holder that fails rejects here at once instead of leaving the suite waiting
    await Promise.race([isHeld, holder]);
    const racing = race();
    try {
      await until('both decisions to wait on the work order row', async () => {
        // only sessions in the holder's own blocking chain (the first waiter waits on the holder,
        // the second on the first waiter's tuple lock): the worker child cannot be counted
        const [row] = await sql<{ n: number }>(
          `WITH RECURSIVE chain(pid) AS (
             SELECT a.pid FROM pg_stat_activity a WHERE $1::int = ANY(pg_blocking_pids(a.pid))
             UNION
             SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid))
           )
           SELECT count(*)::int AS n FROM pg_stat_activity a JOIN chain c ON c.pid = a.pid
            WHERE a.wait_event_type = 'Lock' AND a.query LIKE 'UPDATE service.work_orders%'`,
          [String(holderPid)],
        );
        return row?.n === 2;
      });
    } finally {
      release();
    }
    await holder;
    return racing;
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
      sessions: { stale: STALE_SESSION },
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...FULFILLMENT_POLICY_DEFINITIONS,
      ]),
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
    member = person(diagnosis.actors.member);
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
  test('1. fixtures: the Wave 4 policy versions through Trust & Risk, four technicians (two companies) through the real onboarding path, coverage', async () => {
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
    await activatePolicy('fulfillment.eligibility-freshness', {
      eligibilityFindingMaxAgeSeconds: 300,
    });
    await technician(companyA, 'technician-A1');
    await technician(companyA, 'technician-A2');
    await technician(companyB, 'technician-B1');
    await technician(companyB, 'technician-B2');
    await setCoverage([ZIP_COVERED]);
    expect(roster.size).toBe(4);
  });

  // =================================================================================================
  // 2. approval: request, approval, resumed work
  // =================================================================================================
  let job: Job;
  let change: Change;
  let v2 = '';
  let v2Before = '';
  const wo = () => `/work-orders/${job.workOrderId}`;
  const tech = () => `/technician/work-orders/${job.workOrderId}`;
  const t = () => techActor(job.technicianId);
  const decision = (c: Change, verb: 'approve' | 'reject') =>
    `/work-orders/${job.workOrderId}/scope-changes/${c.id}/${verb}`;
  const seen = (c: Change) => ({
    expected_version: c.version,
    proposed_scope_version_id: c.proposed_scope_version_id,
  });

  test('2a. request: an arrived technician works under the confirmed scope; only the assignee may propose a change, only with a price; the change waits PENDING and a second one is refused', async () => {
    scenario = '2 approval';
    job = await jobInProgress('approval', 3);
    const before = await fingerprint(job.workOrderId);
    const body = {
      expected_version: job.version,
      work_description: CHANGE_TEXT,
      price: CHANGED_PRICE,
    };
    const tries = [
      await act(
        'colleague requests a scope change',
        techActor(colleagueOf(job.technicianId)),
        'requestScopeChangeV2',
        'POST',
        `${tech()}/scope-changes/v2`,
        body,
      ),
      await act(
        'technician of another company requests a scope change',
        techActor(foreignOf(job.technicianId)),
        'requestScopeChangeV2',
        'POST',
        `${tech()}/scope-changes/v2`,
        body,
      ),
      await act(
        'homeowner requests a scope change on the technician route',
        homeowner1(),
        'requestScopeChangeV2',
        'POST',
        `${tech()}/scope-changes/v2`,
        body,
      ),
      await act(
        'stranger requests a scope change',
        strangerActor(),
        'requestScopeChangeV2',
        'POST',
        `${tech()}/scope-changes/v2`,
        body,
      ),
    ];
    for (const r of tries) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(tries);
    // FIX-TECH-021 D-1: an unpriced change is refused (G-VS-005-1)
    refused(
      await act(
        'technician requests a change without a price',
        t(),
        'requestScopeChange',
        'POST',
        `${tech()}/scope-changes`,
        { expected_version: job.version, work_description: CHANGE_TEXT },
      ),
      409,
      'SERVICE_PRECONDITION_NOT_MET',
    );
    expect(await fingerprint(job.workOrderId)).toBe(before);
    ({ change, v2 } = await requestChange('approval', job));
    v2Before = await versionsOf(job.workOrderId);
    // OD-W5-06: one pending change per work order
    const afterRequest = await fingerprint(job.workOrderId);
    refused(
      await act(
        'technician requests a second change while one is pending',
        t(),
        'requestScopeChangeV2',
        'POST',
        `${tech()}/scope-changes/v2`,
        { expected_version: job.version, work_description: 'And the valve.', price: CHANGED_PRICE },
      ),
      409,
      'SERVICE_SCOPE_CHANGE_PENDING',
    );
    expect(await fingerprint(job.workOrderId)).toBe(afterRequest);
    expect((await serviceEvents(job.workOrderId)).slice(-1)).toEqual(['scope_change_requested']);
  });

  test('2b. extra work without approval is refused while the change is pending: a task under the proposal or the confirmed scope and a part; nothing is written', async () => {
    scenario = '3 no work without approval';
    const before = await fingerprint(job.workOrderId);
    const task = (scopeVersionId: string) => ({
      expected_version: job.version,
      scope_version_id: scopeVersionId,
      description: 'Replaced the tailpiece.',
      completed_at: new Date().toISOString(),
    });
    refused(
      await act(
        'technician records extra work under the pending proposal',
        t(),
        'recordWorkTask',
        'POST',
        `${tech()}/tasks`,
        task(v2),
      ),
      409,
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );
    refused(
      await act(
        'technician records work under the confirmed scope while the change is pending',
        t(),
        'recordWorkTask',
        'POST',
        `${tech()}/tasks`,
        task(job.v1),
      ),
      409,
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );
    refused(
      await act(
        'technician records a part while the change is pending',
        t(),
        'recordInstalledPart',
        'POST',
        `${tech()}/parts`,
        {
          expected_version: job.version,
          description: 'Tailpiece (fixture part)',
          quantity: 1,
          installed_at: new Date().toISOString(),
        },
      ),
      409,
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );
    expect(await fingerprint(job.workOrderId)).toBe(before);
  });

  test('2c. an unanswered change reaches a person (OD-W5-06 option A, OD-W5-02 option A): nothing decides it automatically after the worker has delivered the request; it is on the staff list for the named engineer only', async () => {
    scenario = '4 unanswered change reaches a person';
    await until(
      'the dispatcher to publish SCOPE_CHANGE_REQUESTED',
      async () =>
        (
          await sql(
            "SELECT 1 FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.service_execution.scope_change_requested' AND published_at IS NOT NULL",
            [change.id],
          )
        ).length === 1,
    );
    note(
      'the worker publishes the request; no reminder or expiry exists (OD-W5-06 A)',
      'fixora-worker',
      'dispatch',
      'published',
    );
    // no automatic outcome: still pending, nothing else happened to it
    expect(
      await sql('SELECT status, version FROM service.scope_changes WHERE id = $1', [change.id]),
    ).toEqual([{ status: 'PENDING', version: change.version }]);
    expect(
      await sql<{ event_type: string }>(
        'SELECT event_type FROM platform.outbox_events WHERE aggregate_id = $1',
        [change.id],
      ),
    ).toEqual([{ event_type: `${SVC}scope_change_requested` }]);
    const rows = await pendingList();
    const mine = rows.filter(
      (r) => (r.scope_change as { id: string } | undefined)?.id === change.id,
    );
    expect(mine).toEqual([
      expect.objectContaining({
        work_order: expect.objectContaining({
          id: job.workOrderId,
          state: 'SCOPE_CHANGE_PENDING',
        }) as unknown,
        scope_change: expect.objectContaining({
          status: 'PENDING',
          version: change.version,
        }) as unknown,
        liveness: 'AWAITING_HOMEOWNER',
      }),
    ]);
    const outsiders = [];
    for (const who of [homeowner1(), t()]) {
      outsiders.push(
        await act(
          `${who.name} lists the pending scope changes`,
          who,
          'listPendingScopeChanges',
          'GET',
          '/manage/pending-scope-changes',
        ),
      );
    }
    for (const r of outsiders) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(outsiders);
  });

  test('2d. who may decide (OD-W5-05 option A): the creator reads and may decide; a household member reads but may not; every non-entitled caller is refused with one answer; a stale sign-in and anonymous are told so; nothing is written', async () => {
    scenario = '5 authorization';
    const status = async (who: Who) => {
      const read = await act(
        `${who.name} reads the approval status`,
        who,
        'getCustomerApprovalStatus',
        'GET',
        `${wo()}/approval-status`,
      );
      return read;
    };
    const mine = await status(homeowner1());
    ok(mine);
    expect(mine.data).toMatchObject({
      pending: {
        scope_change_id: change.id,
        version: change.version,
        proposed_scope_version_id: v2,
        base_price: FIRST_PRICE,
        proposed_price: CHANGED_PRICE,
        price_change: usd(2000),
      },
      can_approve_scope_change: true,
      can_reject_scope_change: true,
    });
    const theirs = await status(householdMember());
    ok(theirs);
    expect(theirs.data).toMatchObject({
      can_approve_scope_change: false,
      can_reject_scope_change: false,
    });
    const others = [await status(homeowner2()), await status(strangerActor())];
    for (const r of others) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(others);
    const before = await fingerprint(job.workOrderId);
    const refusals: CallResult[] = [];
    for (const verb of ['approve', 'reject'] as const) {
      for (const who of [
        householdMember(),
        homeowner2(),
        strangerActor(),
        t(),
        techActor(colleagueOf(job.technicianId)),
      ]) {
        refusals.push(
          await act(
            `${who.name} ${verb}s the scope change`,
            who,
            verb === 'approve' ? 'approveScopeChange' : 'rejectScopeChange',
            'POST',
            decision(change, verb),
            seen(change),
          ),
        );
      }
    }
    for (const r of refusals) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(refusals);
    refused(
      await act(
        'homeowner with an hour-old sign-in approves',
        staleOwner(),
        'approveScopeChange',
        'POST',
        decision(change, 'approve'),
        seen(change),
      ),
      401,
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    refused(
      await act(
        'anonymous approves',
        nobody,
        'approveScopeChange',
        'POST',
        decision(change, 'approve'),
        seen(change),
      ),
      401,
      'AUTH_REQUIRED',
    );
    // an unknown change id is the creator's own 404 (a participant learns nothing new)
    refused(
      await act(
        'homeowner approves an unknown change id',
        homeowner1(),
        'approveScopeChange',
        'POST',
        `${wo()}/scope-changes/${randomUUID()}/approve`,
        seen(change),
      ),
      404,
      'SERVICE_SCOPE_CHANGE_NOT_FOUND',
    );
    expect(await fingerprint(job.workOrderId)).toBe(before);
  });

  test('2e. a stale-version decision conflicts and writes nothing (invariant 4): a change version or a proposed scope version the homeowner did not see', async () => {
    scenario = '6 stale version';
    const before = await fingerprint(job.workOrderId);
    const stale = [
      await act(
        'homeowner approves with a stale change version',
        homeowner1(),
        'approveScopeChange',
        'POST',
        decision(change, 'approve'),
        { ...seen(change), expected_version: change.version + 1 },
      ),
      await act(
        'homeowner approves naming the earlier scope version',
        homeowner1(),
        'approveScopeChange',
        'POST',
        decision(change, 'approve'),
        { ...seen(change), proposed_scope_version_id: job.v1 },
      ),
      await act(
        'homeowner rejects with a stale change version',
        homeowner1(),
        'rejectScopeChange',
        'POST',
        decision(change, 'reject'),
        { ...seen(change), expected_version: change.version + 1 },
      ),
    ];
    for (const r of stale) refused(r, 409, 'SERVICE_SCOPE_VERSION_STALE');
    expect(await fingerprint(job.workOrderId)).toBe(before);
  });

  let approvedCorrelation = '';
  test('2f. two approvals at once with the same version: exactly one wins and the work resumes; the other is exactly VERSION_CONFLICT; one decision, one event, one audit row; a later retry is refused', async () => {
    scenario = '7 concurrent approvals';
    const results = await overlapping(job.workOrderId, () =>
      Promise.all(
        [1, 2].map(() =>
          act(
            'homeowner approves the scope change (simultaneous)',
            homeowner1(),
            'approveScopeChange',
            'POST',
            decision(change, 'approve'),
            seen(change),
            (r) =>
              `work order ${String((r.data.work_order as { state?: string } | undefined)?.state)}`,
          ),
        ),
      ),
    );
    const winners = results.filter((r) => r.status === 200);
    const losers = results.filter((r) => r.status !== 200);
    expect([winners.length, losers.length], JSON.stringify(results.map((r) => r.body))).toEqual([
      1, 1,
    ]);
    refused(only(losers), 409, 'VERSION_CONFLICT');
    const won = only(winners);
    approvedCorrelation = String(
      evidence.find(
        (e) => e.step === 'homeowner approves the scope change (simultaneous)' && e.status === 200,
      )?.correlation_id,
    );
    // D-8: approved and resumed in the same transaction
    expect(won.data.work_order).toMatchObject({ state: 'IN_PROGRESS' });
    expect(won.data.scope_change).toMatchObject({ id: change.id, status: 'APPROVED' });
    job.version = (won.data.work_order as { version: number }).version;
    expect(
      await sql(
        'SELECT status, decided_by_user_id::text AS by FROM service.scope_changes WHERE id = $1',
        [change.id],
      ),
    ).toEqual([{ status: 'APPROVED', by: owner.userId }]);
    expect(
      (await serviceEvents(job.workOrderId)).filter((e) => e === 'scope_change_approved'),
    ).toHaveLength(1);
    expect(await auditOf(job.workOrderId, 'work-order.scope-change.approve')).toHaveLength(1);
    // the loser re-reads (nothing pending) and a sequential retry of either decision is refused
    const status = await act(
      'homeowner re-reads the approval status',
      homeowner1(),
      'getCustomerApprovalStatus',
      'GET',
      `${wo()}/approval-status`,
    );
    expect(status.data).toMatchObject({
      pending: null,
      can_approve_scope_change: false,
      can_reject_scope_change: false,
    });
    const settled = await fingerprint(job.workOrderId);
    refused(
      await act(
        'homeowner approves the decided change again',
        homeowner1(),
        'approveScopeChange',
        'POST',
        decision(change, 'approve'),
        seen(change),
      ),
      409,
      'SERVICE_INVALID_STATE_TRANSITION',
    );
    refused(
      await act(
        'homeowner rejects the approved change',
        homeowner1(),
        'rejectScopeChange',
        'POST',
        decision(change, 'reject'),
        seen(change),
      ),
      409,
      'SERVICE_INVALID_STATE_TRANSITION',
    );
    expect(await fingerprint(job.workOrderId)).toBe(settled);
    // the decided change leaves the staff list
    expect(
      (await pendingList()).some(
        (r) => (r.scope_change as { id: string } | undefined)?.id === change.id,
      ),
    ).toBe(false);
  });

  test('2g. resumed work under the approved, immutable version: work under the superseded scope is refused, work under the approved one is recorded; the versions are exactly as proposed and cannot be changed', async () => {
    scenario = '2 approval';
    const before = await fingerprint(job.workOrderId);
    const task = (scopeVersionId: string) => ({
      expected_version: job.version,
      scope_version_id: scopeVersionId,
      description: 'Replaced the trap and the tailpiece.',
      completed_at: new Date().toISOString(),
    });
    refused(
      await act(
        'technician records work under the superseded scope',
        t(),
        'recordWorkTask',
        'POST',
        `${tech()}/tasks`,
        task(job.v1),
      ),
      409,
      'SERVICE_SCOPE_APPROVAL_REQUIRED',
    );
    refused(
      await act(
        'technician records a part under the task of the superseded scope',
        t(),
        'recordInstalledPart',
        'POST',
        `${tech()}/parts`,
        {
          expected_version: job.version,
          description: 'Tailpiece (fixture part)',
          quantity: 1,
          installed_at: new Date().toISOString(),
          work_task_id: job.v1Task,
        },
      ),
      409,
      'SERVICE_SCOPE_APPROVAL_REQUIRED',
    );
    expect(await fingerprint(job.workOrderId)).toBe(before);
    const done = await act(
      'approval: technician records the approved extra work',
      t(),
      'recordWorkTask',
      'POST',
      `${tech()}/tasks`,
      task(v2),
    );
    ok(done);
    job.version = (done.data.work_order as { version: number }).version;
    const taskId = (done.data.work_task as { id: string }).id;
    const part = await act(
      'approval: technician records the part of the approved work',
      t(),
      'recordInstalledPart',
      'POST',
      `${tech()}/parts`,
      {
        expected_version: job.version,
        description: 'Tailpiece (fixture part)',
        quantity: 1,
        installed_at: new Date().toISOString(),
        work_task_id: taskId,
      },
    );
    ok(part);
    job.version = (part.data.work_order as { version: number }).version;
    // the homeowner and the technician read the approved version as the current scope, with its price
    for (const [who, operationId, path] of [
      [homeowner1(), 'getCurrentScope', `${wo()}/scope`],
      [t(), 'getCurrentScopeAsTechnician', `${tech()}/scope`],
    ] as const) {
      const read = await act(`${who.name} reads the current scope`, who, operationId, 'GET', path);
      ok(read);
      expect(read.data.current).toMatchObject({
        id: v2,
        version_number: 2,
        work_description: CHANGE_TEXT,
        price: CHANGED_PRICE,
      });
    }
    // invariant 2: the approved change names V2, which is exactly as proposed; the store refuses an edit
    expect(await versionsOf(job.workOrderId)).toBe(v2Before);
    expect(
      await sql<{ proposed: string; base: string }>(
        'SELECT proposed_scope_version_id::text AS proposed, base_scope_version_id::text AS base FROM service.scope_changes WHERE id = $1',
        [change.id],
      ),
    ).toEqual([{ proposed: v2, base: job.v1 }]);
    // the migration-0053 trigger: SQLSTATE 23514 (check_violation), constraint scope_versions_append_only
    for (const statement of [
      "UPDATE service.scope_versions SET work_description = 'edited' WHERE id = $1",
      'DELETE FROM service.scope_versions WHERE id = $1',
      'UPDATE service.scope_version_price_lines SET amount_minor = 1 WHERE scope_version_id = $1',
    ]) {
      await expect(sql(statement, [v2])).rejects.toSatisfy(appendOnlyRefusal);
    }
    expect(await versionsOf(job.workOrderId)).toBe(v2Before);
  });

  test('2h. the audit trail and the event Commerce consumes in Wave 6: one audit row per request and decision naming its actor and hop; SCOPE_CHANGE_APPROVED v2 by the homeowner, delivered by the real worker to Commerce, which applies nothing', async () => {
    scenario = '8 audit and the Commerce event';
    const request = await auditOf(job.workOrderId, 'work-order.scope-change.request');
    expect(request).toHaveLength(1);
    expect(request[0]).toMatchObject({
      actor_id: techActor(job.technicianId).userId,
      after: {
        state: 'SCOPE_CHANGE_PENDING',
        scope_change_id: change.id,
        proposed_scope_version_id: v2,
      },
    });
    const approve = await auditOf(job.workOrderId, 'work-order.scope-change.approve');
    expect(approve).toEqual([
      {
        actor_id: owner.userId,
        correlation_id: approvedCorrelation,
        after: expect.objectContaining({
          state: 'IN_PROGRESS',
          scope_change_id: change.id,
          decision: 'APPROVED',
        }) as unknown,
      },
    ]);
    const [event] = await sql<{
      id: string;
      event_version: number;
      actor_type: string;
      actor_id: string;
      correlation_id: string;
      payload: Record<string, unknown>;
    }>(
      "SELECT id, event_version, actor_type, actor_id, correlation_id::text, payload_json AS payload FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.service_execution.scope_change_approved'",
      [change.id],
    );
    expect(event).toMatchObject({
      event_version: 2,
      actor_type: 'user',
      actor_id: owner.userId,
      correlation_id: approvedCorrelation,
      payload: {
        scope_change_id: change.id,
        work_order_id: job.workOrderId,
        base_scope_version_id: job.v1,
        proposed_scope_version_id: v2,
        decided_by_user_id: owner.userId,
        approved_total: usd(14550),
      },
    });
    // the real worker delivers it to Commerce's consumer, which has nothing to apply in Wave 5
    const line = await w().waitFor(
      (l) =>
        l.message === 'event consumer' &&
        l.consumer === 'commerce.scope-change-approved' &&
        l.event_id === event?.id,
      'the Commerce consumer to receive SCOPE_CHANGE_APPROVED',
      30_000,
    );
    expect(line.outcome).toBe('skipped');
    note(
      'the worker delivers SCOPE_CHANGE_APPROVED to Commerce, which applies nothing',
      'commerce.scope-change-approved',
      'consume',
      String(line.outcome),
    );
    expect(
      await sql('SELECT 1 FROM commerce.payments WHERE work_order_id = $1', [job.workOrderId]),
    ).toEqual([]);
    expect(
      await sql(
        "SELECT 1 FROM platform.outbox_events WHERE event_type LIKE 'fixora.commerce.%' AND payload_json->>'work_order_id' = $1",
        [job.workOrderId],
      ),
    ).toEqual([]);
  });

  // =================================================================================================
  // 3. rejection: request, rejection and the outcome OD-W5-06 decides
  // =================================================================================================
  let job2: Job;
  let change2: Change;
  let v2b = '';
  let rejectedCorrelation = '';
  const tech2 = () => `/technician/work-orders/${job2.workOrderId}`;
  const t2 = () => techActor(job2.technicianId);

  test('3a. rejection: only the creator rejects (a stale version conflicts first); the work order waits CUSTOMER_REJECTED; one audit row and SCOPE_CHANGE_REJECTED with no amount', async () => {
    scenario = '9 rejection';
    job2 = await jobInProgress('rejection', 5);
    ({ change: change2, v2: v2b } = await requestChange('rejection', job2));
    const path = `/work-orders/${job2.workOrderId}/scope-changes/${change2.id}/reject`;
    const before = await fingerprint(job2.workOrderId);
    const tries = [];
    for (const who of [
      householdMember(),
      homeowner2(),
      t2(),
      techActor(colleagueOf(job2.technicianId)),
    ]) {
      tries.push(
        await act(
          `${who.name} rejects the scope change`,
          who,
          'rejectScopeChange',
          'POST',
          path,
          seen(change2),
        ),
      );
    }
    for (const r of tries) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(tries);
    refused(
      await act(
        'homeowner rejects naming the earlier scope version',
        homeowner1(),
        'rejectScopeChange',
        'POST',
        path,
        { ...seen(change2), proposed_scope_version_id: job2.v1 },
      ),
      409,
      'SERVICE_SCOPE_VERSION_STALE',
    );
    expect(await fingerprint(job2.workOrderId)).toBe(before);
    const rejected = await act(
      'rejection: homeowner rejects the scope change',
      homeowner1(),
      'rejectScopeChange',
      'POST',
      path,
      seen(change2),
      (r) => `work order ${String((r.data.work_order as { state?: string } | undefined)?.state)}`,
    );
    ok(rejected);
    rejectedCorrelation = String(only(evidence.slice(-1)).correlation_id);
    expect(rejected.data.work_order).toMatchObject({ state: 'CUSTOMER_REJECTED' });
    expect(rejected.data.scope_change).toMatchObject({ id: change2.id, status: 'REJECTED' });
    job2.version = (rejected.data.work_order as { version: number }).version;
    expect(await auditOf(job2.workOrderId, 'work-order.scope-change.reject')).toEqual([
      {
        actor_id: owner.userId,
        correlation_id: rejectedCorrelation,
        after: expect.objectContaining({
          state: 'CUSTOMER_REJECTED',
          scope_change_id: change2.id,
          decision: 'REJECTED',
        }) as unknown,
      },
    ]);
    const [event] = await sql<{ event_version: number; actor_id: string; p: string }>(
      "SELECT event_version, actor_id, payload_json::text AS p FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.service_execution.scope_change_rejected'",
      [change2.id],
    );
    expect(event).toMatchObject({ event_version: 1, actor_id: owner.userId });
    expect(event?.p).not.toMatch(/amount_minor|currency/);
    // the rejected change cannot be approved afterwards
    const settled = await fingerprint(job2.workOrderId);
    refused(
      await act(
        'homeowner approves the rejected change',
        homeowner1(),
        'approveScopeChange',
        'POST',
        `/work-orders/${job2.workOrderId}/scope-changes/${change2.id}/approve`,
        seen(change2),
      ),
      409,
      'SERVICE_INVALID_STATE_TRANSITION',
    );
    expect(await fingerprint(job2.workOrderId)).toBe(settled);
  });

  test('3b. after the rejection no work proceeds until a person confirms the path: tasks under either scope and a part are refused; only the assignee records the path (RESUME)', async () => {
    scenario = '9 rejection';
    const before = await fingerprint(job2.workOrderId);
    for (const [step, scopeVersionId] of [
      ['technician records the rejected extra work', v2b],
      ['technician records work under the confirmed scope before the path is confirmed', job2.v1],
    ] as const) {
      refused(
        await act(step, t2(), 'recordWorkTask', 'POST', `${tech2()}/tasks`, {
          expected_version: job2.version,
          scope_version_id: scopeVersionId,
          description: 'Replaced the tailpiece.',
          completed_at: new Date().toISOString(),
        }),
        409,
        'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
      );
    }
    refused(
      await act(
        'technician records a part after the rejection',
        t2(),
        'recordInstalledPart',
        'POST',
        `${tech2()}/parts`,
        {
          expected_version: job2.version,
          description: 'Tailpiece (fixture part)',
          quantity: 1,
          installed_at: new Date().toISOString(),
        },
      ),
      409,
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );
    const tries = [];
    for (const who of [techActor(colleagueOf(job2.technicianId)), homeowner1(), engineer()]) {
      tries.push(
        await act(
          `${who.name} records the rejection path`,
          who,
          'recordRejectionPathChoice',
          'POST',
          `${tech2()}/rejection-path`,
          { expected_version: job2.version, choice: 'RESUME' },
        ),
      );
    }
    for (const r of tries) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(tries);
    expect(await fingerprint(job2.workOrderId)).toBe(before);
    const recorded = await act(
      'rejection: technician records the path RESUME',
      t2(),
      'recordRejectionPathChoice',
      'POST',
      `${tech2()}/rejection-path`,
      { expected_version: job2.version, choice: 'RESUME' },
    );
    ok(recorded, 201);
    job2.version = (recorded.data.work_order as { version: number }).version;
    expect(recorded.data.work_order).toMatchObject({ state: 'CUSTOMER_REJECTED' });
    expect(recorded.data.rejection_path).toMatchObject({
      scope_change_id: change2.id,
      choice: 'RESUME',
      confirmed_at: null,
    });
    // a recorded path is not a confirmed one: work still waits for the person
    const recordedState = await fingerprint(job2.workOrderId);
    refused(
      await act(
        'technician records work under the confirmed scope before the person confirms the path',
        t2(),
        'recordWorkTask',
        'POST',
        `${tech2()}/tasks`,
        {
          expected_version: job2.version,
          scope_version_id: job2.v1,
          description: 'Replaced the tailpiece.',
          completed_at: new Date().toISOString(),
        },
      ),
      409,
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );
    expect(await fingerprint(job2.workOrderId)).toBe(recordedState);
  });

  test('3c. the rejection path reaches a person (G-TECH-009-1, OD-W5-02 option A): listed for the named engineer only; only staff confirm; the work resumes on the last approved scope, audited', async () => {
    scenario = '10 rejection path reaches a person';
    const rows = await pathList();
    expect(rows.filter((r) => r.work_order_id === job2.workOrderId)).toEqual([
      {
        work_order_id: job2.workOrderId,
        service_request_id: job2.requestId,
        scope_change_id: change2.id,
        choice: 'RESUME',
        chosen_at: expect.any(String) as string,
        work_order_version: job2.version,
        liveness: 'AWAITING_PERSON',
      },
    ]);
    const listOutsiders = [];
    for (const who of [homeowner1(), t2()]) {
      listOutsiders.push(
        await act(
          `${who.name} lists the rejection paths awaiting a person`,
          who,
          'listUnconfirmedRejectionPaths',
          'GET',
          '/manage/unconfirmed-rejection-paths',
        ),
      );
    }
    for (const r of listOutsiders) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(listOutsiders);
    const before = await fingerprint(job2.workOrderId);
    const confirmPath = `/manage/work-orders/${job2.workOrderId}/rejection-path/confirm`;
    const tries = [];
    for (const who of [homeowner1(), t2()]) {
      tries.push(
        await act(
          `${who.name} confirms the rejection path`,
          who,
          'confirmRejectionPath',
          'POST',
          confirmPath,
          {
            expected_version: job2.version,
          },
        ),
      );
    }
    for (const r of tries) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(tries);
    expect(await fingerprint(job2.workOrderId)).toBe(before);
    const confirmed = await act(
      'rejection: named engineer confirms the path',
      engineer(),
      'confirmRejectionPath',
      'POST',
      confirmPath,
      { expected_version: job2.version },
      (r) => `work order ${String((r.data.work_order as { state?: string } | undefined)?.state)}`,
    );
    ok(confirmed);
    expect(confirmed.data.work_order).toMatchObject({ state: 'IN_PROGRESS' });
    job2.version = (confirmed.data.work_order as { version: number }).version;
    const audit = await auditOf(job2.workOrderId, 'work-order.rejection-path.confirm');
    expect(audit).toEqual([
      {
        actor_id: staff.userId,
        correlation_id: String(
          only(evidence.filter((e) => e.step === 'rejection: named engineer confirms the path'))
            .correlation_id,
        ),
        after: expect.objectContaining({ state: 'IN_PROGRESS', choice: 'RESUME' }) as unknown,
      },
    ]);
    expect(await auditOf(job2.workOrderId, 'work-order.rejection-path.record')).toHaveLength(1);
    expect((await pathList()).some((r) => r.work_order_id === job2.workOrderId)).toBe(false);
  });

  test('3d. resumed on the last approved scope: the rejected extra work stays refused; work under the confirmed scope is recorded; the current scope is V1', async () => {
    scenario = '9 rejection';
    const before = await fingerprint(job2.workOrderId);
    const task = (scopeVersionId: string) => ({
      expected_version: job2.version,
      scope_version_id: scopeVersionId,
      description: 'Finished clearing the line.',
      completed_at: new Date().toISOString(),
    });
    refused(
      await act(
        'technician records the rejected extra work after the resume',
        t2(),
        'recordWorkTask',
        'POST',
        `${tech2()}/tasks`,
        task(v2b),
      ),
      409,
      'SERVICE_SCOPE_APPROVAL_REQUIRED',
    );
    expect(await fingerprint(job2.workOrderId)).toBe(before);
    const done = await act(
      'rejection: technician records work under the confirmed scope',
      t2(),
      'recordWorkTask',
      'POST',
      `${tech2()}/tasks`,
      task(job2.v1),
    );
    ok(done);
    job2.version = (done.data.work_order as { version: number }).version;
    const read = await act(
      'homeowner reads the current scope after the rejection',
      homeowner1(),
      'getCurrentScope',
      'GET',
      `/work-orders/${job2.workOrderId}/scope`,
    );
    ok(read);
    expect(read.data.current).toMatchObject({ id: job2.v1, version_number: 1, price: FIRST_PRICE });
    expect(
      await sql('SELECT status FROM service.scope_changes WHERE id = $1', [change2.id]),
    ).toEqual([{ status: 'REJECTED' }]);
  });

  // =================================================================================================
  // 5. the evidence of the run and what the run must never have done
  // =================================================================================================
  /** The events each successful hop leaves (the two of one transaction in either order). */
  const EVENTS_OF_STEP: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
    ['approval', 'rejection'].flatMap((p) => [
      [`${p}: homeowner books from the published result`, [`${F}service_requested`]],
      [`${p}: ops start-matching`, [`${F}matching_started`]],
      [`${p}: ops generate-candidates`, [`${F}match_candidates_generated`]],
      [`${p}: ops offers the next candidate`, [`${F}job_offered`]],
      [`${p}: technician accepts the offer`, [`${F}job_accepted`, `${F}technician_assigned`]],
      [`${p}: technician schedules the visit`, [`${F}appointment_scheduled`]],
      [`${p}: technician marks en-route`, [`${F}technician_en_route`]],
      [`${p}: technician marks arrived`, [`${F}technician_arrived`]],
      [`${p}: technician accepts the work order`, [`${SVC}work_order_accepted`]],
      [`${p}: technician confirms the scope with its price`, [`${SVC}scope_confirmed`]],
      [`${p}: technician starts the work`, [`${SVC}work_started`]],
      [`${p}: technician records a task under the confirmed scope`, [`${SVC}work_task_completed`]],
      [`${p}: technician requests the scope change`, [`${SVC}scope_change_requested`]],
    ]),
  );
  Object.assign(EVENTS_OF_STEP, {
    'homeowner approves the scope change (simultaneous)': [`${SVC}scope_change_approved`],
    'approval: technician records the approved extra work': [`${SVC}work_task_completed`],
    'approval: technician records the part of the approved work': [`${SVC}part_installed`],
    'rejection: homeowner rejects the scope change': [`${SVC}scope_change_rejected`],
    'rejection: technician records the path RESUME': [],
    'rejection: named engineer confirms the path': [],
    'rejection: technician records work under the confirmed scope': [`${SVC}work_task_completed`],
  });

  test('5a. every successful hop names its actor: its correlation id leads to exactly the events it left, by that actor', async () => {
    const hops = evidence.filter(
      (e) => e.status !== null && e.status < 300 && e.correlation_id !== null,
    );
    const writes = hops.filter((e) => e.step in EVENTS_OF_STEP);
    expect(writes.length).toBeGreaterThanOrEqual(30);
    const seenSteps = new Set<string>();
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
      seenSteps.add(hop.step);
    }
    expect([...seenSteps].filter((s) => s in EVENTS_OF_STEP).sort()).toEqual(
      Object.keys(EVENTS_OF_STEP).sort(),
    );
  });

  test('5b. a refused call leaves no event and no audit row: every refusal of the run has a correlation id with neither', async () => {
    const refusals = evidence.filter(
      (e) => e.status !== null && e.status >= 400 && e.correlation_id !== null,
    );
    expect(refusals.length).toBeGreaterThanOrEqual(50);
    const ids = `{${refusals.flatMap((e) => (e.correlation_id === null ? [] : [e.correlation_id])).join(',')}}`;
    expect(
      await sql(
        'SELECT event_type FROM platform.outbox_events WHERE correlation_id = ANY($1::uuid[])',
        [ids],
      ),
    ).toEqual([]);
    expect(
      await sql(
        "SELECT action FROM platform.audit_events WHERE correlation_id = ANY($1::text[]) AND action LIKE 'work-order.%'",
        [ids],
      ),
    ).toEqual([]);
  });

  test('5c. no payment, and no amount beyond the scope prices the product requires (G-VS-005-1): only the scope answers and the two scope events carry the fixture prices; no Commerce payment or event exists', async () => {
    const priced = bodies.filter((b) => /amount_minor|"currency"/.test(b.body));
    expect(priced.length).toBeGreaterThan(0);
    expect(outsideScope(bodies)).toEqual([]);
    for (const b of priced) {
      for (const m of b.body.matchAll(/"amount_minor":(\d+)/g)) {
        expect(['12550', '14550', '2000']).toContain(m[1]);
      }
    }
    const list = `{${job.workOrderId},${job2.workOrderId}}`;
    const payloads = await sql<{ event_type: string; p: string }>(
      "SELECT event_type, payload_json::text AS p FROM platform.outbox_events WHERE aggregate_id = ANY($1::uuid[]) OR payload_json->>'work_order_id' = ANY($1::text[])",
      [list],
    );
    expect(payloads.length).toBeGreaterThan(10);
    const amounts = payloads
      .filter((row) => /amount_minor|currency/.test(row.p))
      .map((row) => row.event_type);
    expect([...new Set(amounts)].sort()).toEqual([
      `${SVC}scope_change_approved`,
      `${SVC}scope_confirmed`,
    ]);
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

  test('5d. no real-looking data reaches a log, the worker output or the evidence record: the street address, the change text and every sign-in token are absent', () => {
    const logs = JSON.stringify(a().sink.records) + w().text();
    const record = JSON.stringify(evidence);
    for (const text of [logs, record]) {
      expect(text).not.toContain(ADDRESS.line1);
      expect(text).not.toContain(CHANGE_TEXT);
      for (const person of [
        owner,
        member,
        owner2,
        stranger,
        staff,
        ...[...roster.values()].map((r) => r.person),
      ]) {
        expect(text).not.toContain(person.principal.token);
      }
    }
  });

  test('5e. the proof is not blind: its detectors fire on a changed world', async () => {
    scenario = '11 controls';
    const before = await fingerprint(job.workOrderId);
    expect(await fingerprint(job.workOrderId)).toBe(before);
    await sql('UPDATE service.work_orders SET version = version + 1 WHERE id = $1', [
      job.workOrderId,
    ]);
    expect(await fingerprint(job.workOrderId)).not.toBe(before);
    await sql('UPDATE service.work_orders SET version = version - 1 WHERE id = $1', [
      job.workOrderId,
    ]);
    expect(await fingerprint(job.workOrderId)).toBe(before);
    const anonymous = await act(
      'control: anonymous reads',
      nobody,
      'getWorkOrder',
      'GET',
      `/work-orders/${job.workOrderId}`,
    );
    const forbidden = await act(
      'control: other homeowner reads',
      homeowner2(),
      'getWorkOrder',
      'GET',
      `/work-orders/${job.workOrderId}`,
    );
    expect(refusalBytes(anonymous)).not.toBe(refusalBytes(forbidden));
    expect(() => {
      allIdentical([anonymous, forbidden]);
    }).toThrow();
    // the amount scan flags an amount on an operation outside the scope ones (an injected entry)
    const injected = [
      ...bodies,
      { operation: 'approveScopeChange', body: JSON.stringify({ adjustment: usd(1) }) },
    ];
    expect(outsideScope(bodies)).toEqual([]);
    expect(outsideScope(injected)).toEqual(['approveScopeChange']);
  });

  test('5f. enumeration resistance: for the SAME actor a forbidden work order and an unknown one are refused with identical bytes on the read and on the decision', async () => {
    for (const [who, operationId, method, path, body] of [
      [
        homeowner2(),
        'getCustomerApprovalStatus',
        'GET',
        (id: string) => `/work-orders/${id}/approval-status`,
        undefined,
      ],
      [
        homeowner2(),
        'approveScopeChange',
        'POST',
        (id: string) => `/work-orders/${id}/scope-changes/${change.id}/approve`,
        seen(change),
      ],
      [
        techActor(foreignOf(job.technicianId)),
        'getCurrentScopeAsTechnician',
        'GET',
        (id: string) => `/technician/work-orders/${id}/scope`,
        undefined,
      ],
    ] as const) {
      const forbidden = await act(
        `${who.name}: ${operationId} on an existing work order`,
        who,
        operationId,
        method,
        path(job.workOrderId),
        body,
      );
      const unknown = await act(
        `${who.name}: ${operationId} on an unknown work order`,
        who,
        operationId,
        method,
        path(randomUUID()),
        body,
      );
      expect(forbidden.status).toBe(403);
      allIdentical([forbidden, unknown]);
    }
  });

  test('6. the evidence table: actor, step and outcome for every hop (printed for the completion record)', () => {
    const lines = evidence.map(
      (e) =>
        `${String(e.n).padStart(3)} | ${e.scenario} | ${e.step} | ${e.actor} | ${e.operation} | ${String(e.status ?? '-')}${e.code === null ? '' : ` ${e.code}`} | ${e.outcome} | ${e.at}`,
    );
    process.stdout.write(
      `FIX-VS-006 part 1 evidence (${String(evidence.length)} hops)\n${lines.join('\n')}\n`,
    );
    const file = process.env.VS006_EVIDENCE_FILE;
    if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
    expect(evidence.length).toBeGreaterThan(100);
    expect(new Set(evidence.map((e) => e.n)).size).toBe(evidence.length);
  });
});
