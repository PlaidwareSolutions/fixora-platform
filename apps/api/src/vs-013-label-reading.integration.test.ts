import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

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
import { LABEL_READ_BUCKET } from './routes/diagnosis.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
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
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { ROOM_FOR_THE_DAY, createScriptedLabelReader } from './test-support/label-reader.js';
import { LABEL_RUNS_AS, activateLabelRollout } from './test-support/label-rollout.js';
import { SAMPLE_MINIMUM_PRICE } from './test-support/minimum-price.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from './test-support/supply-world.js';
import { visitDayHasCome } from './test-support/visit-day.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * FIX-VS-013, the label half of Part 1 (plan `docs/implementation/FIX-VS-013-plan.md`): one joined
 * journey in CI. A homeowner adds an equipment item from a label photo; a technician records a part
 * from a label photo on a job at that home; the home shows both as the people saved them.
 *
 * Everything is the real API over PostgreSQL and Redis, the real consent ledger and `Authorizer`, and a
 * REAL `fixora-worker` process that carries the technician's record to the home, as in
 * `vs-008-twin-learning.integration.test.ts`. Only the label reader is scripted: it answers by what it
 * finds in the picture it was sent, so an answer also shows which photo arrived. Synthetic pictures and
 * numbers only. Tests 2 to 7 build on each other: when several fail, look at the first failure.
 * The worker runs only while a test needs it (started in tests 2 and 5, stopped before any count of
 * rows and before the last search), so a late event never looks like a row a read left behind.
 * Needs `pnpm build`, `DATABASE_URL` and `REDIS_URL`; fails closed without them.
 */
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MATCH_JOB = 'fulfillment-match-service-request';
const AMOUNT = { amount_minor: 9900, currency: 'USD' }; // TEST DATA

/** Two synthetic labels: what stands in the picture, what the reader says, what the person saves. */
const FURNACE = {
  picture: 'VS013-PIXELS-OF-THE-FURNACE-LABEL',
  read: { make: 'VS013-MAKE-F', model: 'VS013-MDL-F-READ', serial: 'VS013-SER-F' },
  /** The homeowner corrects the model and keeps the serial number; the page has no field for a maker. */
  saved: { model: 'VS013-MDL-F-SAVED', serial: 'VS013-SER-F' },
} as const;
const BLOWER = {
  picture: 'VS013-PIXELS-OF-THE-BLOWER-LABEL',
  read: { make: 'VS013-MAKE-B', model: 'VS013-MDL-B', serial: 'VS013-SER-B-READ' },
  /** The technician corrects the serial number and keeps the rest. */
  saved: { make: 'VS013-MAKE-B', model: 'VS013-MDL-B', serial: 'VS013-SER-B-SAVED' },
} as const;
/** Read, and never saved by anybody: no record may hold them. */
const ONLY_READ = [FURNACE.read.make, FURNACE.read.model, BLOWER.read.serial];
const TYPED = { model: 'VS013-MDL-TYPED', part: 'VS013-PART-TYPED' } as const;
/** What a phone writes beside the picture. */
const PLACE = 'VS013-GPS=51.5,-0';

const photoOf = (picture: string): string =>
  Buffer.from([
    ...[0xff, 0xd8, 0xff, 0xe1, 0, PLACE.length + 2],
    ...Buffer.from(PLACE),
    ...[0xff, 0xc0, 0, 8, 8, 0, 20, 0, 50, 1],
    ...[0xff, 0xda, 0, 3, 1],
    ...Buffer.from(picture),
    ...[0xff, 0xd9],
  ]).toString('base64');
/**
 * Each form a store could hold some bytes in: as they are, as hex, as a list of numbers (a `Buffer`
 * written as JSON, which `jsonb` spaces out), and as base64 at any offset.
 */
const formsOf = (text: string): string[] => [
  text,
  Buffer.from(text).toString('hex'),
  ...[',', ', '].map((between) => [...Buffer.from(text)].join(between)),
  ...[0, 1, 2].map((offset) =>
    Buffer.from('~'.repeat(offset) + text)
      .toString('base64')
      .replace(/=+$/, '')
      .slice(offset === 0 ? 0 : 4, -2),
  ),
];
const PHOTO_TRACES = [FURNACE.picture, BLOWER.picture, PLACE].flatMap(formsOf);

const T = {
  requested: 'fixora.marketplace_fulfillment.service_requested',
  part: 'fixora.service_execution.part_installed',
  completed: 'fixora.service_execution.work_completed',
} as const;
const C = {
  link: 'home-intelligence.service-requested',
  completed: 'home-intelligence.work-completed',
  part: 'home-intelligence.part-installed',
  facts: 'home-intelligence.part-installed-equipment-facts',
} as const;

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

