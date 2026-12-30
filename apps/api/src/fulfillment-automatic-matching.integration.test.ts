import { randomUUID } from 'node:crypto';

import { createFulfillmentWorker } from '@fixora/domain-marketplace-fulfillment/application';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { composeFulfillmentPorts } from './composition/fulfillment.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { publishedCase, setUpDiagnosisActors } from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from './test-support/supply-world.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * FIX-FUL-009 (plan `docs/implementation/FIX-FUL-009-plan.md`): the FIX-VS-004 Part 1 journey with
 * matching AUTOMATIC. A homeowner books from a published result through the real route; the REAL
 * `fixora-worker` process (its built entry point, `FULFILLMENT_MATCHING_ENABLED=true`, over the suite's
 * PostgreSQL and Redis) starts matching, admits the candidates, ranks them by the active matching
 * version and offers the first, as the registered matching job; nobody at Fixora calls anything until the
 * technician accepts through their own session. The worker's ports are the composition `fixora-api` uses
 * (the byte-identical module `composition/fulfillment.ts`, Fulfillment's one assembly). Then the hostile
 * paths: no matching or freshness version (no offer; a person is asked), no eligible technician (a
 * person is asked, staff resolve it by hand), a request in manual dispatch left alone by the worker, a
 * staff member offering at the same time as the worker (exactly one offer), and the expiry of every
 * candidate's offer up to the decided number, then a dispatch exception, through the same jobs and
 * ports in-process under the suite's clock (an offer's two hours cannot pass in a worker process, and
 * the offer's times are fixed by the schema).
 *
 * Fixture data only, as in Part 1: policy versions authored through Trust & Risk's own commands, the
 * trade catalogue and the technician skills seeded by SQL (what Part 1 seeds), opaque codes, ZIPs that
 * are not pilot ZIPs. Needs `pnpm build` (the worker runs from `apps/worker/dist/main.js`),
 * `DATABASE_URL` for a dedicated test database and `REDIS_URL`.
 */
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const MARK = 'fixora.marketplace_fulfillment.';
const ZIP_COVERED = ADDRESS.postal_code;
const ZIP_UNCOVERED = '77480';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MATCHING_JOB_ID = systemActorId('fulfillment.matching-job');

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

describe('FIX-FUL-009: automatic matching in the real worker', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let worker: WorkerProcess | undefined;
  const w = (): WorkerProcess => {
    if (worker === undefined) throw new Error('worker not created');
    return worker;
  };
  let world: SupplyWorld;
  let staff: Person;
  let owner: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';
  let property2Id = '';
  let caseId = '';
  let case2Id = '';
  let skillId = '';
  let companyA: Awaited<ReturnType<SupplyWorld['company']>>;
  let companyB: Awaited<ReturnType<SupplyWorld['company']>>;
  const roster = new Map<string, Person>();
  let skewMs = 0;
  /** Every call a staff member made, by request id: the journey asserts none before the acceptance. */
  const staffCalls: { path: string; at: number }[] = [];

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);
  const now = (): Date => new Date(Date.now() + skewMs);
  const iso = (offsetMs: number, base = Date.now()): string =>
    new Date(base + offsetMs).toISOString();
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );

  async function call(
    principal: Principal,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<CallResult> {
    if (principal === staff.principal) staffCalls.push({ path, at: Date.now() });
    return a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      principal,
      ...(method === 'POST' ? { body: body ?? {} } : {}),
    });
  }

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
        reason: 'fixture version for the FIX-FUL-009 proof',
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
        reason: 'fixture version for the FIX-FUL-009 proof',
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

  /** A technician through the real onboarding path to ACTIVE, with the skill and their own availability. */
  async function technician(company: typeof companyA): Promise<string> {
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
    roster.set(ref.id, ref.person);
    return ref.id;
  }

  async function newProperty(postalCode: string): Promise<string> {
    const created = await createPropertyCall(a(), owner.principal, owner.householdId, {
      address: { ...ADDRESS, postal_code: postalCode },
    });
    if (created.status !== 201)
      throw new Error(`createProperty answered ${String(created.status)}`);
    const id = String(created.data.property_id);
    await grantHousehold(a(), id, owner.householdId);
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
   * FIX-FUL-006: a block the server offers, the first starting at least `days - 1` days ahead that no
   * earlier request of this file took. Blocks are Monday to Saturday only (OD-W4-17), so two
   * different `days` can land on the same block across a Sunday; each request gets its own block so
   * the requests stay distinct at every instant the suite runs.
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

  /** Every request booked so far: one case is booked several times, and each booking names the earlier ones. */
  const bookedRequests: string[] = [];

  /** The homeowner books from the published result, through the real route (an offered block). */
  async function book(days: number, forProperty = propertyId, forCase = caseId): Promise<string> {
    const window = await offeredBlock(forProperty, forCase, days);
    const created = await call(
      owner.principal,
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
    );
    expect([created.status, created.code]).toEqual([201, undefined]);
    const { id } = created.data.request as { id: string };
    bookedRequests.push(id);
    return id;
  }

  const requestState = async (id: string) =>
    (
      await sql<{ state: string }>('SELECT state FROM fulfillment.service_requests WHERE id = $1', [
        id,
      ])
    )[0]?.state;
  const offersOf = (id: string) =>
    sql<{ id: string; technician_id: string; state: string }>(
      'SELECT id, technician_id, state FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY offered_at, id',
      [id],
    );
  const events = (id: string) =>
    sql<{ event_type: string; actor_id: string }>(
      `SELECT event_type, actor_id FROM platform.outbox_events
        WHERE aggregate_id = $1
           OR aggregate_id IN (SELECT id FROM fulfillment.job_offers WHERE service_request_id = $1)
           OR aggregate_id IN (SELECT id FROM fulfillment.assignments WHERE service_request_id = $1)
        ORDER BY recorded_at, id`,
      [id],
    );
  const attemptsOf = async (id: string) =>
    (
      await sql<{ outcome_code: string }>(
        'SELECT outcome_code FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 ORDER BY attempt_number',
        [id],
      )
    ).map((r) => r.outcome_code);
  async function fingerprint(id: string): Promise<string> {
    return JSON.stringify({
      request: await sql('SELECT state, version FROM fulfillment.service_requests WHERE id = $1', [
        id,
      ]),
      offers: await offersOf(id),
      attempts: await attemptsOf(id),
      events: (await events(id)).length,
    });
  }
  const until = async (
    description: string,
    check: () => Promise<boolean>,
    ms = 30_000,
  ): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  async function exceptionOf(id: string) {
    const listed = await call(
      staff.principal,
      'listOpenDispatchExceptions',
      'GET',
      '/manage/dispatch-exceptions',
    );
    expect(listed.status).toBe(200);
    return (
      listed.data.exceptions as { service_request_id: string; state: string; reason: string }[]
    ).find((e) => e.service_request_id === id);
  }

  /**
   * The real worker runs every job once at start, then every minute (FIX-FUL-004 H-11): a restart is how
   * the suite asks for a run now instead of waiting out the interval. Resolves once both matching jobs
   * have finished a run that began after this restart.
   */
  async function kick(): Promise<void> {
    if (w().running) await w().stop();
    const before = w().lines.length;
    await w().start();
    for (const job of ['fulfillment-match-service-request', 'fulfillment-dispatch-retry']) {
      await w().waitFor(
        (line) =>
          w().lines.indexOf(line) >= before &&
          line.message === 'scheduled job finished' &&
          line.job === job,
        `a run of ${job}`,
        30_000,
      );
    }
  }

  // ---- the in-process jobs: the same domain jobs over the API's ports (the same composition module) ----
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
  type Jobs = ReturnType<typeof createFulfillmentWorker>;
  let jobsHandle: Jobs | undefined;
  const jobs = (): Jobs => {
    if (jobsHandle === undefined) throw new Error('jobs not composed');
    return jobsHandle;
  };
  const runJob = (job: Jobs['expireJobOffers']) => {
    const context: Parameters<Jobs['expireJobOffers']['run']>[0] = {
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
    const diagnosis = await setUpDiagnosisActors(a());
    const actor = diagnosis.actors.owner;
    if (actor.principal === undefined || actor.userId === undefined) throw new Error('no owner');
    owner = {
      principal: actor.principal,
      userId: actor.userId,
      householdId: diagnosis.householdId,
    };
    propertyId = diagnosis.propertyId;
    property2Id = await newProperty(ZIP_UNCOVERED);
    // the trade exists before the reviewer names it on the result (FIX-DIAG-010: checked against Supply)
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
    // review M5: exactly as the worker composes them: the jobs on the MAIN pool, every port over the
    // DECISION pool through the shared composition module (the worker's own copy is byte-identical)
    const jobLogger = createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: createMemorySink(),
    });
    jobsHandle = createFulfillmentWorker({
      database: a().database,
      logger: jobLogger,
      outbox,
      ...composeFulfillmentPorts({
        decisionDatabase: a().decision,
        declared: a().declared,
        logger: jobLogger,
        telemetry: NOOP_TELEMETRY,
        serviceVersion: 'test',
        clock: now,
      }),
      matching: { wired: true },
      jobs: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 50 },
      retry: { maxConsecutiveFailures: 3, backoffBaseMs: 60_000, backoffMaxMs: 600_000 },
      clock: now,
    });
    worker = createWorkerProcess({
      databaseUrl: testDatabaseUrl(),
      redisUrl: redisUrl(),
      env: { FULFILLMENT_MATCHING_ENABLED: 'true' },
    });
  }, 180_000);

  afterAll(async () => {
    try {
      await worker?.stop();
    } finally {
      await api?.close();
      await queueKeys();
    }
  });

  let techA = '';
  let techB = '';
  let techC = '';

  test('0. switched on but no matching or freshness version: the worker makes no offer and a person is asked', async () => {
    await activatePolicy(technicianCompliancePolicy.name, {
      requiredCredentialCodes: [FIXTURE_CODE],
      requiredSkillIds: [],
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
    techA = await technician(companyA);
    techB = await technician(companyA);
    techC = await technician(companyB);
    await setCoverage([ZIP_COVERED]);
    const id = await book(2);
    await kick();
    await until(
      'the worker to route the request',
      async () => (await requestState(id)) !== 'CREATED',
    );
    expect(await requestState(id)).toBe('MANUAL_DISPATCH');
    expect(await offersOf(id)).toEqual([]);
    expect(await exceptionOf(id)).toMatchObject({
      state: 'MANUAL_DISPATCH',
      reason: 'NO_ACTIVE_POLICY',
    });
    const routed = (await events(id)).filter((e) => !e.event_type.endsWith('service_requested'));
    expect(routed.map((e) => e.event_type.replace(MARK, ''))).toEqual([
      'matching_started',
      'manual_dispatch_required',
    ]);
    expect(new Set(routed.map((e) => e.actor_id))).toEqual(new Set([MATCHING_JOB_ID]));
    expect(
      w().lines.some(
        (l) =>
          l.message === 'fixora-worker started: outbox dispatcher running' &&
          l.fulfillment_matching === true,
      ),
    ).toBe(true);
  });

  let journey = '';
  test('1. the journey: booked, matched, ranked and offered by the worker with no staff call; the technician accepts', async () => {
    await activatePolicy('fulfillment.matching', {
      offerExpiryMinutes: 120,
      maxSimultaneousOffers: 1,
      maxCandidatesTried: 3,
      orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
    });
    await activatePolicy('fulfillment.eligibility-freshness', {
      eligibilityFindingMaxAgeSeconds: 300,
    });
    const staffBefore = staffCalls.length;
    journey = await book(3);
    await kick();
    await until('the first offer', async () => (await offersOf(journey)).length > 0);
    const [offer, ...more] = await offersOf(journey);
    expect(more).toEqual([]);
    expect(offer?.state).toBe('OFFERED');
    expect([techA, techB, techC]).toContain(offer?.technician_id);
    expect(await requestState(journey)).toBe('OFFERING');
    const candidates = await sql<{ technician_id: string; rank: number }>(
      'SELECT technician_id, rank FROM fulfillment.match_candidates WHERE service_request_id = $1 ORDER BY rank',
      [journey],
    );
    expect(candidates.map((c) => c.technician_id).sort()).toEqual([techA, techB, techC].sort());
    // the first offer goes to rank 1 of the decided ordering rule
    expect(candidates[0]?.technician_id).toBe(offer?.technician_id);
    const byWorker = (await events(journey)).filter(
      (e) => !e.event_type.endsWith('service_requested'),
    );
    expect(byWorker.map((e) => e.event_type.replace(MARK, ''))).toEqual([
      'matching_started',
      'match_candidates_generated',
      'job_offered',
    ]);
    expect(new Set(byWorker.map((e) => e.actor_id))).toEqual(new Set([MATCHING_JOB_ID]));
    // nobody at Fixora acted: no staff call since the booking
    expect(staffCalls.slice(staffBefore)).toEqual([]);
    // the offered technician finds it on their offer list and accepts through their own session
    const technician = roster.get(offer?.technician_id ?? '');
    if (technician === undefined || offer === undefined) throw new Error('no offered technician');
    const listed = await call(
      technician.principal,
      'listMyJobOffers',
      'GET',
      '/technician/job-offers',
    );
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.data)).toContain(offer.id);
    const accepted = await call(
      technician.principal,
      'acceptJobOffer',
      'POST',
      `/technician/job-offers/${offer.id}/accept`,
    );
    expect([accepted.status, accepted.code]).toEqual([200, undefined]);
    expect(await requestState(journey)).toBe('ASSIGNED');
    expect(staffCalls.slice(staffBefore)).toEqual([]);
    // a further run of the worker changes nothing on an assigned request
    const before = await fingerprint(journey);
    await kick();
    expect(await fingerprint(journey)).toBe(before);
  });

  test('1b. DispatchRetry in the real worker: the first technician DECLINES on the real route, the worker offers the next, audited as the matching job', async () => {
    const staffBefore = staffCalls.length;
    const id = await book(8);
    await kick();
    await until('the first offer', async () => (await offersOf(id)).length > 0);
    const [first] = await offersOf(id);
    const declining = roster.get(first?.technician_id ?? '');
    if (first === undefined || declining === undefined) throw new Error('no first offer');
    const declined = await call(
      declining.principal,
      'declineJobOffer',
      'POST',
      `/technician/job-offers/${first.id}/decline`,
    );
    expect([declined.status, declined.code]).toEqual([200, undefined]);
    // the request is OFFERING with no live offer: only DispatchRetry selects it now, and it is the only
    // such request (second review item 8), so the run line below is this request's offer
    const waiting = await sql<{ id: string }>(
      `SELECT r.id FROM fulfillment.service_requests r
        WHERE r.state = 'OFFERING' AND NOT EXISTS (
          SELECT 1 FROM fulfillment.job_offers o
           WHERE o.service_request_id = r.id AND o.state IN ('CREATED', 'OFFERED'))`,
    );
    expect(waiting.map((r) => r.id)).toEqual([id]);
    const before = w().lines.length;
    await kick();
    await until('the second offer', async () => (await offersOf(id)).length > 1);
    const offers = await offersOf(id);
    expect(offers.map((o) => o.state)).toEqual(['DECLINED', 'OFFERED']);
    expect(offers[1]?.technician_id).not.toBe(first.technician_id);
    const retried = w().lines.find(
      (l) =>
        w().lines.indexOf(l) >= before &&
        l.message === 'fulfillment job run' &&
        l.job === 'fulfillment-dispatch-retry' &&
        l.done === 1,
    );
    expect(retried).toBeDefined();
    // the event and the audit row of the second offer name the matching job, never a person
    const offered = (await events(id)).filter((e) => e.event_type.endsWith('job_offered'));
    expect(offered).toHaveLength(2);
    expect(offered[1]?.actor_id).toBe(MATCHING_JOB_ID);
    const audit = await sql<{
      actor_type: string;
      actor_id: string;
      action: string;
      reason: string;
    }>(
      `SELECT actor_type, actor_id, action, reason FROM platform.audit_events
        WHERE resource_id = $1 AND action = 'service_request.offer' ORDER BY occurred_at, audit_id`,
      [id],
    );
    expect(audit.map((r) => [r.actor_type, r.actor_id, r.reason])).toEqual([
      ['system', MATCHING_JOB_ID, 'AUTOMATIC_DISPATCH_STEP'],
      ['system', MATCHING_JOB_ID, 'AUTOMATIC_DISPATCH_STEP'],
    ]);
    expect(staffCalls.slice(staffBefore)).toEqual([]);
  });

  test('2. no eligible technician: the worker routes the request to a person, then leaves it alone; staff resolve it by hand', async () => {
    const id = await book(4, property2Id, case2Id);
    await kick();
    await until(
      'the worker to route the request',
      async () => (await requestState(id)) !== 'CREATED',
    );
    expect(await requestState(id)).toBe('MANUAL_DISPATCH');
    expect(await offersOf(id)).toEqual([]);
    expect(await exceptionOf(id)).toMatchObject({ reason: 'NO_ELIGIBLE_CANDIDATE' });
    // MANUAL_DISPATCH is a person's: another run of the worker touches nothing
    const before = await fingerprint(id);
    await kick();
    expect(await fingerprint(id)).toBe(before);
    // the staff fallback: the area is covered now, a person assigns, eligibility re-checked
    await setCoverage([ZIP_COVERED, ZIP_UNCOVERED]);
    const assigned = await call(
      staff.principal,
      'assignTechnician',
      'POST',
      `/manage/service-requests/${id}/assign`,
      { assignee_technician_id: techC },
    );
    expect([assigned.status, assigned.code]).toEqual([200, undefined]);
    expect(await requestState(id)).toBe('ASSIGNED');
  });

  test('3. a staff member matching by hand while the worker runs: exactly one offer, the worker records no failure', async () => {
    await w().stop();
    const id = await book(5);
    // the staff-driven path (the fallback) moves the request to OFFERING
    expect(
      (
        await call(
          staff.principal,
          'startMatching',
          'POST',
          `/manage/service-requests/${id}/start-matching`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          staff.principal,
          'generateMatchCandidates',
          'POST',
          `/manage/service-requests/${id}/generate-candidates`,
        )
      ).data,
    ).toMatchObject({ routed_to: 'OFFERING' });
    // the worker starts (DispatchRetry runs at once) while staff offer the same request
    const [staffOffer] = await Promise.all([
      call(staff.principal, 'offerJob', 'POST', `/manage/service-requests/${id}/offer`),
      kick(),
    ]);
    const live = (await offersOf(id)).filter((o) => o.state === 'OFFERED' || o.state === 'CREATED');
    expect(live).toHaveLength(1);
    expect((await events(id)).filter((e) => e.event_type.endsWith('job_offered'))).toHaveLength(1);
    // whoever won, nothing was recorded as a failure of the job
    expect((await attemptsOf(id)).filter((c) => c.startsWith('JOB_ERROR'))).toEqual([]);
    expect([200, 409]).toContain(staffOffer.status);
    await w().stop();
    // across every run of this suite the worker never logged a failed step
    expect(w().lines.filter((l) => l.message === 'fulfillment job step failed')).toEqual([]);
  });

  test('4. expiry to exhaustion: each unanswered offer expires, the next candidate is tried up to the decided three, then a person is asked', async () => {
    // What this proves (review M5): the SAME domain jobs over the SAME composition as the worker (the
    // shared module, the jobs on the main pool, the ports on the decision pool), under the suite's clock:
    // an offer's two hours cannot pass in a worker process, and the schema fixes an offer's times. The
    // worker process itself is proven by tests 0 to 3 (matching, DispatchRetry after a decline).
    // The worker process is stopped meanwhile.
    expect(w().running).toBe(false);
    const id = await book(6);
    expect((await runJob(jobs().matchServiceRequest)).summary).toMatchObject({ failed: 0 });
    expect((await offersOf(id)).map((o) => o.state)).toEqual(['OFFERED']);
    try {
      for (const [n, hours] of [
        [1, 3],
        [2, 6],
      ] as const) {
        skewMs = hours * HOUR;
        // (the other requests' offers of this suite lapse too; only this one's are asserted)
        expect((await runJob(jobs().expireJobOffers)).summary).toMatchObject({ failed: 0 });
        expect((await offersOf(id)).at(-1)?.state).toBe('EXPIRED');
        // a redelivered run changes nothing
        const between = await fingerprint(id);
        expect((await runJob(jobs().expireJobOffers)).summary).toMatchObject({ scanned: 0 });
        expect(await fingerprint(id)).toBe(between);
        expect((await runJob(jobs().dispatchRetry)).summary).toMatchObject({ failed: 0 });
        const offers = await offersOf(id);
        expect(offers).toHaveLength(n + 1);
        expect(new Set(offers.map((o) => o.technician_id)).size).toBe(n + 1);
      }
      skewMs = 9 * HOUR;
      expect((await runJob(jobs().expireJobOffers)).summary).toMatchObject({ failed: 0 });
      expect((await runJob(jobs().dispatchRetry)).summary).toMatchObject({ failed: 0 });
    } finally {
      skewMs = 0;
    }
    expect((await offersOf(id)).map((o) => o.state)).toEqual(['EXPIRED', 'EXPIRED', 'EXPIRED']);
    expect(await requestState(id)).toBe('MANUAL_DISPATCH');
    expect(await exceptionOf(id)).toMatchObject({
      state: 'MANUAL_DISPATCH',
      reason: 'MAX_CANDIDATES_REACHED',
    });
    // and nothing moves it again
    const before = await fingerprint(id);
    await runJob(jobs().matchServiceRequest);
    await runJob(jobs().dispatchRetry);
    await runJob(jobs().expireJobOffers);
    expect(await fingerprint(id)).toBe(before);
  });

  test('5. switched off: the same worker defers both matching jobs and a booking waits for staff', async () => {
    const off = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    const id = await book(7);
    await off.start();
    try {
      for (const job of ['fulfillment-match-service-request', 'fulfillment-dispatch-retry']) {
        const line = await off.waitFor(
          (l) => l.message === 'fulfillment job deferred' && l.job === job,
          `${job} deferred`,
        );
        expect(line.reason).toBe('MATCHING_SWITCHED_OFF');
      }
      expect(await requestState(id)).toBe('CREATED');
      expect(await offersOf(id)).toEqual([]);
    } finally {
      await off.stop();
    }
  });
});
