import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { readOutboxBacklog } from '@fixora/platform-outbox';
import {
  type QueueName,
  createQueueConnection,
  createQueueDepthReader,
} from '@fixora/platform-queues';
import { type MemoryObjectStore, createMemoryObjectStore } from '@fixora/platform-storage/testing';

import { COMMERCE_POLICY_DEFINITIONS } from '../../composition/commerce.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from '../../fulfillment-policy-definitions.js';
import { SERVICE_POLICY_DEFINITIONS } from '../../service-policy-definitions.js';
import {
  type DiagnosisActors,
  registerVersions,
  setUpDiagnosisActors,
} from '../diagnosis-actors.js';
import { ADDRESS } from '../home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from '../identity-api.js';
import { SAMPLE_MINIMUM_PRICE } from '../minimum-price.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from '../supply-world.js';
import { type WorkerProcess, createWorkerProcess } from '../worker-process.js';
import { type LoadAddresses, assertLocalLoadRun } from './local-only.js';
import type { LoadRecorder } from './measure.js';
import { type LoadPayments, createLoadPayments } from './payments.js';
import { PAYEE_ACCOUNT } from './provider-book.js';

/**
 * The world a load run acts in (FIX-PROD-003 Part 1, plan D-1): the real API pipeline and
 * authoriser, a real PostgreSQL, the real `fixora-worker` over a real Redis, and a deterministic
 * double for each outside provider (sign-in, file storage, AI, payment). The people, the companies
 * and the policy versions are fixtures (as FIX-VS-004 to 008); no name, address or ZIP is real.
 */
const DAY = 86_400_000;
const AUTHOR = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const APPROVER = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const TECHNICIANS = 4;
/** The journey name of the provider's reports, which arrive by themselves. */
export const REPORTS_JOURNEY = 'provider reports';
/** Read by the AI worker alone, which this world replaces with a double: its jobs wait for good. */
const AI_WORKER_QUEUE: QueueName = 'ai-media';

/** Fixture policy versions, not business values (the FIX-VS-005 ones; the evidence list is FIX-SVC-002's). */
const POLICIES: readonly (readonly [string, Record<string, unknown>])[] = [
  [
    technicianCompliancePolicy.name,
    { requiredCredentialCodes: [FIXTURE_CODE], requiredSkillIds: [] },
  ],
  [
    'fulfillment.matching',
    {
      offerExpiryMinutes: 120,
      maxSimultaneousOffers: 2,
      maxCandidatesTried: 3,
      orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
    },
  ],
  [
    'fulfillment.scheduling',
    {
      bookableTradeCodes: ['PLUMBING'],
      arrivalWindowMinutes: 120,
      leadDays: 1,
      horizonDays: 14,
      maxReschedulesPerSide: 2,
    },
  ],
  [
    'fulfillment.booking-blocks',
    {
      morningStartMinute: 480,
      morningEndMinute: 720,
      afternoonStartMinute: 720,
      afternoonEndMinute: 1020,
      offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    },
  ],
  ['fulfillment.eligibility-freshness', { eligibilityFindingMaxAgeSeconds: 300 }],
  [
    'service.completion-evidence',
    {
      minimumBeforeCount: 0,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    },
  ],
  // G-SVC-006-1: a sample minimum, marked as a placeholder (OD-W6-05)
  ['service.minimum-job-price', { ...SAMPLE_MINIMUM_PRICE }],
  // test money rules: none of these is a decided value (OD-W6-05, OD-W6-06, OD-W6-07)
  ['commerce.platform-fee', { feeRateBps: 1_000 }],
  ['commerce.refund', { staffRefundsAllowed: true }],
  ['commerce.payout-release', { requireCustomerSignoff: false, reviewPeriodSeconds: 0 }],
];

export interface OutboxSamples {
  readonly samples: number;
  readonly max_unpublished: number;
  readonly max_oldest_age_ms: number;
  readonly max_database_connections: number;
}