interface Actor {
  readonly name: string;
  readonly principal: Principal | undefined;
  readonly userId: string;
}
/** One recorded step of the proof: who did what, what came back, and the id that leads to its records. */
interface Hop {
  readonly step: string;
  readonly actor: string;
  readonly userId: string;
  readonly operation: string;
  readonly outcome: string;
  readonly status: number;
  readonly correlationId: string;
}
type Row = Record<string, unknown>;

describe('FIX-VS-013 part 1, the label half: from two label photos to one home record', () => {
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
  let diagnosis: DiagnosisActors;
  let owner: Actor;
  let stranger: Actor;
  let technician: Actor;
  let colleague: Actor;
  const nobody: Actor = { name: 'nobody signed in', principal: undefined, userId: '' };
  const workPhotos = createMemoryObjectStore({ ttlSeconds: 900 });
  const hops: Hop[] = [];

  /** What the reader was sent, as text: the picture is ASCII, so a test can look into it. */
  const sent: string[] = [];
  /** What stood on the queue while the worker carried the job's events; a finished job leaves it. */
  const queuedOnTheWay: string[] = [];
  const reader = createScriptedLabelReader((photo, _signal, used) => {
    const bytes = Buffer.from(photo.bytes).toString('latin1');
    sent.push(bytes);
    used({ inputUnits: 1500, outputUnits: 40, costMicroUsd: 1700 });
    const label = [FURNACE, BLOWER].find(({ picture }) => bytes.includes(picture));
    if (label === undefined) return { make: null, model: null, serialNumber: null };
    return {
      make: { value: label.read.make, confidence: 'CLEAR' },
      model: { value: label.read.model, confidence: 'UNSURE' },
      serialNumber: { value: label.read.serial, confidence: 'CLEAR' },
    };
  });

  let propertyId = '';
  let systemId = '';
  let airConditioner = '';
  let furnace = '';
  let workOrderId = '';
  let workOrderVersion = 0;
  let requestId = '';
  let partId = '';

  const sql = <R extends Row>(text: string, params: readonly (string | number | null)[] = []) =>
    world.sql<R>(text, params as readonly (string | null)[]);
  const inTx = <R>(work: (tx: Transaction) => Promise<R>): Promise<R> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const until = async (what: string, check: () => Promise<boolean>, ms = 40_000) => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  // ---- calls ------------------------------------------------------------------------------------
  /** A call by one person through their own session, recorded as one hop. */
  async function step(
    name: string,
    who: Actor,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<CallResult> {
    const result = await a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(who.principal === undefined ? {} : { principal: who.principal }),
      ...(method === 'GET' ? {} : { body: body ?? {}, key: randomUUID() }),
    });
    hops.push({
      step: name,
      actor: who.name,
      userId: who.userId,
      operation: operationId,
      outcome: result.code ?? 'ok',
      status: result.status,
      correlationId: result.headers.get('x-correlation-id') ?? '',
    });
    return result;
  }
  const ok = (r: CallResult, status = 200): CallResult => {
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    return r;
  };
  const made = (r: CallResult): CallResult => {
    expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
    return r;
  };
  const answer = (r: CallResult) => [r.status, r.code];

  const readAtHome = (who: Actor, photo = photoOf(FURNACE.picture)) =>
    step(
      `${who.name}: a label photo at home`,
      who,
      'readEquipmentLabel',
      'POST',
      `/properties/${propertyId}/equipment-label-reads`,
      { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: photo },
    );
  const readOnTheJob = (who: Actor, photo = photoOf(BLOWER.picture)) =>
    step(
      `${who.name}: a label photo on the job`,
      who,
      'readEquipmentLabelAsTechnician',
      'POST',
      `/technician/work-orders/${workOrderId}/equipment-label-reads`,
      { purpose: 'WORK_ORDER_EQUIPMENT', photo_base64: photo },
    );
  /** The two calls of the homeowner's "Add equipment" form: the item, then each number it has. */
  async function addItem(category: string, numbers: Readonly<Record<string, string>>) {
    const item = made(
      await step(
        `homeowner adds the ${category}`,
        owner,
        'addEquipment',
        'POST',
        `/properties/${propertyId}/equipment`,
        { expected_version: await homeVersion(), system_id: systemId, category_key: category },
      ),
    );
    const id = (item.data.equipment as { equipment_id: string }).equipment_id;
    for (const [type, value] of Object.entries(numbers)) {
      made(
        await step(
          `homeowner saves its ${type} number`,
          owner,
          'identifyEquipment',
          'POST',
          `/properties/${propertyId}/equipment/${id}/identification`,
          { expected_version: await homeVersion(), identifier_type: type, value },
        ),
      );
    }
    return id;
  }
  const homeVersion = async () =>
    Number(
      (await sql<Row>('SELECT version FROM home.properties WHERE id = $1', [propertyId]))[0]
        ?.version,
    );
  /** A command of the technician on the work order, carrying its version. */
  async function work(name: string, operationId: string, suffix: string, body: Row = {}) {
    const r = ok(
      await step(
        name,
        technician,
        operationId,
        'POST',
        `/technician/work-orders/${workOrderId}${suffix}`,
        { expected_version: workOrderVersion, ...body },
      ),
    );
    workOrderVersion =
      (r.data.work_order as { version: number } | undefined)?.version ?? workOrderVersion;
    return r;
  }
  const recordPart = async (body: Row) =>
    (
      (
        await work('technician records a part', 'recordInstalledPart', '/parts', {
          quantity: 1,
          installed_at: new Date(Date.now() - 60_000).toISOString(),
          ...body,
        })
      ).data.installed_part as { id: string }
    ).id;
  const partsOfTheJob = async () =>
    ok(
      await step(
        'technician looks at the parts of the job',
        technician,
        'getInstalledPartsAsTechnician',
        'GET',
        `/technician/work-orders/${workOrderId}/parts`,
      ),
    ).data.parts as Row[];

  interface Item {
    readonly equipment: {
      category_key: string;
      identifiers: { model: string | null; serial: string | null };
    };
    readonly facts: { attribute: string; value: unknown; source_type: string; status: string }[];
  }
  /** One equipment item as the homeowner's page reads it. */
  const item = async (equipmentId: string): Promise<Item> =>
    ok(
      await step(
        'homeowner looks at an item',
        owner,
        'getEquipment',
        'GET',
        `/properties/${propertyId}/equipment/${equipmentId}`,
      ),
    ).data as unknown as Item;
  const itemsOfTheHome = async () =>
    ok(
      await step(
        'homeowner looks at the equipment',
        owner,
        'listEquipment',
        'GET',
        `/properties/${propertyId}/equipment`,
      ),
    ).data.equipment as Item['equipment'][];

  // ---- what is stored ---------------------------------------------------------------------------
  const tables = async () =>
    (
      await a().admin.rows<{ name: string }>(
        "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1",
      )
    ).map(({ name }) => name); // the names come from the catalog, never from input
  /** How many rows each table got since `before`, the tables that changed only. */
  async function rows(before?: Readonly<Record<string, number>>): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const name of await tables()) {
      const [row] = await a().admin.rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${name}`);
      const n = Number(row?.n) - (before?.[name] ?? 0);
      if (before === undefined || n !== 0) out[name] = n;
    }
    return out;
  }
  /** The tables with a row that holds one of these texts in any column, a `bytea` one (as hex) too. */
  async function tablesHolding(texts: readonly string[]): Promise<string[]> {
    const found: string[] = [];
    for (const name of await tables()) {
      const [row] = await a().admin.rows<{ held: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM ${name} t, unnest($1::text[]) x WHERE strpos(t::text, x) > 0) AS held`,
        [texts],
      );
      if (row?.held === true) found.push(name);
    }
    return found;
  }
  async function withRedis<R>(
    use: (client: ReturnType<typeof createQueueConnection>['client']) => Promise<R>,
  ): Promise<R> {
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
      return await use(connection.client);
    } finally {
      await connection.close();
    }
  }
  const QUEUE_KEYS = 'fixora:development:queue:*';
  const forgetQueues = () =>
    withRedis(async (client) => {
      const keys = await client.keys(QUEUE_KEYS);
      if (keys.length > 0) await client.del(...keys);
    });

  /** The jobs on the queue, as text. */
  const queueText = () =>
    withRedis(async (client) => {
      const texts: string[] = [];
      for (const key of await client.keys(QUEUE_KEYS)) {
        if ((await client.type(key)) === 'hash')
          texts.push(JSON.stringify(await client.hgetall(key)));
      }
      return texts.join('\n');
    });

  // ---- the worker -------------------------------------------------------------------------------
  /** Nothing but the API writes from here on: the process is gone, not only quiet. */
  async function stopTheWorker(): Promise<void> {
    await w().stop();
    expect(w().running).toBe(false);
  }
  /** A restart runs every scheduled job once, so the matching does not wait for its time. */
  async function matchNow(): Promise<void> {
    const before = w().lines.length;
    await w().start();
    await w().waitFor(
      (line) =>
        w().lines.indexOf(line) >= before &&
        line.message === 'scheduled job finished' &&
        line.job === MATCH_JOB,
      `a run of ${MATCH_JOB}`,
      30_000,
    );
  }
  const consumed = (consumer: string, eventId: string) =>
    w().waitFor(
      (line) =>
        line.message === 'event consumer' &&
        line.consumer === consumer &&
        line.event_id === eventId &&
        line.outcome === 'applied',
      `${consumer} to apply ${eventId}`,
      40_000,
    );
  const eventOf = async (type: string, field: string, id: string) => {
    const [event] = await sql<{ id: string; correlation_id: string; actor_id: string }>(
      `SELECT id, correlation_id::text, actor_id::text FROM platform.outbox_events
        WHERE event_type = $1 AND payload_json->>$2 = $3`,
      [type, field, id],
    );
    if (event === undefined) throw new Error(`no ${type}`);
    return event;
  };

  // ---- fixtures (as FIX-VS-008 D-5) ---------------------------------------------------------------
  async function activatePolicy(policyName: string, values: Row): Promise<void> {
    const risk = a().risk.commands;
    const reason = 'fixture version for the FIX-VS-013 proof';
    const draft = await inTx((tx) =>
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
        versionId: draft.policy_version_id,
        expectedVersion: draft.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: draft.policy_version_id,
        expectedVersion: validated.version,
        reason,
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
        reason,
        actor: approver,
      }),
    );
  }

  /** A company with one active technician who covers the home's ZIP, and a region that serves it. */
  async function supply(): Promise<{ companyId: string; person: Person }> {
    const staff = world.reviewer;
    const listed = ok(
      await a().call({
        operationId: 'listMarkets',
        method: 'GET',
        path: '/api/v1/manage/markets',
        principal: staff.principal,
      }),
    );
    const region = (
      listed.data.markets as {
        service_regions: { service_region_id: string; version: number; postal_codes: string[] }[];
      }[]
    )[0]?.service_regions[0];
    if (region === undefined) throw new Error('no seeded home region');
    ok(
      await a().call({
        operationId: 'updateServiceRegionCoverage',
        method: 'POST',
        path: `/api/v1/manage/service-regions/${region.service_region_id}/coverage`,
        principal: staff.principal,
        body: {
          expected_version: region.version,
          postal_codes: [...new Set([...region.postal_codes, ADDRESS.postal_code])],
        },
      }),
    );
    const [trade] = await sql<{ id: string }>(
      `INSERT INTO supply.trades (trade_code) VALUES ('PLUMBING')
         ON CONFLICT (trade_code) DO UPDATE SET trade_code = EXCLUDED.trade_code RETURNING id`,
    );
    const [skill] = await sql<{ id: string }>(
      `INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_GENERAL') RETURNING id`,
      [trade?.id ?? ''],
    );
    const company = await world.company();
    const control = a().supply.control;
    control.requirements = { codes: [FIXTURE_CODE] };
    const ref = await world.technicianAt(company, 'ACTIVE');
    control.requirements = 'real';
    if (ref.person === undefined) throw new Error('no technician person');
    await sql('INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)', [
      ref.id,
      skill?.id ?? '',
    ]);
    const slot = await world.get(company.admin, 'getTechnician', `/technicians/${ref.id}`);
    ok(
      await world.post(ref.person, 'setMyAvailability', `/technicians/${ref.id}/my-availability`, {
        expected_version: slot.data.version,
        windows: [
          {
            starts_at: new Date(Date.now() - DAY).toISOString(),
            ends_at: new Date(Date.now() + 30 * DAY).toISOString(),
          },
        ],
      }),
    );
    const zones = `/contractors/${company.id}/service-zones`;
    const before = await world.get(company.admin, 'getContractorServiceZones', zones);
    const zone = randomUUID();
    control.regions.add(zone);
    ok(
      await world.post(company.admin, 'setContractorServiceZones', zones, {
        expected_version: before.data.version,
        zones: [{ service_region_id: zone, postal_code: ADDRESS.postal_code }],
      }),
    );
    return { companyId: company.id, person: ref.person };
  }

  /** From the homeowner's booking to started work, each step by its own person. */
  async function startTheJob(): Promise<void> {
    const published = await publishedCase(a(), diagnosis, undefined, 'PLUMBING');
    const offer = ok(
      await step(
        'homeowner reads the booking offer',
        owner,
        'getBookingOffer',
        'GET',
        `/booking/offer?property_id=${propertyId}&diagnostic_case_id=${published.caseId}`,
      ),
    );
    const window = (
      offer.data.booking_offer as { allowed_windows: { starts_at: string; ends_at: string }[] }
    ).allowed_windows.find((one) => Date.parse(one.starts_at) >= Date.now() + 2 * DAY);
    if (window === undefined) throw new Error('no offered block');
    const booked = ok(
      await step('homeowner books', owner, 'createServiceRequest', 'POST', '/service-requests', {
        property_id: propertyId,
        diagnostic_case_id: published.caseId,
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [{ starts_at: window.starts_at, ends_at: window.ends_at }],
      }),
      201,
    );
    requestId = (booked.data.request as { id: string }).id;
    await matchNow();
    const offered = () =>
      sql<{ id: string }>(
        "SELECT id FROM fulfillment.job_offers WHERE service_request_id = $1 AND state = 'OFFERED'",
        [requestId],
      );
    await until('the worker to offer the job', async () => (await offered()).length > 0);
    ok(
      await step(
        'technician accepts the offer',
        technician,
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${(await offered())[0]?.id ?? ''}/accept`,
      ),
    );
    const scheduled = ok(
      await step(
        'technician schedules the visit',
        technician,
        'scheduleAppointment',
        'POST',
        `/technician/service-requests/${requestId}/appointment`,
        {
          starts_at: window.starts_at,
          ends_at: new Date(Date.parse(window.starts_at) + 2 * HOUR).toISOString(),
        },
      ),
      201,
    );
    const appointmentId = (scheduled.data.appointment as { id: string }).id;
    await visitDayHasCome(sql, appointmentId);
    for (const [operationId, suffix] of [
      ['markTechnicianEnRoute', 'en-route'],
      ['markTechnicianArrived', 'arrived'],
    ] as const) {
      ok(
        await step(
          `technician: ${suffix}`,
          technician,
          operationId,
          'POST',
          `/technician/appointments/${appointmentId}/${suffix}`,
        ),
      );
    }
    const orders = () =>
      sql<{ id: string; version: number }>(
        'SELECT id, version FROM service.work_orders WHERE service_request_id = $1',
        [requestId],
      );
    await until('the worker to create the work order', async () => (await orders()).length > 0);
    const [order] = await orders();
    workOrderId = order?.id ?? '';
    workOrderVersion = order?.version ?? 0;
    await work('technician accepts the work order', 'acceptWorkOrder', '/accept');
    await work('technician confirms the scope', 'confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Replace the blower.',
      price: { total: AMOUNT, lines: [{ kind: 'LABOR', amount: AMOUNT }] },
    });
    await work('technician starts the work', 'startWork', '/start');
  }

  beforeAll(async () => {
    await forgetQueues();
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: HOUR,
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
        objectStore: workPhotos,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
        signoffStatementVersion: 'INTERIM_TEST',
      },
      diagnosisRealConsent: true,
      labelReading: {
        reader,
        maxPhotoBytes: 40_000,
        maxPhotoPixels: 2000,
        maxPhotoSidePixels: 2000,
        timeoutMs: 8000,
        syntheticWorkOrderReads: true,
        maxReadsAtOnce: 2,
        callCostCeilingMicroUsd: 5000,
        monthlySpendLimitMicroUsd: 1_000_000,
        ...ROOM_FOR_THE_DAY,
        runsAs: LABEL_RUNS_AS,
      },
      // how often is `label-read.integration.test.ts`; this journey stays far below any limit
      rateLimiter: {
        buckets: [LABEL_READ_BUCKET],
        hit: () => Promise.resolve({ outcome: 'allowed' as const }),
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    const control = a().supply.control;
    control.requirements = 'real';
    control.block = 'real';
    control.gate = 'allow';
    diagnosis = await setUpDiagnosisActors(a());
    propertyId = diagnosis.propertyId;
    const person = (name: string, kind: 'owner' | 'stranger'): Actor => {
      const { principal, userId } = diagnosis.actors[kind];
      if (principal === undefined || userId === undefined) throw new Error(`no ${kind}`);
      return { name, principal, userId };
    };
    owner = person('homeowner', 'owner');
    stranger = person('homeowner of another home', 'stranger');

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
    await activatePolicy('fulfillment.booking-blocks', {
      morningStartMinute: 480,
      morningEndMinute: 720,
      afternoonStartMinute: 720,
      afternoonEndMinute: 1020,
      offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    });
    await activatePolicy('fulfillment.matching', {
      offerExpiryMinutes: 120,
      maxSimultaneousOffers: 1,
      maxCandidatesTried: 3,
      orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
    });
    await activatePolicy('fulfillment.eligibility-freshness', {
      eligibilityFindingMaxAgeSeconds: 300,
    });
    await activatePolicy('service.minimum-job-price', { ...SAMPLE_MINIMUM_PRICE });
    await activatePolicy('service.completion-evidence', {
      minimumBeforeCount: 0,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    });
    const { companyId, person: tech } = await supply();
    technician = { name: 'technician', principal: tech.principal, userId: tech.userId };
    const other = await world.member(companyId, 'technician');
    colleague = {
      name: 'technician of the same company',
      principal: other.principal,
      userId: other.userId,
    };

    // the home before the journey: a system, and an air conditioner without any number
    const system = made(
      await step(
        'homeowner adds the system',
        owner,
        'addPropertySystem',
        'POST',
        `/properties/${propertyId}/systems`,
        { expected_version: await homeVersion(), category_key: 'heating_cooling' },
      ),
    );
    systemId = (system.data.system as { system_id: string }).system_id;
    airConditioner = await addItem('air_conditioner', {});
    await activateLabelRollout(a().database);
    worker = createWorkerProcess({
      databaseUrl: testDatabaseUrl(),
      redisUrl: redisUrl(),
      env: { FULFILLMENT_MATCHING_ENABLED: 'true' },
    });
  }, 300_000);

  afterAll(async () => {
    try {
      await worker?.stop();
    } finally {
      await api?.close();
      await forgetQueues();
    }
  });

  /** A read answers proposals, and leaves the trace and the cost of the call, and nothing else. */
  const ONE_READ = {
    'platform.audit_events': 1,
    'diagnosis.label_read_calls': 1,
    'diagnosis.ai_provider_calls': 1,
  };
  const proposed = (label: typeof FURNACE | typeof BLOWER) => ({
    outcome: 'READ',
    make: { value: label.read.make, confidence: 'CLEAR' },
    model: { value: label.read.model, confidence: 'UNSURE' },
    serial_number: { value: label.read.serial, confidence: 'CLEAR' },
  });

  // ===============================================================================================
  test('1. the homeowner allows photos, photographs a label, and adds the item with the numbers as they saved them', async () => {
    // before the person allows it no photo is read
    expect(answer(await readAtHome(owner))).toEqual([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']);
    expect(sent).toEqual([]);
    ok(
      await step(
        'homeowner allows photos',
        owner,
        'grantConsent',
        'POST',
        '/me/consents/media_capture/grant',
      ),
    );

    expect(w().running, 'the worker has not been started yet').toBe(false);
    const before = await rows();
    const read = ok(await readAtHome(owner));
    expect(read.data).toEqual(proposed(FURNACE));
    expect(await rows(before)).toEqual(ONE_READ);
    // the picture reached the reader, and what the phone wrote beside it did not
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(FURNACE.picture);
    expect(sent[0]).not.toContain(PLACE);
    // the home has the one item it had, and no number
    expect((await itemsOfTheHome()).map(({ identifiers }) => identifiers)).toEqual([
      { model: null, serial: null },
    ]);

    furnace = await addItem('furnace', FURNACE.saved);
    const saved = await item(furnace);
    expect(saved.equipment).toMatchObject({
      category_key: 'furnace',
      identifiers: FURNACE.saved,
    });
    // the person is the source of both, never the photo
    expect(
      await sql(
        `SELECT i.identifier_type, i.value, p.source_type, p.status, p.created_by_type, p.created_by_id::text
           FROM home.equipment_identifiers i JOIN home.fact_provenance p ON p.fact_id = i.fact_id
          WHERE i.equipment_id = $1 ORDER BY 1`,
        [furnace],
      ),
    ).toEqual(
      Object.entries(FURNACE.saved).map(([type, value]) => ({
        identifier_type: type,
        value,
        source_type: 'USER_PROVIDED',
        status: 'REPORTED',
        created_by_type: 'user',
        created_by_id: owner.userId,
      })),
    );
  }, 60_000);

  test('2. on a job at that home the technician photographs a label, and the part is recorded only when they save it', async () => {
    await startTheJob();
    await stopTheWorker(); // the events of the job wait for test 5
    sent.length = 0;
    const before = await rows();
    const read = ok(await readOnTheJob(technician));
    expect(read.data).toEqual(proposed(BLOWER));
    expect(await rows(before)).toEqual(ONE_READ);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(BLOWER.picture);
    expect(sent[0]).not.toContain(PLACE);
    expect(await partsOfTheJob()).toEqual([]);
    expect((await item(airConditioner)).equipment.identifiers).toEqual({
      model: null,
      serial: null,
    });

    partId = await recordPart({
      description: 'Blower',
      equipment_id: airConditioner,
      manufacturer: BLOWER.saved.make,
      model_number: BLOWER.saved.model,
      serial_number: BLOWER.saved.serial,
    });
    expect(await partsOfTheJob()).toEqual([
      expect.objectContaining({
        id: partId,
        manufacturer: BLOWER.saved.make,
        model_number: BLOWER.saved.model,
        serial_number: BLOWER.saved.serial,
      }),
    ]);
  }, 180_000);

  test('3. nobody else may have a label read for this home or this job: refused, unread and unrecorded', async () => {
    sent.length = 0;
    const before = await rows();
    for (const who of [stranger, technician])
      expect(answer(await readAtHome(who)), who.name).toEqual([403, 'AUTH_FORBIDDEN']);
    for (const who of [owner, stranger, colleague])
      expect(answer(await readOnTheJob(who)), who.name).toEqual([403, 'AUTH_FORBIDDEN']);
    for (const read of [readAtHome, readOnTheJob]) expect((await read(nobody)).status).toBe(401);
    expect(sent).toEqual([]);
    expect(await rows(before)).toEqual({});
    expect(await tablesHolding(PHOTO_TRACES)).toEqual([]);
  }, 60_000);

  test('4. without the consent, and with the reader switched off, neither photo is read and both forms are finished by typing', async () => {
    sent.length = 0;
    const consent = (which: 'grant' | 'withdraw') =>
      step(
        `homeowner: ${which} photos`,
        owner,
        which === 'grant' ? 'grantConsent' : 'withdrawConsent',
        'POST',
        `/me/consents/media_capture/${which}`,
      );
    ok(await consent('withdraw'));
    // the homeowner's consent covers the technician's photo in their home too
    for (const read of [await readAtHome(owner), await readOnTheJob(technician)])
      expect(answer(read)).toEqual([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']);
    ok(await consent('grant'));

    // switched off: no approved rollout of label reading is active
    await a().database.transaction(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      await tx.query("DELETE FROM diagnosis.ai_rollouts WHERE purpose = 'LABEL_READING'");
    });
    for (const read of [await readAtHome(owner), await readOnTheJob(technician)])
      expect(answer(read)).toEqual([503, 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE']);
    expect(sent).toEqual([]);

    const typed = await addItem('heat_pump', { model: TYPED.model });
    expect((await item(typed)).equipment.identifiers).toEqual({ model: TYPED.model, serial: null });
    await recordPart({ description: 'Filter', model_number: TYPED.part });
    expect((await partsOfTheJob()).map((part) => part.model_number).sort()).toEqual(
      [BLOWER.saved.model, TYPED.part].sort(),
    );
  }, 60_000);

  test('5. the job is completed, and the home shows both as they were saved: the item of the homeowner and the part of the technician', async () => {
    const base = `/technician/work-orders/${workOrderId}/evidence`;
    const asked = ok(
      await step(
        'technician adds the photo of the finished work',
        technician,
        'requestCompletionEvidenceUpload',
        'POST',
        base,
        { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 10 },
      ),
      201,
    );
    const evidenceId = (asked.data.evidence as { id: string }).id;
    const file = { contentType: 'image/jpeg', sizeBytes: 10 };
    workPhotos.put(`work-orders/${workOrderId}/after/${evidenceId}`, file);
    ok(
      await step(
        'technician attaches it',
        technician,
        'attachCompletionEvidence',
        'POST',
        `${base}/${evidenceId}/attach`,
      ),
    );
    const [now] = await sql<{ version: number }>(
      'SELECT version FROM service.work_orders WHERE id = $1',
      [workOrderId],
    );
    workOrderVersion = now?.version ?? 0;
    const done = await work('technician completes the work', 'completeWork', '/complete');
    expect(done.data.work_order).toMatchObject({ state: 'COMPLETED' });

    // now the worker carries everything the job left: seen on the queue first, then applied
    await w().start();
    await until('the part on the queue', async () => {
      queuedOnTheWay.push(await queueText());
      return queuedOnTheWay.at(-1)?.includes(partId) === true;
    });
    await consumed(C.link, (await eventOf(T.requested, 'service_request_id', requestId)).id);
    const partEvent = await eventOf(T.part, 'installed_part_id', partId);
    for (const consumer of [C.part, C.facts]) await consumed(consumer, partEvent.id);
    await consumed(C.completed, (await eventOf(T.completed, 'work_order_id', workOrderId)).id);

    // the item the homeowner added is as they saved it
    expect((await item(furnace)).equipment.identifiers).toEqual(FURNACE.saved);
    // the item the technician worked on has the numbers the technician saved, confirmed by them
    const fitted = await item(airConditioner);
    expect(fitted.equipment.identifiers).toEqual({
      model: BLOWER.saved.model,
      serial: BLOWER.saved.serial,
    });
    expect(fitted.facts.filter(({ attribute }) => attribute === 'manufacturer')).toEqual([
      expect.objectContaining({ value: BLOWER.saved.make, status: 'TECHNICIAN_CONFIRMED' }),
    ]);
    // and the visit stands in the history of the home, with that part
    const history = ok(
      await step(
        'homeowner reads the history',
        owner,
        'listServiceHistory',
        'GET',
        `/properties/${propertyId}/service-history`,
      ),
    ).data.entries as { work_order_id: string; installed_parts: Row[] }[];
    expect(history.map((entry) => entry.work_order_id)).toEqual([workOrderId]);
    expect(history[0]?.installed_parts).toContainEqual(
      expect.objectContaining({
        installed_part_id: partId,
        source_type: 'TECHNICIAN_CONFIRMED',
        status: 'CURRENT',
      }),
    );
    for (const text of ONLY_READ) expect(JSON.stringify([history, fitted])).not.toContain(text);
  }, 120_000);

  test('6. every step of both photos can be followed by its correlation id, to the person who did it', async () => {
    const hop = (operation: string, actor: Actor) => {
      const found = hops.filter(
        (one) => one.operation === operation && one.userId === actor.userId && one.outcome === 'ok',
      );
      expect(found.length, operation).toBeGreaterThan(0);
      return found;
    };
    const audited = (correlationId: string) =>
      sql(
        'SELECT action, actor_id, resource_type, resource_id FROM platform.audit_events WHERE correlation_id = $1',
        [correlationId],
      );
    for (const [operation, who, type, id] of [
      ['readEquipmentLabel', owner, 'property', propertyId],
      ['readEquipmentLabelAsTechnician', technician, 'work_order', workOrderId],
    ] as const) {
      const reads = hop(operation, who);
      expect(reads, operation).toHaveLength(1);
      expect(await audited(reads[0]?.correlationId ?? ''), operation).toEqual([
        {
          action: 'equipment-label.read',
          actor_id: who.userId,
          resource_type: type,
          resource_id: id,
        },
      ]);
    }
    // the saves are steps of their own, each with its own id
    const ids = hops.map(({ correlationId }) => correlationId);
    expect(ids.every((id) => id !== '')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    // the technician's save leads on to the home: the event, and the worker that applied it
    const event = await eventOf(T.part, 'installed_part_id', partId);
    const save = hop('recordInstalledPart', technician)[0];
    expect(event).toMatchObject({
      actor_id: technician.userId,
      correlation_id: save?.correlationId,
    });
    for (const consumer of [C.part, C.facts])
      expect((await consumed(consumer, event.id)).correlation_id, consumer).toBe(
        save?.correlationId,
      );
    const learned = await sql<{ actor_type: string; actor_id: string }>(
      `SELECT actor_type, actor_id FROM platform.audit_events
        WHERE correlation_id = $1 AND action LIKE 'home.equipment-fact.%'`,
      [save?.correlationId ?? ''],
    );
    expect(learned.length).toBeGreaterThan(0);
    for (const row of learned) expect(row.actor_id).toBe(systemActorId(C.facts));
  }, 60_000);

  test('7. nothing of a photo and nothing that was only read is left: not in a table, the storage, the queue or a log', async () => {
    await stopTheWorker();
    // the search finds what is there, in text, in JSON and in bytes; otherwise "not found" says nothing
    expect(await tablesHolding([BLOWER.saved.serial])).toEqual(
      expect.arrayContaining(['home.equipment_identifiers', 'service.installed_parts']),
    );
    const photos = [FURNACE, BLOWER].map(({ picture }) => photoOf(picture)).join(' ');
    for (const text of [FURNACE.picture, BLOWER.picture, PLACE])
      expect(
        formsOf(text).some((form) => photos.includes(form)),
        text,
      ).toBe(true);
    // a photo as bytes, and as a `Buffer` written as JSON, kept as text and as `jsonb`
    const photo = photoOf(FURNACE.picture);
    const numbers = JSON.stringify({ photo: Buffer.from(photo, 'base64') });
    for (const [type, value, held] of [
      ['bytea', "decode($1, 'base64')", photo],
      ['text', '$1', numbers],
      ['jsonb', '$1::jsonb', numbers],
    ] as const) {
      await a().admin.rows(`CREATE TABLE platform.vs013_probe (held ${type})`);
      try {
        await a().admin.rows(`INSERT INTO platform.vs013_probe VALUES (${value})`, [held]);
        for (const text of [FURNACE.picture, PLACE])
          expect(await tablesHolding(formsOf(text)), `${type} ${text}`).toEqual([
            'platform.vs013_probe',
          ]);
      } finally {
        await a().admin.rows('DROP TABLE platform.vs013_probe');
      }
    }
    const probe = QUEUE_KEYS.replace('*', 'vs013-probe');
    await withRedis((client) => client.hset(probe, 'data', numbers));
    try {
      const withProbe = await queueText();
      expect(formsOf(FURNACE.picture).some((form) => withProbe.includes(form))).toBe(true);
    } finally {
      await withRedis((client) => client.del(probe));
    }

    expect(await tablesHolding([...PHOTO_TRACES, ...ONLY_READ])).toEqual([]);
    // the one file anybody stored is the technician's photo of the finished work
    const { store } = a().diagnosis;
    expect([...store.issued(), ...store.deleted(), ...workPhotos.deleted()]).toEqual([]);
    expect(workPhotos.issued().filter(({ method }) => method === 'PUT')).toHaveLength(1);
    // the queue now, and as it was in test 5, where the part was seen on it
    const queued = [...queuedOnTheWay, await queueText()].join('\n');
    const logs = JSON.stringify(a().sink.records) + w().text();
    expect(logs).toContain('equipment-label-reads');
    for (const text of [...PHOTO_TRACES, ...ONLY_READ]) {
      expect(queued.includes(text), text).toBe(false);
      expect(logs.includes(text), text).toBe(false);
    }
    for (const text of [...Object.values(FURNACE.saved), ...Object.values(BLOWER.saved)])
      expect(logs.includes(text), text).toBe(false);
    const file = process.env.VS013_EVIDENCE_FILE;
    if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(hops)}\n`);
  }, 60_000);
});
