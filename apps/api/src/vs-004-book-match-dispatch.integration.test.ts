import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import { createFulfillmentWorker } from '@fixora/domain-marketplace-fulfillment/application';
import { createMarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { loadEventContracts, findRepositoryRoot, systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { createTechnicianIdentityAdapter } from './composition/fulfillment.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold } from './test-support/home-api.js';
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
import { visitDayHasCome } from './test-support/visit-day.js';

/**
 * FIX-VS-004 Part 1 (plan `docs/implementation/FIX-VS-004-plan.md`): the server-side proof of the
 * Wave 4 exit gate. A homeowner's request becomes a candidate list, an offer, an acceptance, an
 * appointment, an en-route mark and an arrival, over the real HTTP pipeline, a real PostgreSQL, the
 * real Customer & Identity `Authorizer`, the REAL Marketplace Fulfillment composition (the real policy
 * adapter over Trust & Risk and the real candidate pool over Supply, Trust & Risk and Home
 * Intelligence), the real Supply onboarding path, the real Trust & Risk block feed, the real outbox,
 * and a real `fixora-worker` process over a real Redis (BullMQ). Each actor acts only through its own
 * session. The hostile paths follow: concurrency, expiry, suspension, no eligible technician, and the
 * manual dispatch a person resolves (OD-W4-01 interim path = the staff dispatch routes).
 *
 * Fixture data only: the policy VERSIONS are test fixtures authored through Trust & Risk's own
 * commands (the Wave 4 values of founder rounds 11 and 12 are decided but no production version
 * exists), the codes are opaque, the ZIPs are not pilot ZIPs, no name or address is real. What no
 * route creates (the trade catalogue and a technician's skill rows after approval) is seeded by SQL,
 * as the VS-003 and TECH-003 precedents seed their inputs. Eligibility is never relaxed: every
 * negative path asserts the exact code.
 *
 * Needs `pnpm build` (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a dedicated
 * test database and `REDIS_URL`.
 */

const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const MARK = 'fixora.marketplace_fulfillment.';
const ZIP_COVERED = ADDRESS.postal_code; // a fixture ZIP, not a pilot ZIP
const ZIP_UNCOVERED = '77480';
const DAY = 86_400_000;
const HOUR = 3_600_000;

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
  readonly status: number;
  readonly code: string | null;
  readonly outcome: string;
  readonly at: string;
  /** The correlation id the server answered with: it leads to the audit and outbox rows of the hop. */
  readonly correlation_id: string | null;
  readonly actor_user_id: string | null;
}

describe('FIX-VS-004 part 1: Book + Match + Dispatch end to end (server side)', () => {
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
  let owner: { principal: Principal; userId: string; householdId: string };
  let owner2: { principal: Principal; userId: string; householdId: string };
  let stranger: Person;
  let propertyId = '';
  let property2Id = '';
  let caseId = '';
  let case2Id = '';
  let skillId = '';
  let companyA: Awaited<ReturnType<SupplyWorld['company']>>;
  let companyB: Awaited<ReturnType<SupplyWorld['company']>>;
  /** Every onboarded technician by id, so an offer can be answered by the person it was made to. */
  const roster = new Map<string, { person: Person; name: string }>();
  let skewMs = 0;
  const evidence: Evidence[] = [];
  let scenario = 'setup';

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);
  const now = (): Date => new Date(Date.now() + skewMs);
  const iso = (offsetMs: number, base = Date.now()): string =>
    new Date(base + offsetMs).toISOString();

  // ---- evidence ------------------------------------------------------------------------------
  /** A call by a named actor through its own session, recorded as one step of the proof. */
  async function act(
    step: string,
    who: {
      readonly principal: Principal | undefined;
      readonly name: string;
      readonly userId?: string;
    },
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
  const homeowner1 = () => ({
    principal: owner.principal,
    name: 'homeowner',
    userId: owner.userId,
  });
  const homeowner2 = () => ({
    principal: owner2.principal,
    name: 'other-homeowner',
    userId: owner2.userId,
  });
  const ops = () => ({ principal: staff.principal, name: 'ops-staff', userId: staff.userId });
  const nobody = { principal: undefined, name: 'anonymous' };
  const strangerActor = () => ({
    principal: stranger.principal,
    name: 'stranger',
    userId: stranger.userId,
  });
  const techActor = (technicianId: string) => {
    const found = roster.get(technicianId);
    if (found === undefined) throw new Error(`no technician ${technicianId} in the roster`);
    return { principal: found.person.principal, name: found.name, userId: found.person.userId };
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
        reason: 'fixture version for the FIX-VS-004 proof',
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
        reason: 'fixture version for the FIX-VS-004 proof',
        actor: approver,
      }),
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
    // FIX-SUP-006 review m2 (OD-W4-11 A): the technician sets their own availability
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
    roster.set(ref.id, { person: ref.person, name });
    COMPANY[ref.id] = company === companyA ? 'A' : 'B';
    return ref.id;
  }

  async function newProperty(householdOwner: typeof owner, postalCode: string): Promise<string> {
    const created = await createPropertyCall(
      a(),
      householdOwner.principal,
      householdOwner.householdId,
      {
        address: { ...ADDRESS, postal_code: postalCode },
      },
    );
    if (created.status !== 201)
      throw new Error(`createProperty answered ${String(created.status)}`);
    const id = String(created.data.property_id);
    await grantHousehold(a(), id, householdOwner.householdId);
    return id;
  }

  /** FIX-FUL-006: the fixture ZIPs in the seeded home region, through the geography staff routes. */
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

  /** The starts of every block a request of this file was booked on (one request per block). */
  const bookedBlocks = new Set<string>();

  /**
   * FIX-FUL-006: a block the server offers for this case, the first starting at least `days - 1`
   * days from the server's clock that no earlier request of this file took (the offer is the only
   * source of bookable windows). Blocks are Monday to Saturday only (OD-W4-17), so two different
   * `days` can land on the same block across a Sunday (for example 8 and 9 from Saturday afternoon
   * Central both give Monday morning); a technician who is assigned both requests then holds two
   * appointments at one time and is rightly refused FULFILLMENT_APPOINTMENT_OVERLAP. Each request
   * therefore gets a block of its own, at every instant the suite runs.
   */
  async function offeredBlock(
    forProperty: string,
    forCase: string,
    days: number,
  ): Promise<{ starts_at: string; ends_at: string }> {
    const answer = await a().call({
      operationId: 'getBookingOffer',
      method: 'GET',
      path: `/api/v1/booking/offer?property_id=${forProperty}&diagnostic_case_id=${forCase}`,
      principal: owner.principal,
    });
    const blocks =
      (
        answer.data.booking_offer as {
          allowed_windows: { starts_at: string; ends_at: string }[];
        } | null
      )?.allowed_windows ?? [];
    const from = now().getTime() + (days - 1) * DAY;
    const free = blocks.filter((b) => !bookedBlocks.has(b.starts_at));
    const found = free.find((b) => Date.parse(b.starts_at) >= from) ?? free.at(-1);
    if (found === undefined) throw new Error('no free offered block for the case');
    bookedBlocks.add(found.starts_at);
    return { starts_at: found.starts_at, ends_at: found.ends_at };
  }

  const windowOf = (days: number) => ({
    starts_at: iso(days * DAY),
    ends_at: iso(days * DAY + 4 * HOUR),
  });

  /** Every request booked so far: one case is booked several times, and each booking names the earlier ones. */
  const bookedRequests: string[] = [];

  /** A request booked by the homeowner from the published result, through the real route. */
  async function book(
    step: string,
    forProperty = propertyId,
    forCase = caseId,
    days = 3,
  ): Promise<{ id: string; window: { starts_at: string; ends_at: string } }> {
    const window = await offeredBlock(forProperty, forCase, days);
    const created = await act(
      step,
      homeowner1(),
      'createServiceRequest',
      'POST',
      '/service-requests',
      {
        property_id: forProperty,
        diagnostic_case_id: forCase,
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [window],
        known_request_ids: bookedRequests,
      },
      (r) => `request ${String((r.data.request as { state?: string } | undefined)?.state)}`,
    );
    expect([created.status, created.code]).toEqual([201, undefined]);
    const { id } = created.data.request as { id: string };
    bookedRequests.push(id);
    return { id, window };
  }
  const matchingSteps = async (requestId: string, prefix: string) => {
    const started = await act(
      `${prefix}: start matching`,
      ops(),
      'startMatching',
      'POST',
      `/manage/service-requests/${requestId}/start-matching`,
      {},
      (r) => `request ${String((r.data.request as { state?: string } | undefined)?.state)}`,
    );
    const generated = await act(
      `${prefix}: generate candidates`,
      ops(),
      'generateMatchCandidates',
      'POST',
      `/manage/service-requests/${requestId}/generate-candidates`,
      {},
      (r) => `routed ${String(r.data.routed_to)}, admitted ${String(r.data.admitted)}`,
    );
    return { started, generated };
  };
  const offerNext = (requestId: string, prefix: string) =>
    act(
      `${prefix}: offer the next candidate`,
      ops(),
      'offerJob',
      'POST',
      `/manage/service-requests/${requestId}/offer`,
      {},
      (r) => `routed ${String(r.data.routed_to)}`,
    );

  /** What a request may have changed: states, versions, counts, the outbox and the audit rows of it. */
  async function fingerprint(requestId: string): Promise<string> {
    const q = async (text: string) => sql(text, [requestId]);
    return JSON.stringify({
      request: await q('SELECT state, version FROM fulfillment.service_requests WHERE id = $1'),
      offers: await q(
        'SELECT id, state, version FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY id',
      ),
      assignments: await q(
        'SELECT id, ended_at FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY id',
      ),
      appointments: await q(
        'SELECT id, state, version FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
      ),
      decisions: await q(
        'SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
      ),
      outbox: await q(
        `SELECT count(*) AS n FROM platform.outbox_events
          WHERE aggregate_id = $1 OR aggregate_id IN (SELECT id FROM fulfillment.job_offers WHERE service_request_id = $1)
             OR aggregate_id IN (SELECT id FROM fulfillment.appointments WHERE service_request_id = $1)
             OR aggregate_id IN (SELECT id FROM fulfillment.assignments WHERE service_request_id = $1)`,
      ),
    });
  }
  const requestState = async (requestId: string) =>
    (
      await sql<{ state: string }>('SELECT state FROM fulfillment.service_requests WHERE id = $1', [
        requestId,
      ])
    )[0]?.state;
  const offersOf = (requestId: string) =>
    sql<{ id: string; technician_id: string; state: string }>(
      'SELECT id, technician_id, state FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY offered_at, id',
      [requestId],
    );
  const outboxTypes = async (requestId: string): Promise<string[]> =>
    (
      await sql<{ event_type: string }>(
        `SELECT event_type FROM platform.outbox_events
          WHERE aggregate_id = $1
             OR aggregate_id IN (SELECT id FROM fulfillment.job_offers WHERE service_request_id = $1)
             OR aggregate_id IN (SELECT id FROM fulfillment.appointments WHERE service_request_id = $1)
             OR aggregate_id IN (SELECT id FROM fulfillment.assignments WHERE service_request_id = $1)
          ORDER BY recorded_at, id`,
        [requestId],
      )
    ).map((row) => row.event_type.replace(MARK, ''));
  const until = async (
    description: string,
    check: () => Promise<boolean>,
    ms = 20_000,
  ): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  // ---- the in-process time-driven jobs (FIX-FUL-004), real code over the suite's database --------
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
  const jobLogger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });
  type Job = ReturnType<typeof createFulfillmentWorker>['expireJobOffers'];
  const runJob = (job: Job) => {
    const context: Parameters<Job['run']>[0] = {
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 30_000,
      boundReached: () => false,
    };
    return runWithContext(
      { request_id: `job-${randomUUID()}`, correlation_id: context.correlationId },
      () => job.run(context),
    );
  };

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

  let jobsHandle: ReturnType<typeof createFulfillmentWorker> | undefined;
  const jobs = (): ReturnType<typeof createFulfillmentWorker> => {
    if (jobsHandle === undefined) throw new Error('jobs not composed');
    return jobsHandle;
  };

  beforeAll(async () => {
    await queueKeys();
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: 3_600_000,
      fulfillmentReal: { clock: now },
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
    // FIX-FUL-006: both fixture ZIPs in the seeded home region, BEFORE the properties exist, so each
    // property resolves to the market and its zone (the booking blocks are judged in that zone)
    await coverHomeRegion([ZIP_COVERED, ZIP_UNCOVERED]);
    diagnosis = await setUpDiagnosisActors(a());
    const person = (actor: DiagnosisActors['actors']['owner'], householdId: string) => {
      if (actor.principal === undefined || actor.userId === undefined) throw new Error('no actor');
      return { principal: actor.principal, userId: actor.userId, householdId };
    };
    owner = person(diagnosis.actors.owner, diagnosis.householdId);
    owner2 = person(diagnosis.actors.stranger, randomUUID());
    stranger = await activeUser(a());
    propertyId = diagnosis.propertyId;
    property2Id = await newProperty(owner, ZIP_UNCOVERED);
    // the trade catalogue: reference data no route creates (as the TECH-003 seed); it exists before
    // the reviewer names it on the result (FIX-DIAG-010: the code is checked against Supply)
    const trade = await sql<{ id: string }>(
      `INSERT INTO supply.trades (trade_code) VALUES ('PLUMBING')
         ON CONFLICT (trade_code) DO UPDATE SET trade_code = EXCLUDED.trade_code RETURNING id`,
    );
    // FIX-DIAG-010: the reviewer names the bookable trade with the result; the booking takes it
    caseId = (await publishedCase(a(), diagnosis, undefined, 'PLUMBING')).caseId;
    case2Id = (
      await publishedCase(a(), { ...diagnosis, propertyId: property2Id }, undefined, 'PLUMBING')
    ).caseId;
    const skill = await sql<{ id: string }>(
      `INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_GENERAL') RETURNING id`,
      [trade[0]?.id ?? ''],
    );
    skillId = skill[0]?.id ?? '';
    companyA = await world.company();
    companyB = await world.company();
    const ports = a().fulfillmentPorts;
    if (ports === undefined) throw new Error('the real Fulfillment ports were not composed');
    jobsHandle = createFulfillmentWorker({
      database: a().decision,
      logger: jobLogger,
      outbox,
      policy: ports.policy,
      pool: ports.pool,
      technicians: createTechnicianIdentityAdapter(
        createMarketplaceSupplyFacade({ database: a().decision }),
      ),
      matching: { wired: true },
      jobs: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 50 },
      retry: { maxConsecutiveFailures: 3, backoffBaseMs: 60_000, backoffMaxMs: 600_000 },
      clock: now,
    });
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    await w().start();
  }, 180_000);

  afterAll(async () => {
    try {
      await worker?.stop();
      const file = process.env.VS004_EVIDENCE_FILE;
      if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
    } finally {
      await api?.close();
      await queueKeys();
    }
  });

  // ---- small helpers of the assertions ---------------------------------------------------------
  const only = <T>(items: readonly T[]): T => {
    const [one] = items;
    if (one === undefined) throw new Error('expected at least one item');
    return one;
  };
  const refused = (result: CallResult, status: number, code: string): void => {
    expect([result.status, result.code]).toEqual([status, code]);
  };
  /** The server's refusal bytes without the per-request identifiers. */
  const refusalBytes = (result: CallResult): string => JSON.stringify(result.body.error);
  const allIdentical = (results: readonly CallResult[]): void => {
    const first = refusalBytes(only(results));
    for (const result of results) expect(refusalBytes(result)).toBe(first);
  };
  const technicianOf = async (offerId: string): Promise<string> =>
    String(
      (
        await sql<{ technician_id: string }>(
          'SELECT technician_id FROM fulfillment.job_offers WHERE id = $1',
          [offerId],
        )
      )[0]?.technician_id,
    );
  async function offerTo(
    requestId: string,
    prefix: string,
  ): Promise<{ id: string; technician_id: string }> {
    const made = await offerNext(requestId, prefix);
    expect([made.status, made.code]).toEqual([200, undefined]);
    const id = (made.data.offer as { id: string }).id;
    return { id, technician_id: await technicianOf(id) };
  }
  async function schedule(
    step: string,
    technicianId: string,
    requestId: string,
    window: { starts_at: string; ends_at: string },
  ): Promise<string> {
    const scheduled = await act(
      step,
      techActor(technicianId),
      'scheduleAppointment',
      'POST',
      `/technician/service-requests/${requestId}/appointment`,
      {
        starts_at: window.starts_at,
        ends_at: iso(2 * HOUR, Date.parse(window.starts_at)),
      },
      (r) => `appointment ${String((r.data.appointment as { state?: string } | undefined)?.state)}`,
    );
    expect([scheduled.status, scheduled.code]).toEqual([201, undefined]);
    return (scheduled.data.appointment as { id: string }).id;
  }
  const COMPANY: Record<string, 'A' | 'B'> = {};
  const companyOf = (technicianId: string): 'A' | 'B' => COMPANY[technicianId] ?? 'B';
  /** A technician of the same company who is not `id`, and one of the other company. */
  const colleagueOf = (id: string): string =>
    [...roster.keys()].find(
      (t) => t !== id && t !== blockedTech && companyOf(t) === companyOf(id),
    ) ?? '';
  const foreignOf = (id: string): string =>
    [...roster.keys()].find((t) => t !== blockedTech && companyOf(t) !== companyOf(id)) ?? '';
  const eligibleOthers = (...exclude: string[]): string[] =>
    [...roster.keys()].filter((id) => id !== blockedTech && !exclude.includes(id));

  let techA = '';
  let techB = '';
  let techC = '';
  let techD = '';
  let blockedTech = '';

  // =================================================================================================
  // 0 and 1. fail closed, then the fixtures
  // =================================================================================================
  test('0. with no policy version nothing is bookable and nothing is written (fail closed first)', async () => {
    scenario = '0 fail closed';
    const before = JSON.stringify(
      await sql('SELECT count(*) AS n FROM fulfillment.service_requests'),
    );
    const booking = await act(
      'book with no active scheduling policy',
      homeowner1(),
      'createServiceRequest',
      'POST',
      '/service-requests',
      {
        property_id: propertyId,
        diagnostic_case_id: caseId,
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [windowOf(3)],
      },
    );
    refused(booking, 422, 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE');
    expect(
      JSON.stringify(await sql('SELECT count(*) AS n FROM fulfillment.service_requests')),
    ).toBe(before);
    // and an anonymous caller never reaches the route
    refused(
      await act('book anonymously', nobody, 'createServiceRequest', 'POST', '/service-requests', {
        property_id: propertyId,
        diagnostic_case_id: caseId,
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [windowOf(3)],
      }),
      401,
      'AUTH_REQUIRED',
    );
  });

  test('1. fixtures: policy versions through Trust & Risk, five technicians through the real onboarding path, coverage, one block', async () => {
    scenario = '1 fixtures';
    await activatePolicy(technicianCompliancePolicy.name, {
      requiredCredentialCodes: [FIXTURE_CODE],
      requiredSkillIds: [],
    });
    await activatePolicy('fulfillment.matching', {
      offerExpiryMinutes: 120,
      maxSimultaneousOffers: 2,
      maxCandidatesTried: 2,
      orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
    });
    await activatePolicy('fulfillment.scheduling', {
      bookableTradeCodes: ['PLUMBING'],
      arrivalWindowMinutes: 120,
      leadDays: 1,
      horizonDays: 14,
      maxReschedulesPerSide: 2,
    });
    // FIX-FUL-006: the booking blocks (OD-W4-17 starting values, fixture data)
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
    techA = await technician(companyA, 'technician-A');
    techB = await technician(companyA, 'technician-B');
    techC = await technician(companyB, 'technician-C');
    techD = await technician(companyB, 'technician-D');
    blockedTech = await technician(companyB, 'technician-blocked');
    await setCoverage([ZIP_COVERED]);
    await inTx((tx) =>
      a().risk.commands.createEligibilityBlock(tx, {
        subject: { type: 'technician', id: blockedTech },
        reasonCode: 'MANUAL_STAFF_BLOCK',
        // FIX-RISK-014 D-3: a person's block records a reason
        reason: 'Blocked by staff for this test',
        operationId: randomUUID(),
        actor: { type: 'user', id: staff.userId },
      }),
    );
    expect(roster.size).toBe(5);
    expect(new Set([techA, techB, techC, techD, blockedTech]).size).toBe(5);
  });

  // =================================================================================================
  // 2. the journey
  // =================================================================================================
  let requestId = '';
  let journeyOffer = { id: '', technician_id: '' };
  let journeyAppointment = '';
  let journeyWindow = { starts_at: '', ends_at: '' };

  test('2a. request: the homeowner books from the published result; only the homeowner reads it', async () => {
    scenario = '2 journey';
    const booked = await book('homeowner books from the published result');
    requestId = booked.id;
    journeyWindow = booked.window;
    expect(await requestState(requestId)).toBe('CREATED');
    const read = await act(
      'homeowner reads the request',
      homeowner1(),
      'getServiceRequest',
      'GET',
      `/service-requests/${requestId}`,
      undefined,
      (r) => `request ${String(r.data.state)}`,
    );
    expect(read.status).toBe(200);
    // the cast that must not read it: another household, a stranger, a technician, anonymous
    const outsiders = [
      await act(
        'other homeowner reads the request',
        homeowner2(),
        'getServiceRequest',
        'GET',
        `/service-requests/${requestId}`,
      ),
      await act(
        'stranger reads the request',
        strangerActor(),
        'getServiceRequest',
        'GET',
        `/service-requests/${requestId}`,
      ),
      await act(
        'technician reads the homeowner request',
        techActor(techA),
        'getServiceRequest',
        'GET',
        `/service-requests/${requestId}`,
      ),
    ];
    for (const r of outsiders) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(outsiders);
    refused(
      await act(
        'anonymous reads the request',
        nobody,
        'getServiceRequest',
        'GET',
        `/service-requests/${requestId}`,
      ),
      401,
      'AUTH_REQUIRED',
    );
    // a homeowner and a technician cannot run the dispatch routes; the staff routes are staff only
    const before = await fingerprint(requestId);
    for (const who of [homeowner1(), techActor(techA)]) {
      refused(
        await act(
          'non-staff starts matching',
          who,
          'startMatching',
          'POST',
          `/manage/service-requests/${requestId}/start-matching`,
        ),
        403,
        'AUTH_FORBIDDEN',
      );
    }
    expect(await fingerprint(requestId)).toBe(before);
  });

  test('2b. candidates: only eligible technicians are admitted; the blocked technician is never a candidate or offered', async () => {
    const { started, generated } = await matchingSteps(requestId, 'ops');
    expect((started.data.request as { state: string }).state).toBe('MATCHING');
    expect(generated.data).toMatchObject({ routed_to: 'OFFERING', reason: null, admitted: 4 });
    const list = await act(
      'ops reads the candidates',
      ops(),
      'getMatchCandidates',
      'GET',
      `/manage/service-requests/${requestId}/candidates`,
    );
    const candidates = list.data.candidates as {
      technician_id: string;
      rank: number;
      eligibility_result: string;
    }[];
    expect(candidates.map((c) => c.technician_id).sort()).toEqual(
      [techA, techB, techC, techD].sort(),
    );
    expect(candidates.every((c) => c.eligibility_result === 'ELIGIBLE')).toBe(true);
    expect(candidates.map((c) => c.rank).sort()).toEqual([1, 2, 3, 4]);
    // the blocked technician: refused with its reason, recorded, never admitted
    const refusals = await sql<{ decision_code: string; reason_codes: string }>(
      `SELECT decision_code, reason_codes::text AS reason_codes FROM fulfillment.fulfillment_decisions
        WHERE service_request_id = $1 AND technician_id = $2`,
      [requestId, blockedTech],
    );
    expect(refusals.length).toBeGreaterThanOrEqual(1);
    expect(
      await sql('SELECT 1 FROM fulfillment.match_candidates WHERE technician_id = $1', [
        blockedTech,
      ]),
    ).toHaveLength(0);
  });

  test('2c. offer: one open offer to the first candidate; the offered technician and nobody else can read it', async () => {
    journeyOffer = await offerTo(requestId, 'ops');
    expect(journeyOffer.technician_id).not.toBe(blockedTech);
    const mine = techActor(journeyOffer.technician_id);
    const read = await act(
      'technician reads the offer',
      mine,
      'getJobOffer',
      'GET',
      `/technician/job-offers/${journeyOffer.id}`,
      undefined,
      (r) => `offer ${String(r.data.state)}`,
    );
    expect(read.status).toBe(200);
    // area level only: no street address, name or household in the technician's view
    expect(JSON.stringify(read.body)).not.toMatch(/Wandering Heron|Sugarbrook|household/i);
    const other = techActor(foreignOf(journeyOffer.technician_id));
    const outsiders = [
      await act(
        'technician of another company reads the offer',
        other,
        'getJobOffer',
        'GET',
        `/technician/job-offers/${journeyOffer.id}`,
      ),
      await act(
        'stranger reads the offer',
        strangerActor(),
        'getJobOffer',
        'GET',
        `/technician/job-offers/${journeyOffer.id}`,
      ),
      await act(
        'homeowner reads the offer',
        homeowner1(),
        'getJobOffer',
        'GET',
        `/technician/job-offers/${journeyOffer.id}`,
      ),
      await act(
        'ops staff reads the technician offer',
        ops(),
        'getJobOffer',
        'GET',
        `/technician/job-offers/${journeyOffer.id}`,
      ),
      await act(
        'technician reads an unknown offer',
        mine,
        'getJobOffer',
        'GET',
        `/technician/job-offers/${randomUUID()}`,
      ),
    ];
    for (const r of outsiders) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(outsiders);
  });

  test('2d. accept: a homeowner or another technician cannot accept; the offered technician does, once, through its own session', async () => {
    const offered = techActor(journeyOffer.technician_id);
    const before = await fingerprint(requestId);
    const attempts = [
      await act(
        'homeowner accepts as the technician',
        homeowner1(),
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${journeyOffer.id}/accept`,
      ),
      await act(
        'stranger accepts',
        strangerActor(),
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${journeyOffer.id}/accept`,
      ),
      await act(
        'ops staff accepts as the technician',
        ops(),
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${journeyOffer.id}/accept`,
      ),
    ];
    for (const r of attempts) refused(r, 403, 'AUTH_FORBIDDEN');
    allIdentical(attempts);
    refused(
      await act(
        'anonymous accepts',
        nobody,
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${journeyOffer.id}/accept`,
      ),
      401,
      'AUTH_REQUIRED',
    );
    // a technician of the same company who was not offered: the command refuses it (organization check passes)
    const colleague = colleagueOf(journeyOffer.technician_id);
    refused(
      await act(
        'colleague of the offered technician accepts',
        techActor(colleague),
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${journeyOffer.id}/accept`,
      ),
      403,
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    );
    expect(await fingerprint(requestId)).toBe(before);
    const accepted = await act(
      'technician accepts',
      offered,
      'acceptJobOffer',
      'POST',
      `/technician/job-offers/${journeyOffer.id}/accept`,
      undefined,
      (r) =>
        `offer ${String((r.data.offer as { state?: string }).state)}, assignment ${String((r.data.assignment as { id?: string } | undefined)?.id !== undefined)}`,
    );
    expect([accepted.status, accepted.code]).toEqual([200, undefined]);
    expect(await requestState(requestId)).toBe('ASSIGNED');
    const assignments = await sql(
      'SELECT 1 FROM fulfillment.assignments WHERE service_request_id = $1 AND ended_at IS NULL',
      [requestId],
    );
    expect(assignments).toHaveLength(1);
    // the siblings are withdrawn, none left open
    const states = (await offersOf(requestId)).map((o) => o.state);
    expect(states.filter((x) => x === 'ACCEPTED')).toHaveLength(1);
    expect(states.filter((x) => x === 'OFFERED' || x === 'CREATED')).toHaveLength(0);
    // a replay by the same technician answers the same result and writes nothing
    const replay = await act(
      'technician accepts again (replay)',
      offered,
      'acceptJobOffer',
      'POST',
      `/technician/job-offers/${journeyOffer.id}/accept`,
    );
    expect(replay.status).toBe(200);
    expect(
      await sql('SELECT 1 FROM fulfillment.assignments WHERE service_request_id = $1', [requestId]),
    ).toHaveLength(1);
  });

  test('2d2. brief: only the assigned technician reads the diagnostic brief of the booked result; everyone else is refused alike', async () => {
    const path = `/technician/service-requests/${requestId}/diagnostic-brief`;
    const mine = techActor(journeyOffer.technician_id);
    const brief = await act(
      'assigned technician reads the diagnostic brief',
      mine,
      'getTechnicianDiagnosticBrief',
      'GET',
      path,
      undefined,
      (r) => `brief ${String(r.data.state)}`,
    );
    expect([brief.status, brief.code]).toEqual([200, undefined]);
    expect(brief.data).toMatchObject({ label: 'PRELIMINARY', technician_confirmed: false });
    const outsiders = [
      await act(
        'colleague reads the diagnostic brief',
        techActor(colleagueOf(journeyOffer.technician_id)),
        'getTechnicianDiagnosticBrief',
        'GET',
        path,
      ),
      await act(
        'technician of another company reads the diagnostic brief',
        techActor(foreignOf(journeyOffer.technician_id)),
        'getTechnicianDiagnosticBrief',
        'GET',
        path,
      ),
      await act(
        'homeowner reads the technician brief',
        homeowner1(),
        'getTechnicianDiagnosticBrief',
        'GET',
        path,
      ),
      await act(
        'stranger reads the technician brief',
        strangerActor(),
        'getTechnicianDiagnosticBrief',
        'GET',
        path,
      ),
    ];
    for (const r of outsiders) refused(r, 403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
    allIdentical(outsiders);
    refused(
      await act(
        'anonymous reads the technician brief',
        nobody,
        'getTechnicianDiagnosticBrief',
        'GET',
        path,
      ),
      401,
      'AUTH_REQUIRED',
    );
  });

  test('2e. schedule: the assigned technician proposes a window inside the homeowner window; nobody else can', async () => {
    const colleague = colleagueOf(journeyOffer.technician_id);
    const foreign = foreignOf(journeyOffer.technician_id);
    const before = await fingerprint(requestId);
    const body = {
      starts_at: journeyWindow.starts_at,
      ends_at: iso(2 * HOUR, Date.parse(journeyWindow.starts_at)),
    };
    const tries = [
      await act(
        'homeowner schedules as the technician',
        homeowner1(),
        'scheduleAppointment',
        'POST',
        `/technician/service-requests/${requestId}/appointment`,
        body,
      ),
      await act(
        'stranger schedules',
        strangerActor(),
        'scheduleAppointment',
        'POST',
        `/technician/service-requests/${requestId}/appointment`,
        body,
      ),
    ];
    tries.push(
      await act(
        'colleague of the assigned technician schedules the job',
        techActor(colleague),
        'scheduleAppointment',
        'POST',
        `/technician/service-requests/${requestId}/appointment`,
        body,
      ),
      await act(
        'technician of another company schedules the job',
        techActor(foreign),
        'scheduleAppointment',
        'POST',
        `/technician/service-requests/${requestId}/appointment`,
        body,
      ),
    );
    // FIX-FUL-008: the route takes the brief's proof first, so every non-assignee meets one refusal
    for (const r of tries) refused(r, 403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
    allIdentical(tries);
    expect(await fingerprint(requestId)).toBe(before);
    journeyAppointment = await schedule(
      'technician schedules the visit',
      journeyOffer.technician_id,
      requestId,
      journeyWindow,
    );
    expect(await requestState(requestId)).toBe('SCHEDULED');
    const seen = await act(
      'homeowner reads the appointment',
      homeowner1(),
      'getAppointment',
      'GET',
      `/appointments/${journeyAppointment}`,
      undefined,
      (r) => `appointment ${String(r.data.state)}`,
    );
    expect(seen.data).toMatchObject({ state: 'CONFIRMED' });
    refused(
      await act(
        'other homeowner reads the appointment',
        homeowner2(),
        'getAppointment',
        'GET',
        `/appointments/${journeyAppointment}`,
      ),
      403,
      'AUTH_FORBIDDEN',
    );
  });

  test('2f. en route and arrive: only the assigned technician; out-of-order marks are refused; the homeowner sees each state', async () => {
    const t = techActor(journeyOffer.technician_id);
    const colleague = colleagueOf(journeyOffer.technician_id);
    const foreign = foreignOf(journeyOffer.technician_id);
    const before = await fingerprint(requestId);
    const early = await act(
      'technician marks arrived before en route',
      t,
      'markTechnicianArrived',
      'POST',
      `/technician/appointments/${journeyAppointment}/arrived`,
    );
    refused(early, 409, 'FULFILLMENT_INVALID_STATE_TRANSITION');
    // FIX-FUL-008: the route takes the brief's proof first, so every non-assignee meets one refusal
    const others: CallResult[] = [];
    for (const [name, who] of [
      ['homeowner', homeowner1()],
      ['stranger', strangerActor()],
      ['colleague of the assigned technician', techActor(colleague)],
      ['technician of another company', techActor(foreign)],
    ] as const) {
      others.push(
        await act(
          `${name} marks en route`,
          who,
          'markTechnicianEnRoute',
          'POST',
          `/technician/appointments/${journeyAppointment}/en-route`,
        ),
      );
    }
    for (const r of others) refused(r, 403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
    allIdentical(others);
    expect(await fingerprint(requestId)).toBe(before);
    // G-FUL-007-1: the visit is days ahead. The assigned technician is not offered "on the way" and is
    // refused it with its own reason, so the homeowner keeps the free cancellation until the day comes
    const words = async (
      name: string,
      who: Parameters<typeof act>[1],
      operationId: string,
      path: string,
    ) =>
      (await act(name, who, operationId, 'GET', `${path}/${journeyAppointment}`)).data
        .allowed_actions;
    expect(
      await words(
        'technician reads the visit days before',
        t,
        'getTechnicianAppointment',
        '/technician/appointments',
      ),
    ).not.toContain('MARK_EN_ROUTE');
    const tooEarly = await act(
      'technician marks en route days before the visit',
      t,
      'markTechnicianEnRoute',
      'POST',
      `/technician/appointments/${journeyAppointment}/en-route`,
    );
    refused(tooEarly, 409, 'FULFILLMENT_PRECONDITION_NOT_MET');
    expect(JSON.stringify(tooEarly.body)).toContain('VISIT_DAY_NOT_REACHED');
    expect(await fingerprint(requestId)).toBe(before);
    expect(
      await words('homeowner reads the visit', homeowner1(), 'getAppointment', '/appointments'),
    ).toHaveProperty('cancel.reason_codes.0');
    await visitDayHasCome(sql, journeyAppointment);
    expect(
      await words(
        'technician reads the visit on its day',
        t,
        'getTechnicianAppointment',
        '/technician/appointments',
      ),
    ).toContain('MARK_EN_ROUTE');
    const enRoute = await act(
      'technician marks en route',
      t,
      'markTechnicianEnRoute',
      'POST',
      `/technician/appointments/${journeyAppointment}/en-route`,
      undefined,
      (r) => `appointment ${String((r.data.appointment as { state?: string }).state)}`,
    );
    expect([enRoute.status, enRoute.code]).toEqual([200, undefined]);
    expect(
      (
        await act(
          'homeowner reads the appointment',
          homeowner1(),
          'getAppointment',
          'GET',
          `/appointments/${journeyAppointment}`,
          undefined,
          (r) => `appointment ${String(r.data.state)}`,
        )
      ).data,
    ).toMatchObject({ state: 'EN_ROUTE' });
    const arrived = await act(
      'technician marks arrived',
      t,
      'markTechnicianArrived',
      'POST',
      `/technician/appointments/${journeyAppointment}/arrived`,
      undefined,
      (r) => `appointment ${String((r.data.appointment as { state?: string }).state)}`,
    );
    expect([arrived.status, arrived.code]).toEqual([200, undefined]);
    expect(
      (
        await act(
          'homeowner reads the appointment',
          homeowner1(),
          'getAppointment',
          'GET',
          `/appointments/${journeyAppointment}`,
          undefined,
          (r) => `appointment ${String(r.data.state)}`,
        )
      ).data,
    ).toMatchObject({ state: 'ARRIVED' });
  });

  // =================================================================================================
  // 3. concurrency: two technicians race for one job
  // =================================================================================================
  test('3. two technicians accept the same job at once: exactly one assignment, the loser is told the truth (3 rounds)', async () => {
    for (let round = 1; round <= 3; round += 1) {
      scenario = `3 race ${String(round)}`;
      const booked = await book(
        `round ${String(round)}: homeowner books`,
        propertyId,
        caseId,
        3 + round,
      );
      const id = booked.id;
      await matchingSteps(id, `round ${String(round)}`);
      const first = await offerTo(id, `round ${String(round)}`);
      const second = await offerTo(id, `round ${String(round)}`);
      expect(first.technician_id).not.toBe(second.technician_id);
      const beforeRace = (await offersOf(id)).map((o) => o.state);
      expect(beforeRace).toEqual(['OFFERED', 'OFFERED']);
      const results = await Promise.all(
        [first, second].map((o) =>
          act(
            `round ${String(round)}: technician accepts (simultaneous)`,
            techActor(o.technician_id),
            'acceptJobOffer',
            'POST',
            `/technician/job-offers/${o.id}/accept`,
          ),
        ),
      );
      const winners = results.filter((r) => r.status === 200);
      const losers = results.filter((r) => r.status !== 200);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      const loserResult = only(losers);
      const loserCode = String(loserResult.code);
      expect([
        'VERSION_CONFLICT',
        'FULFILLMENT_INVALID_STATE_TRANSITION',
        'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
      ]).toContain(loserCode);
      const winnerOffer = results[0]?.status === 200 ? first : second;
      const loserOffer = winnerOffer === first ? second : first;
      // the stored truth: one accepted offer, one withdrawn, one live assignment, the request ASSIGNED
      const offers = await offersOf(id);
      expect(offers.find((o) => o.id === winnerOffer.id)?.state).toBe('ACCEPTED');
      expect(offers.find((o) => o.id === loserOffer.id)?.state).toBe('WITHDRAWN');
      const live = await sql<{ id: string; technician_id: string }>(
        'SELECT id, technician_id FROM fulfillment.assignments WHERE service_request_id = $1 AND ended_at IS NULL',
        [id],
      );
      expect(live).toHaveLength(1);
      expect(live[0]?.technician_id).toBe(winnerOffer.technician_id);
      expect(await requestState(id)).toBe('ASSIGNED');
      expect((await outboxTypes(id)).filter((t) => t === 'technician_assigned')).toHaveLength(1);
      // the loser reads its own offer and sees what happened (honest state), and a retry is refused with the exact code
      const seen = await act(
        `round ${String(round)}: loser reads its offer`,
        techActor(loserOffer.technician_id),
        'getJobOffer',
        'GET',
        `/technician/job-offers/${loserOffer.id}`,
        undefined,
        (r) => `offer ${String(r.data.state)}`,
      );
      expect(seen.data).toMatchObject({ state: 'WITHDRAWN' });
      const before = await fingerprint(id);
      const retry = await act(
        `round ${String(round)}: loser accepts again`,
        techActor(loserOffer.technician_id),
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${loserOffer.id}/accept`,
      );
      refused(retry, 409, 'FULFILLMENT_INVALID_STATE_TRANSITION');
      expect(await fingerprint(id)).toBe(before);
    }
  });

  // =================================================================================================
  // 4. expiry reaches a person; the person resolves it through the interim dispatch routes (OD-W4-01)
  // =================================================================================================
  test('4. an unanswered offer expires, the next is tried, and when candidates run out a person is asked and resolves it', async () => {
    scenario = '4 expiry';
    const booked = await book('homeowner books', propertyId, caseId, 8);
    const id = booked.id;
    await matchingSteps(id, 'ops');
    const first = await offerTo(id, 'ops');
    // time passes: the offer's two hours are over (the Fulfillment clock of the suite)
    skewMs = 3 * HOUR;
    try {
      const beforeLate = await fingerprint(id);
      const late = await act(
        'technician accepts after the offer expired',
        techActor(first.technician_id),
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${first.id}/accept`,
      );
      refused(late, 409, 'FULFILLMENT_OFFER_EXPIRED');
      expect(await fingerprint(id)).toBe(beforeLate);
      expect((await offersOf(id))[0]?.state).toBe('OFFERED');
      expect(await requestState(id)).toBe('OFFERING');
      expect(await runJob(jobs().expireJobOffers)).toMatchObject({
        outcome: 'succeeded',
        summary: { scanned: 1, done: 1, failed: 0 },
      });
      expect((await offersOf(id))[0]?.state).toBe('EXPIRED');
      expect(await runJob(jobs().dispatchRetry)).toMatchObject({
        outcome: 'succeeded',
        summary: { done: 1, failed: 0 },
      });
      const offersAfter = await offersOf(id);
      expect(offersAfter).toHaveLength(2);
      const secondOffer = offersAfter[1];
      expect(secondOffer?.state).toBe('OFFERED');
      expect(secondOffer?.technician_id).not.toBe(first.technician_id);
      skewMs = 6 * HOUR;
      expect(await runJob(jobs().expireJobOffers)).toMatchObject({
        summary: { scanned: 1, done: 1, failed: 0 },
      });
      expect(await runJob(jobs().dispatchRetry)).toMatchObject({
        outcome: 'succeeded',
        summary: { done: 1, failed: 0 },
      });
      expect((await offersOf(id)).map((o) => o.state)).toEqual(['EXPIRED', 'EXPIRED']);
    } finally {
      skewMs = 0;
    }
    // automation failed: the request is in manual dispatch and a person can see it
    expect(await requestState(id)).toBe('MANUAL_DISPATCH');
    expect(await outboxTypes(id)).toEqual(
      expect.arrayContaining(['job_offer_expired', 'manual_dispatch_required']),
    );
    const listed = await act(
      'ops lists the open dispatch exceptions',
      ops(),
      'listOpenDispatchExceptions',
      'GET',
      '/manage/dispatch-exceptions',
      undefined,
      (r) => `${String((r.data.exceptions as unknown[]).length)} open`,
    );
    const entry = (
      listed.data.exceptions as { service_request_id: string; state: string; reason: string }[]
    ).find((e) => e.service_request_id === id);
    expect(entry).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'MAX_CANDIDATES_REACHED' });
    // nobody but staff can see or resolve it
    const beforeNonStaff = await fingerprint(id);
    for (const who of [homeowner1(), techActor(techA), strangerActor()]) {
      refused(
        await act(
          'non-staff lists the dispatch exceptions',
          who,
          'listOpenDispatchExceptions',
          'GET',
          '/manage/dispatch-exceptions',
        ),
        403,
        'AUTH_FORBIDDEN',
      );
      refused(
        await act(
          'non-staff assigns a technician',
          who,
          'assignTechnician',
          'POST',
          `/manage/service-requests/${id}/assign`,
          { assignee_technician_id: techA },
        ),
        403,
        'AUTH_FORBIDDEN',
      );
    }
    expect(await fingerprint(id)).toBe(beforeNonStaff);
    // the person resolves it: assigns a technician who was not tried; eligibility is re-checked, not waived
    const tried = (await offersOf(id)).map((o) => o.technician_id);
    const chosen = eligibleOthers(...tried)[0] ?? '';
    const assigned = await act(
      'ops assigns a technician by hand',
      ops(),
      'assignTechnician',
      'POST',
      `/manage/service-requests/${id}/assign`,
      { assignee_technician_id: chosen },
      (r) => `request ${String((r.data.request as { state?: string } | undefined)?.state)}`,
    );
    expect([assigned.status, assigned.code]).toEqual([200, undefined]);
    expect(await requestState(id)).toBe('ASSIGNED');
    // the record names the person: the last attempt is a MANUAL one by the staff user, after the automated ones
    const attempts = await sql<{
      mode: string;
      outcome_code: string;
      actor_user_id: string | null;
    }>(
      'SELECT mode, outcome_code, actor_user_id FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 ORDER BY attempt_number',
      [id],
    );
    expect(attempts.map((x) => `${x.mode}:${x.outcome_code}`)).toEqual([
      'AUTOMATED:CANDIDATES_GENERATED',
      'AUTOMATED:OFFERED',
      'AUTOMATED:EXPIRED',
      'AUTOMATED:OFFERED',
      'AUTOMATED:EXPIRED',
      'AUTOMATED:ESCALATED_MAX_CANDIDATES_REACHED',
      'MANUAL:MANUAL_ASSIGNED',
    ]);
    expect(attempts.at(-1)?.actor_user_id).toBe(staff.userId);
    const apt = await schedule(
      'the manually assigned technician schedules',
      chosen,
      id,
      booked.window,
    );
    await visitDayHasCome(sql, apt);
    expect(
      (
        await act(
          'technician marks en route',
          techActor(chosen),
          'markTechnicianEnRoute',
          'POST',
          `/technician/appointments/${apt}/en-route`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await act(
          'technician marks arrived',
          techActor(chosen),
          'markTechnicianArrived',
          'POST',
          `/technician/appointments/${apt}/arrived`,
        )
      ).status,
    ).toBe(200);
  });

  // =================================================================================================
  // 5. no eligible technician
  // =================================================================================================
  test('5. no eligible technician: the request goes to manual dispatch, eligibility is never relaxed, a person resolves it', async () => {
    scenario = '5 no eligible';
    const booked = await book(
      'homeowner books inside a service region, outside every contractor coverage',
      property2Id,
      case2Id,
      9,
    );
    const id = booked.id;
    const { generated } = await matchingSteps(id, 'ops');
    expect(generated.data).toMatchObject({
      routed_to: 'MANUAL_DISPATCH',
      reason: 'NO_ELIGIBLE_CANDIDATE',
      admitted: 0,
    });
    expect(await requestState(id)).toBe('MANUAL_DISPATCH');
    expect(await offersOf(id)).toHaveLength(0);
    expect(await outboxTypes(id)).toContain('manual_dispatch_required');
    const listed = await act(
      'ops lists the open dispatch exceptions',
      ops(),
      'listOpenDispatchExceptions',
      'GET',
      '/manage/dispatch-exceptions',
    );
    expect(JSON.stringify(listed.data)).toContain(id);
    // offering is refused while no candidate exists
    const offerTry = await offerNext(id, 'ops');
    refused(offerTry, 409, 'FULFILLMENT_PRECONDITION_NOT_MET');
    // the person tries to assign a technician who does not cover the area: refused, nothing changes
    const before = await fingerprint(id);
    const tooEarly = await act(
      'ops assigns a technician who does not cover the area',
      ops(),
      'assignTechnician',
      'POST',
      `/manage/service-requests/${id}/assign`,
      { assignee_technician_id: techA },
    );
    refused(tooEarly, 422, 'FULFILLMENT_NOT_ELIGIBLE');
    expect(await fingerprint(id)).toBe(before);
    // the world changes through the real routes (the companies' administrators extend their zones), then assign
    await setCoverage([ZIP_COVERED, ZIP_UNCOVERED]);
    // FIX-OPS-006: the person resolves it through a manual action on the request's case (scenario 4c
    // keeps the direct route): the technician is recorded with the proposal, and the execute runs
    // Fulfillment's own assign, which checks eligibility again
    // the request's dispatch case is the one the intake opened from `manual_dispatch_required`
    const [intake] = await sql<{ id: string }>(
      "SELECT id FROM operations.ops_cases WHERE case_kind = 'DISPATCH' AND subject_id = $1",
      [id],
    );
    const read = await act(
      'ops reads the dispatch case',
      ops(),
      'getOpsCase',
      'GET',
      `/manage/ops/cases/${intake?.id ?? ''}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const opsCase = read.data.case as { id: string; version: number };
    const proposed = await act(
      'ops proposes the assign of a technician who now covers the area',
      ops(),
      'proposeOpsManualAction',
      'POST',
      `/manage/ops/cases/${opsCase.id}/manual-actions`,
      {
        action_kind: 'DISPATCH_ASSIGN',
        target_type: 'SERVICE_REQUEST',
        target_id: id,
        reason_code: 'NO_ELIGIBLE_TECHNICIAN',
        input: { assignee_technician_id: techA },
        expected_version: opsCase.version,
      },
    );
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const action = proposed.data.manual_action as { id: string; version: number };
    const authorizedAction = await act(
      'ops authorizes the assign',
      ops(),
      'authorizeOpsManualAction',
      'POST',
      `/manage/ops/manual-actions/${action.id}/authorization`,
      { expected_version: action.version },
    );
    expect(authorizedAction.status, JSON.stringify(authorizedAction.body)).toBe(200);
    const executed = await act(
      'ops executes the assign',
      ops(),
      'executeOpsManualAction',
      'POST',
      `/manage/ops/manual-actions/${action.id}/execution`,
      { expected_version: (authorizedAction.data.manual_action as { version: number }).version },
    );
    expect(executed.status, JSON.stringify(executed.body)).toBe(202);
    // the owning call runs after the answer: wait for its recorded result
    let outcome: { state: string; outcome_code: string | null } | undefined;
    for (let i = 0; i < 100; i += 1) {
      [outcome] = await sql<{ state: string; outcome_code: string | null }>(
        'SELECT state, outcome_code FROM operations.manual_actions WHERE id = $1',
        [action.id],
      );
      if (outcome?.state !== 'EXECUTING') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(outcome).toEqual({ state: 'SUCCEEDED', outcome_code: 'APPLIED' });
    expect(await requestState(id)).toBe('ASSIGNED');
    // one assignment, to the recorded technician
    expect(
      await sql('SELECT technician_id FROM fulfillment.assignments WHERE service_request_id = $1', [
        id,
      ]),
    ).toEqual([{ technician_id: techA }]);
    const apt = await schedule('the assigned technician schedules', techA, id, booked.window);
    await visitDayHasCome(sql, apt);
    expect(
      (
        await act(
          'technician marks en route',
          techActor(techA),
          'markTechnicianEnRoute',
          'POST',
          `/technician/appointments/${apt}/en-route`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await act(
          'technician marks arrived',
          techActor(techA),
          'markTechnicianArrived',
          'POST',
          `/technician/appointments/${apt}/arrived`,
        )
      ).status,
    ).toBe(200);
  });

  // =================================================================================================
  // 6. suspension mid-flow (the real worker process over a real Redis)
  // =================================================================================================
  async function suspend(technicianId: string): Promise<CallResult> {
    const got = await world.get(staff, 'getTechnician', `/technicians/${technicianId}`);
    return act(
      'ops suspends the technician',
      ops(),
      'suspendTechnician',
      'POST',
      `/manage/technicians/${technicianId}/suspend`,
      { expected_version: got.data.version, reason_code: 'CREDENTIAL_EXPIRED' },
    );
  }

  // the request of scenario 6 whose assigned technician was suspended, kept for the two gap pins below
  let flagged = { requestId: '', technicianId: '', appointmentId: '' };

  test('6. a technician is suspended while holding an offer and again after scheduling: both layers hold and a person sees the request', async () => {
    scenario = '6 suspension';
    const booked = await book('homeowner books', propertyId, caseId, 10);
    const id = booked.id;
    await matchingSteps(id, 'ops');
    const x = await offerTo(id, 'ops');
    const y = await offerTo(id, 'ops');
    // the worker is down while the suspension is made, so the event waits in the outbox: the only
    // thing between the suspended technician and the job is the fresh eligibility check at acceptance
    await w().stop();
    const suspended = await suspend(x.technician_id);
    expect([suspended.status, suspended.code]).toEqual([200, undefined]);
    const before = await fingerprint(id);
    const early = await act(
      'the suspended technician accepts before the worker has run',
      techActor(x.technician_id),
      'acceptJobOffer',
      'POST',
      `/technician/job-offers/${x.id}/accept`,
    );
    refused(early, 422, 'FULFILLMENT_NOT_ELIGIBLE');
    expect(await fingerprint(id)).toBe(before);
    expect((await offersOf(id)).find((o) => o.id === x.id)?.state).toBe('OFFERED');
    await w().start();
    await until(
      "the worker to withdraw the suspended technician's offer",
      async () => (await offersOf(id)).find((o) => o.id === x.id)?.state === 'WITHDRAWN',
    );
    expect((await offersOf(id)).find((o) => o.id === y.id)?.state).toBe('OFFERED');
    const withdrawn = await sql<{ decision_code: string; reason_codes: string }>(
      'SELECT decision_code, reason_codes::text AS reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND technician_id = $2',
      [id, x.technician_id],
    );
    expect(withdrawn).toEqual([
      { decision_code: 'ADMISSION_WITHDRAWN', reason_codes: '{TECHNICIAN_SUSPENDED}' },
    ]);
    const late = await act(
      'the suspended technician accepts after the worker has run',
      techActor(x.technician_id),
      'acceptJobOffer',
      'POST',
      `/technician/job-offers/${x.id}/accept`,
    );
    refused(late, 409, 'FULFILLMENT_INVALID_STATE_TRANSITION');
    // the other offer is still good: that technician accepts and schedules
    expect(
      (
        await act(
          'the other technician accepts',
          techActor(y.technician_id),
          'acceptJobOffer',
          'POST',
          `/technician/job-offers/${y.id}/accept`,
        )
      ).status,
    ).toBe(200);
    const apt = await schedule(
      'the assigned technician schedules',
      y.technician_id,
      id,
      booked.window,
    );
    await visitDayHasCome(sql, apt);
    // the assigned technician is suspended before going en route (the worker is running)
    expect((await suspend(y.technician_id)).status).toBe(200);
    // by design (specification A-9) nothing is reassigned automatically: the worker records a decision a person reads
    await until(
      'the worker to flag the assigned technician as unavailable',
      async () =>
        (
          await sql(
            "SELECT 1 FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND technician_id = $2 AND decision_code = 'ASSIGNED_TECHNICIAN_UNAVAILABLE'",
            [id, y.technician_id],
          )
        ).length === 1,
    );
    expect(await requestState(id)).toBe('SCHEDULED');
    const listed = await act(
      'ops lists the open dispatch exceptions',
      ops(),
      'listOpenDispatchExceptions',
      'GET',
      '/manage/dispatch-exceptions',
      undefined,
      (r) => `${String((r.data.exceptions as unknown[]).length)} open`,
    );
    const entry = (
      listed.data.exceptions as { service_request_id: string; reason: string; state: string }[]
    ).find((e) => e.service_request_id === id);
    expect(entry).toMatchObject({ state: 'SCHEDULED', reason: 'TECHNICIAN_SUSPENDED' });
    // the brief is the one technician route that proves the assignee is still ACTIVE: it closes at once
    refused(
      await act(
        'the suspended technician reads the diagnostic brief',
        techActor(y.technician_id),
        'getTechnicianDiagnosticBrief',
        'GET',
        `/technician/service-requests/${id}/diagnostic-brief`,
      ),
      403,
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    );
    flagged = { requestId: id, technicianId: y.technician_id, appointmentId: apt };
  });

  // GAP-1 and GAP-2 (founder round 17), built by FIX-FUL-008: the two `test.fails` pins of Part 1 are
  // now ordinary rows. Test 6 leaves the precondition of both: a SCHEDULED request, flagged for a
  // person, whose assigned technician is suspended with a CONFIRMED visit. GAP-1 runs first, on that
  // frozen visit; GAP-2 then takes the request over and gives it to another eligible technician.
  test("6b. GAP-1: the suspended assignee is refused on schedule, reschedule, cancel, en route and arrived with the stranger's bytes, sees no action, and nothing is written", async () => {
    scenario = '6 suspension (GAP-1)';
    expect(await requestState(flagged.requestId)).toBe('SCHEDULED');
    const before = await fingerprint(flagged.requestId);
    const suspendedTech = techActor(flagged.technicianId);
    const visit = `/technician/appointments/${flagged.appointmentId}`;
    const window = {
      starts_at: iso(3 * DAY),
      ends_at: iso(3 * DAY + 2 * HOUR),
    };
    const calls: [string, string, unknown][] = [
      [
        'scheduleAppointment',
        `/technician/service-requests/${flagged.requestId}/appointment`,
        window,
      ],
      ['rescheduleAppointmentAsTechnician', `${visit}/reschedule`, window],
      ['cancelAppointmentAsTechnician', `${visit}/cancel`, { reason_code: 'OTHER' }],
      ['markTechnicianEnRoute', `${visit}/en-route`, {}],
      ['markTechnicianArrived', `${visit}/arrived`, {}],
    ];
    const results: CallResult[] = [];
    for (const [operationId, path, body] of calls) {
      const got = await act(
        `the suspended technician: ${operationId}`,
        suspendedTech,
        operationId,
        'POST',
        path,
        body,
      );
      refused(got, 403, 'FULFILLMENT_ACTOR_NOT_PERMITTED');
      results.push(got);
    }
    // the same bytes a colleague of the same company meets on the same visit
    const colleague = colleagueOf(flagged.technicianId);
    results.push(
      await act(
        "a colleague marks en route on the suspended technician's visit",
        techActor(colleague),
        'markTechnicianEnRoute',
        'POST',
        `${visit}/en-route`,
      ),
    );
    allIdentical(results);
    expect(await fingerprint(flagged.requestId)).toBe(before);
    // the words: the server offers the suspended assignee nothing on the visit and no visit time
    const read = await act(
      'the suspended technician reads the visit',
      suspendedTech,
      'getTechnicianAppointment',
      'GET',
      visit,
    );
    expect([read.status, read.data.allowed_actions]).toEqual([200, []]);
    const jobs = await act(
      'the suspended technician lists their jobs',
      suspendedTech,
      'listMyAssignments',
      'GET',
      '/technician/assignments',
    );
    const job = (
      jobs.data.assignments as { service_request_id: string; can_schedule: boolean }[]
    ).find((item) => item.service_request_id === flagged.requestId);
    expect(job?.can_schedule).toBe(false);
  });

  test('6c. GAP-2: a person takes over the flagged SCHEDULED request (one audited edge) and assigns another eligible technician; the displaced technician can do nothing', async () => {
    scenario = '6 suspension (GAP-2)';
    // the person reads the request's version from the staff list
    const listed = await act(
      'ops lists the open dispatch exceptions',
      ops(),
      'listOpenDispatchExceptions',
      'GET',
      '/manage/dispatch-exceptions',
    );
    const entry = (
      listed.data.exceptions as { service_request_id: string; version: number; state: string }[]
    ).find((e) => e.service_request_id === flagged.requestId);
    expect(entry?.state).toBe('SCHEDULED');
    // the escalation route still has no edge out of SCHEDULED: the takeover is its own operation
    refused(
      await act(
        'ops escalates the scheduled request',
        ops(),
        'escalateManualDispatch',
        'POST',
        `/manage/service-requests/${flagged.requestId}/escalate`,
        { reason_code: 'NO_ELIGIBLE_TECHNICIAN' },
      ),
      409,
      'FULFILLMENT_INVALID_STATE_TRANSITION',
    );
    // review m5b: rule N through the real path. The old assignment already has its work order
    // (Service Execution, the staff create of FIX-SVC-002), before anything is taken over
    const oldAssignment = (
      await sql<{ id: string }>(
        'SELECT id FROM fulfillment.assignments WHERE service_request_id = $1 AND ended_at IS NULL',
        [flagged.requestId],
      )
    )[0]?.id;
    if (oldAssignment === undefined) throw new Error('no live assignment');
    // FIX-SVC-004 D-7: the real worker's TECHNICIAN_ASSIGNED consumer creates the work order of the
    // assignment; the audited staff route then returns that same one work order unchanged
    await until(
      "the worker's TECHNICIAN_ASSIGNED consumer to create the work order",
      async () =>
        (await sql('SELECT id FROM service.work_orders WHERE assignment_id = $1', [oldAssignment]))
          .length === 1,
    );
    const oldWorkOrder = await act(
      'ops creates the work order of the current assignment',
      ops(),
      'createWorkOrder',
      'POST',
      '/manage/work-orders',
      { assignment_id: oldAssignment },
    );
    expect(oldWorkOrder.status).toBe(200);
    const oldWorkOrderId = (oldWorkOrder.data.work_order as { id: string }).id;
    const takenOver = await act(
      'ops takes over the flagged request',
      ops(),
      'takeOverServiceRequest',
      'POST',
      `/manage/service-requests/${flagged.requestId}/take-over`,
      { expected_version: entry?.version, reason_code: 'ASSIGNED_TECHNICIAN_SUSPENDED' },
      (r) => `request ${String((r.data.request as { state?: string } | undefined)?.state)}`,
    );
    expect([takenOver.status, takenOver.code]).toEqual([200, undefined]);
    expect(takenOver.data.request).toMatchObject({ state: 'MANUAL_DISPATCH' });
    expect(takenOver.data.ended_assignment).toMatchObject({ end_reason: 'STAFF_TAKEOVER' });
    expect(takenOver.data.cancelled_appointment_ids).toEqual([flagged.appointmentId]);
    expect(await requestState(flagged.requestId)).toBe('MANUAL_DISPATCH');
    expect(await outboxTypes(flagged.requestId)).toEqual(
      expect.arrayContaining(['manual_dispatch_required', 'appointment_cancelled']),
    );
    // the displaced technician reads and does nothing: the visit, the brief and the job are gone
    for (const [operationId, method, path] of [
      ['getTechnicianAppointment', 'GET', `/technician/appointments/${flagged.appointmentId}`],
      [
        'getTechnicianDiagnosticBrief',
        'GET',
        `/technician/service-requests/${flagged.requestId}/diagnostic-brief`,
      ],
      [
        'cancelAppointmentAsTechnician',
        'POST',
        `/technician/appointments/${flagged.appointmentId}/cancel`,
      ],
    ] as const) {
      refused(
        await act(
          `the displaced technician: ${operationId}`,
          techActor(flagged.technicianId),
          operationId,
          method,
          path,
          method === 'POST' ? { reason_code: 'OTHER' } : undefined,
        ),
        403,
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
    }
    // the proven person-resolves path: another technician who is ACTIVE and covers the area
    const active = (
      await sql<{ id: string }>(
        "SELECT id FROM supply.technicians WHERE status = 'ACTIVE' AND id = ANY($1::uuid[])",
        [`{${eligibleOthers(flagged.technicianId).join(',')}}`],
      )
    ).map((row) => row.id);
    const next = active[0];
    if (next === undefined) throw new Error('no eligible technician is left');
    // staff find that technician on the list for this request, over the real ports of three domains
    const choices = await act(
      'ops lists the technicians for the request',
      ops(),
      'listTechniciansForRequest',
      'GET',
      `/manage/service-requests/${flagged.requestId}/technicians`,
    );
    expect([choices.status, choices.code]).toEqual([200, undefined]);
    const named = choices.data.technicians as {
      technician_id: string;
      company_name: string;
      eligible_now: string;
      reason_codes: string[];
    }[];
    expect(named.find((one) => one.technician_id === next)).toMatchObject({
      eligible_now: 'YES',
      reason_codes: [],
    });
    expect(named.every((one) => one.company_name !== '')).toBe(true);
    // the suspended technician is not a choice
    expect(named.map((one) => one.technician_id)).not.toContain(flagged.technicianId);
    const assigned = await act(
      'ops assigns another eligible technician',
      ops(),
      'assignTechnician',
      'POST',
      `/manage/service-requests/${flagged.requestId}/assign`,
      { assignee_technician_id: next },
    );
    expect([assigned.status, assigned.code]).toEqual([200, undefined]);
    expect(await requestState(flagged.requestId)).toBe('ASSIGNED');
    const ends = await sql<{ technician_id: string; end_reason: string | null }>(
      'SELECT technician_id, end_reason FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY assigned_at',
      [flagged.requestId],
    );
    expect(ends.at(-2)).toEqual({
      technician_id: flagged.technicianId,
      end_reason: 'STAFF_TAKEOVER',
    });
    expect(ends.at(-1)).toEqual({ technician_id: next, end_reason: null });
    // rule N: the work order of the new assignment supersedes the old one, which the takeover ended;
    // no end reason was written by hand anywhere on this path
    const newAssignment = (assigned.data.assignment as { id: string }).id;
    // FIX-SVC-004 D-7: the consumer creates it and supersedes the old one (rule N)
    await until(
      "the worker's TECHNICIAN_ASSIGNED consumer to create the new work order",
      async () =>
        (await sql('SELECT id FROM service.work_orders WHERE assignment_id = $1', [newAssignment]))
          .length === 1,
    );
    const newWorkOrder = await act(
      'ops creates the work order of the new assignment',
      ops(),
      'createWorkOrder',
      'POST',
      '/manage/work-orders',
      { assignment_id: (assigned.data.assignment as { id: string }).id },
    );
    expect(newWorkOrder.status).toBe(200);
    const old = await act(
      'ops reads the superseded work order',
      ops(),
      'getWorkOrderAsStaff',
      'GET',
      `/manage/work-orders/${oldWorkOrderId}`,
    );
    expect(old.data.state).toBe('CANCELLED');
    // the takeover is audited with the actor, the authority and the bounded reason
    const audit = await sql<{ actor_id: string; reason: string; authority: string }>(
      `SELECT actor_id, reason, after_summary->>'authority' AS authority FROM platform.audit_events
        WHERE resource_id = $1 AND action = 'service_request.take_over'`,
      [flagged.requestId],
    );
    expect(audit).toEqual([
      {
        actor_id: staff.userId,
        reason: 'ASSIGNED_TECHNICIAN_SUSPENDED',
        authority: 'dispatch.assign',
      },
    ]);
  });

  // =================================================================================================
  // 7. the evidence of the run and what the run must never have done
  // =================================================================================================
  const EVENTS_OF_STEP: Readonly<Record<string, readonly string[]>> = {
    'homeowner books from the published result': ['service_requested'],
    'ops: start matching': ['matching_started'],
    'ops: generate candidates': ['match_candidates_generated'],
    'ops: offer the next candidate': ['job_offered'],
    'technician accepts': ['job_accepted', 'technician_assigned'],
    'technician schedules the visit': ['appointment_scheduled'],
    'technician marks en route': ['technician_en_route'],
    'technician marks arrived': ['technician_arrived'],
  };

  test('7a. every successful hop of the journey names its actor: its correlation id leads to exactly the events it left, by that actor', async () => {
    const hops = evidence.filter((e) => e.scenario === '2 journey' && e.status < 300);
    expect(hops.length).toBeGreaterThanOrEqual(15);
    // FIX-SVC-004 D-7 (review item 5): the real worker's TECHNICIAN_ASSIGNED consumer created the
    // journey's work order, continuing the accept's correlation with the accepted event as cause:
    // exactly one WORK_ORDER_CREATED by the consumer's registered actor under the accept hop
    const accept = hops.find((hop) => hop.step === 'technician accepts');
    const acceptCorrelation = accept?.correlation_id;
    if (acceptCorrelation === undefined || acceptCorrelation === null)
      throw new Error('no accept hop');
    const consumerEvents = () =>
      sql<{ event_type: string; actor_id: string | null; causation_id: string | null }>(
        "SELECT event_type, actor_id, causation_id FROM platform.outbox_events WHERE correlation_id = $1 AND actor_type = 'system'",
        [acceptCorrelation],
      );
    await until(
      "the TECHNICIAN_ASSIGNED consumer's WORK_ORDER_CREATED under the accept's correlation",
      async () => (await consumerEvents()).length > 0,
    );
    const [assignedEvent] = await sql<{ id: string }>(
      "SELECT id FROM platform.outbox_events WHERE correlation_id = $1 AND event_type = 'fixora.marketplace_fulfillment.technician_assigned'",
      [acceptCorrelation],
    );
    expect(await consumerEvents()).toEqual([
      {
        event_type: 'fixora.service_execution.work_order_created',
        actor_id: systemActorId('service-execution.technician-assigned'),
        causation_id: assignedEvent?.id,
      },
    ]);
    const seen = new Set<string>();
    for (const hop of hops) {
      expect(hop.correlation_id).not.toBeNull();
      let events = await sql<{ event_type: string; actor_type: string; actor_id: string | null }>(
        'SELECT event_type, actor_type, actor_id FROM platform.outbox_events WHERE correlation_id = $1 ORDER BY recorded_at, id',
        [hop.correlation_id],
      );
      const expected = EVENTS_OF_STEP[hop.step] ?? [];
      // FIX-SVC-004 D-7: the consumer's event (asserted above) is the only system event of any hop
      const caused = events.filter((e) => e.actor_type === 'system');
      for (const e of caused) {
        expect([hop.step, e.event_type, e.actor_id]).toEqual([
          'technician accepts',
          'fixora.service_execution.work_order_created',
          systemActorId('service-execution.technician-assigned'),
        ]);
      }
      events = events.filter((e) => e.actor_type !== 'system');
      // one transaction writes its events at one instant, so their order among themselves is not defined
      expect([hop.step, events.map((e) => e.event_type.replace(MARK, '')).sort()]).toEqual([
        hop.step,
        [...expected].sort(),
      ]);
      for (const e of events) {
        expect([e.actor_type, e.actor_id]).toEqual(['user', hop.actor_user_id]);
      }
      if (expected.length > 0) seen.add(hop.step);
    }
    expect([...seen].sort()).toEqual(Object.keys(EVENTS_OF_STEP).sort());
    // the journey request left exactly these events (the two of one transaction in either order)
    const left = await outboxTypes(requestId);
    expect(left.filter((t) => t !== 'job_accepted' && t !== 'technician_assigned')).toEqual([
      'service_requested',
      'matching_started',
      'match_candidates_generated',
      'job_offered',
      'appointment_scheduled',
      'technician_en_route',
      'technician_arrived',
    ]);
    expect(left.filter((t) => t === 'job_accepted' || t === 'technician_assigned').sort()).toEqual([
      'job_accepted',
      'technician_assigned',
    ]);
    expect(left).toHaveLength(9);
  });

  test('7b. a refused call leaves no event: every refusal of the run has a correlation id with no outbox row', async () => {
    const refusals = evidence.filter((e) => e.status >= 400 && e.correlation_id !== null);
    expect(refusals.length).toBeGreaterThanOrEqual(40);
    const ids = refusals.flatMap((e) => (e.correlation_id === null ? [] : [e.correlation_id]));
    const leaked = await sql<{ event_type: string }>(
      'SELECT event_type FROM platform.outbox_events WHERE correlation_id = ANY($1::uuid[])',
      [`{${ids.join(',')}}`],
    );
    expect(leaked).toEqual([]);
  });

  test('7c. the blocked technician was never a candidate, never offered and never assigned; nobody was assigned twice to one request', async () => {
    expect(
      await sql('SELECT 1 FROM fulfillment.match_candidates WHERE technician_id = $1', [
        blockedTech,
      ]),
    ).toHaveLength(0);
    expect(
      await sql('SELECT 1 FROM fulfillment.job_offers WHERE technician_id = $1', [blockedTech]),
    ).toHaveLength(0);
    expect(
      await sql('SELECT 1 FROM fulfillment.assignments WHERE technician_id = $1', [blockedTech]),
    ).toHaveLength(0);
    expect(
      await sql(
        'SELECT service_request_id FROM fulfillment.assignments WHERE ended_at IS NULL GROUP BY service_request_id HAVING count(*) > 1',
      ),
    ).toEqual([]);
    // every request ever offered a job has at most one accepted offer
    expect(
      await sql(
        "SELECT service_request_id FROM fulfillment.job_offers WHERE state = 'ACCEPTED' GROUP BY service_request_id HAVING count(*) > 1",
      ),
    ).toEqual([]);
  });

  test('7d. no real-looking data reaches a log, the worker output or the technician: the street address and every sign-in token are absent', () => {
    const logs = JSON.stringify(a().sink.records) + w().text();
    expect(logs).not.toContain(ADDRESS.line1);
    for (const person of [owner, owner2, stranger, ...[...roster.values()].map((r) => r.person)]) {
      expect(logs).not.toContain(person.principal.token);
    }
  });

  test('7e. the proof is not blind: its own detectors fire on a changed world', async () => {
    // the fingerprint changes with a write, and tells two requests apart
    const probe = await sql<{ id: string }>(
      'SELECT id FROM fulfillment.service_requests WHERE id <> $1 ORDER BY id LIMIT 1',
      [requestId],
    );
    const id = probe[0]?.id ?? '';
    const before = await fingerprint(id);
    expect(await fingerprint(id)).toBe(before);
    expect(before).not.toBe(await fingerprint(requestId));
    await sql('UPDATE fulfillment.service_requests SET version = version + 1 WHERE id = $1', [id]);
    expect(await fingerprint(id)).not.toBe(before);
    // the byte comparison tells two different refusals apart
    const forbidden = await act(
      'control: anonymous reads',
      nobody,
      'getServiceRequest',
      'GET',
      `/service-requests/${requestId}`,
    );
    const missing = await act(
      'control: homeowner reads an unknown request',
      homeowner1(),
      'getServiceRequest',
      'GET',
      `/service-requests/${randomUUID()}`,
    );
    expect(refusalBytes(forbidden)).not.toBe(refusalBytes(missing));
    expect(() => {
      allIdentical([forbidden, missing]);
    }).toThrow();
    // the event reader sees an event that a write leaves (the journey's own)
    expect((await outboxTypes(requestId)).length).toBeGreaterThan(0);
  });

  test('7f. enumeration resistance: for the SAME actor a forbidden request and an unknown request id are refused with identical bytes', async () => {
    const forbidden = await act(
      'other homeowner reads an existing request',
      homeowner2(),
      'getServiceRequest',
      'GET',
      `/service-requests/${requestId}`,
    );
    const unknown = await act(
      'other homeowner reads an unknown request',
      homeowner2(),
      'getServiceRequest',
      'GET',
      `/service-requests/${randomUUID()}`,
    );
    refused(forbidden, 403, 'AUTH_FORBIDDEN');
    refused(unknown, 403, 'AUTH_FORBIDDEN');
    allIdentical([forbidden, unknown]);
  });

  test('8. the evidence table: actor, step and outcome for every hop (printed for the completion record)', () => {
    const lines = evidence.map(
      (e) =>
        `${String(e.n).padStart(3)} | ${e.scenario} | ${e.step} | ${e.actor} | ${e.operation} | ${String(e.status)}${e.code === null ? '' : ` ${e.code}`} | ${e.outcome} | ${e.at}`,
    );
    process.stdout.write(
      `FIX-VS-004 part 1 evidence (${String(evidence.length)} hops)\n${lines.join('\n')}\n`,
    );
    expect(evidence.length).toBeGreaterThan(80);
    expect(new Set(evidence.map((e) => e.n)).size).toBe(evidence.length);
  });
});