export interface LoadWorld {
  readonly api: IdentityApi;
  readonly store: MemoryObjectStore;
  readonly diagnosis: DiagnosisActors;
  readonly owner: Principal;
  readonly reviewer: Principal;
  /** An `ops_agent`: it matches and offers, opens and notes cases, and holds no power action. */
  readonly agent: Principal;
  /** Staff who may charge, refund and pay out: power actions, on this machine only (plan D-5). */
  readonly cashier: Principal;
  readonly payments: LoadPayments;
  readonly versions: Awaited<ReturnType<typeof registerVersions>>;
  technician(id: string): Principal;
  sql: SupplyWorld['sql'];
  inTx<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
  /** One timed call through the HTTP pipeline; any answer but success throws its step and code. */
  step(
    journey: string,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal,
    body?: unknown,
    /** Asked again, for at most 10 seconds, on exactly this refusal: one the API means as "try again". */
    tryAgainOn?: string,
  ): Promise<CallResult>;
  /** Waits for the worker, timed as a step of its own: how long the event path took. */
  until<T>(journey: string, what: string, read: () => Promise<T | undefined>): Promise<T>;
  /**
   * Whether the worker has nothing left to do: every event is published, no queue of `fixora-worker`
   * holds a waiting, active or delayed job, and no event was recorded while that was read. An empty outbox alone only
   * means that the events were handed to the queue.
   */
  workerIsIdle(): Promise<boolean>;
  /** Samples the outbox and the connections until `stop` is called. */
  watchOutbox(): { stop(): Promise<OutboxSamples> };
  close(): Promise<void>;
}

export async function startLoadWorld(
  addresses: LoadAddresses,
  recorder: LoadRecorder,
): Promise<LoadWorld> {
  assertLocalLoadRun(addresses);
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'load', environment: 'development' },
    sink: createMemorySink(),
  });
  const openQueues = (): ReturnType<typeof createQueueConnection> =>
    createQueueConnection({
      config: { REDIS_URL: new SecretValue(addresses.redisUrl) },
      logger,
    });
  const clearQueues = async (): Promise<void> => {
    const connection = openQueues();
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  };
  await clearQueues();
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const payments = createLoadPayments(recorder, REPORTS_JOURNEY);
  const api = await startIdentityApi({
    commerce: { providers: payments.book.providers },
    organizationInvitationLifetimeMs: 3_600_000,
    fulfillmentReal: {},
    operationsStream: { heartbeatMs: 60_000, maxLifetimeMs: 120_000, maxStreams: 64 },
    declared: createDeclaredPolicies([
      { definition: technicianCompliancePolicy, contextSchema: technicianComplianceContextSchema },
      ...FULFILLMENT_POLICY_DEFINITIONS,
      ...SERVICE_POLICY_DEFINITIONS,
      ...COMMERCE_POLICY_DEFINITIONS,
    ]),
    serviceExecution: {
      policy: 'real',
      objectStore: store,
      evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
    },
  });
  let worker: WorkerProcess | undefined;
  const queues = openQueues();
  const depth = createQueueDepthReader({
    connection: queues,
    environment: 'development',
    logger,
  });
  const close = async (): Promise<void> => {
    try {
      await payments.close();
    } finally {
      await worker?.stop().catch(() => null);
      await depth.close();
      await queues.close();
      await api.close();
      await clearQueues();
    }
  };
  try {
    assertLocalLoadRun({ ...addresses, apiBase: api.base });
    const world = new SupplyWorld(api);
    await world.start();
    const control = api.supply.control;
    control.block = 'real';
    control.gate = 'allow';
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        api.database.transaction(work),
      );
    const expectOk = (result: CallResult, what: string): CallResult => {
      if (result.status >= 300)
        throw new Error(`${what} answered ${String(result.status)} ${String(result.code)}`);
      return result;
    };

    // the fixture ZIP in the seeded home region
    const listed = await world.get(world.reviewer, 'listMarkets', '/manage/markets');
    const region = (
      listed.data.markets as {
        service_regions: { service_region_id: string; version: number; postal_codes: string[] }[];
      }[]
    )[0]?.service_regions[0];
    if (region === undefined) throw new Error('no seeded home region');
    expectOk(
      await world.post(
        world.reviewer,
        'updateServiceRegionCoverage',
        `/manage/service-regions/${region.service_region_id}/coverage`,
        {
          expected_version: region.version,
          postal_codes: [...new Set([...region.postal_codes, ADDRESS.postal_code])],
        },
      ),
      'updateServiceRegionCoverage',
    );

    const diagnosis = await setUpDiagnosisActors(api);
    const { owner, reviewer } = diagnosis.actors;
    if (
      owner.principal === undefined ||
      reviewer.principal === undefined ||
      owner.userId === undefined
    )
      throw new Error('no actors');
    api.diagnosis.consent.grant(owner.userId);
    const agent = await activeUser(api);
    await world.sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent'",
      [agent.userId],
    );

    const risk = api.risk.commands;
    for (const [policyName, values] of POLICIES) {
      const made = await inTx((tx) =>
        risk.createPolicyVersion(tx, {
          policyName,
          scope: {},
          values,
          effectiveFrom: null,
          effectiveTo: null,
          actor: AUTHOR,
        }),
      );
      const checked = await inTx((tx) =>
        risk.validatePolicyVersion(tx, {
          versionId: made.policy_version_id,
          expectedVersion: made.version,
          actor: AUTHOR,
        }),
      );
      const reason = 'fixture version of a local load run';
      const approved = await inTx((tx) =>
        risk.approvePolicyVersion(tx, {
          versionId: made.policy_version_id,
          expectedVersion: checked.version,
          reason,
          environment: 'staging',
          approverIsSoleHolder: false,
          actor: APPROVER,
        }),
      );
      await inTx((tx) =>
        risk.activatePolicyVersion(tx, {
          environment: 'development' as const,
          versionId: approved.policy_version_id,
          expectedVersion: approved.version,
          reason,
          actor: APPROVER,
        }),
      );
    }

    const [trade] = await world.sql<{ id: string }>(
      `INSERT INTO supply.trades (trade_code) VALUES ('PLUMBING')
         ON CONFLICT (trade_code) DO UPDATE SET trade_code = EXCLUDED.trade_code RETURNING id`,
    );
    const [skill] = await world.sql<{ id: string }>(
      "INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_GENERAL') RETURNING id",
      [trade?.id ?? ''],
    );
    const company = await world.company();
    const technicians = new Map<string, Person>();
    for (let n = 0; n < TECHNICIANS; n += 1) {
      control.requirements = { codes: [FIXTURE_CODE] };
      const made = await world.technicianAt(company, 'ACTIVE');
      control.requirements = 'real';
      if (made.person === undefined) throw new Error('no technician person');
      await world.sql(
        'INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)',
        [made.id, skill?.id ?? ''],
      );
      const slot = await world.get(company.admin, 'getTechnician', `/technicians/${made.id}`);
      expectOk(
        await world.post(
          made.person,
          'setMyAvailability',
          `/technicians/${made.id}/my-availability`,
          {
            expected_version: slot.data.version,
            windows: [
              {
                starts_at: new Date(Date.now() - DAY).toISOString(),
                ends_at: new Date(Date.now() + 30 * DAY).toISOString(),
              },
            ],
          },
        ),
        'setMyAvailability',
      );
      technicians.set(made.id, made.person);
    }
    const zones = `/contractors/${company.id}/service-zones`;
    const before = await world.get(company.admin, 'getContractorServiceZones', zones);
    const zone = randomUUID();
    control.regions.add(zone);
    expectOk(
      await world.post(company.admin, 'setContractorServiceZones', zones, {
        expected_version: before.data.version,
        zones: [{ service_region_id: zone, postal_code: ADDRESS.postal_code }],
      }),
      'setContractorServiceZones',
    );
    // the company's account at the provider, as its onboarding would have recorded it
    await world.sql(
      `INSERT INTO commerce.payee_provider_references (payee_organization_id, provider, provider_payee_reference, recorded_at)
       VALUES ($1, $2, $3, now())`,
      [company.id, payments.book.providers.provider, PAYEE_ACCOUNT],
    );
    await payments.start(api, logger);
    const versions = await registerVersions(api);

    worker = createWorkerProcess({
      databaseUrl: addresses.databaseUrl,
      redisUrl: addresses.redisUrl,
    });
    await worker.start();
    // the fixtures' own events are delivered before anything is measured
    const deadline = Date.now() + 60_000;
    while ((await api.decision.transaction((tx) => readOutboxBacklog(tx))).unpublished > 0) {
      if (Date.now() > deadline) throw new Error('the fixture events were not delivered in 60 s');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    return {
      api,
      store,
      diagnosis,
      owner: owner.principal,
      reviewer: reviewer.principal,
      agent: agent.principal,
      cashier: world.reviewer.principal,
      payments,
      versions,
      technician(id) {
        const found = technicians.get(id);
        if (found === undefined) throw new Error('an offer went to an unknown technician');
        return found.principal;
      },
      sql: world.sql,
      inTx,
      step: (journey, operationId, method, path, principal, body, tryAgainOn) =>
        recorder.time(journey, operationId, async () => {
          const until = Date.now() + 10_000;
          for (;;) {
            const answer = await api.call({
              operationId,
              method,
              path: `/api/v1${path}`,
              principal,
              ...(method === 'POST' ? { body: body ?? {} } : {}),
            });
            const again = tryAgainOn !== undefined && answer.code === tryAgainOn;
            if (!again || Date.now() > until) return expectOk(answer, `${journey}: ${operationId}`);
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        }),
      until: (journey, what, read) =>
        recorder.time(journey, `worker: ${what}`, async () => {
          const deadline = Date.now() + 60_000;
          for (;;) {
            const found = await read();
            if (found !== undefined) return found;
            if (Date.now() > deadline) throw new Error(`${journey}: no answer for ${what} in 60 s`);
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }),
      async workerIsIdle() {
        const events = async (): Promise<string | undefined> => {
          const [row] = await world.sql<{ recorded: string; unpublished: number }>(
            `SELECT count(*)::text AS recorded, (count(*) FILTER (WHERE published_at IS NULL))::int AS unpublished
               FROM platform.outbox_events`,
          );
          return row?.unpublished === 0 ? row.recorded : undefined;
        };
        const before = await events();
        if (before === undefined) return false;
        const unfinished = (await depth.read()).some(
          ({ queue, counts }) =>
            queue !== AI_WORKER_QUEUE &&
            Object.entries(counts).some(([state, jobs]) => state !== 'failed' && jobs > 0),
        );
        // a job that ended in between may have recorded an event after the first count
        return !unfinished && (await events()) === before;
      },
      watchOutbox() {
        let [samples, unpublished, age, connections, on] = [0, 0, 0, 0, true];
        const loop = (async () => {
          while (on) {
            const backlog = await api.decision.transaction((tx) => readOutboxBacklog(tx));
            const [row] = await world.sql<{ n: number }>(
              'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()',
            );
            samples += 1;
            unpublished = Math.max(unpublished, backlog.unpublished);
            const oldest = backlog.oldestUnpublishedRecordedAt;
            if (oldest !== null) age = Math.max(age, Date.now() - oldest.getTime());
            connections = Math.max(connections, row?.n ?? 0);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        })();
        loop.catch(() => undefined);
        return {
          async stop() {
            on = false;
            await loop;
            return {
              samples,
              max_unpublished: unpublished,
              max_oldest_age_ms: age,
              max_database_connections: connections,
            };
          },
        };
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
