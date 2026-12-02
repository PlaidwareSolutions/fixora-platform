import { randomUUID } from 'node:crypto';

import {
  createCustomerIdentityWorker,
  UNRESOLVED_RETENTION_HOLDS,
} from '@fixora/domain-customer-identity/application';
import { SecretValue } from '@fixora/platform-config';
import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { type EventConsumer, consumeOnce, consumerOperation } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createQueueConnection } from '@fixora/platform-queues';
import { SYSTEM_ACTORS, findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { ADDRESS, auditRows, homeRowCounts } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  register,
  requestLines,
  startIdentityApi,
  testDatabaseUrl,
  verify,
} from './test-support/identity-api.js';
import {
  type WorkerLine,
  type WorkerProcess,
  createWorkerProcess,
} from './test-support/worker-process.js';

/**
 * FIX-VS-001 part 1, the server-side proof (plan `docs/implementation/FIX-VS-001-plan.md`): the
 * Account + Property journey over the real API pipeline and routes, the real Customer & Identity
 * `Authorizer`, a real PostgreSQL, and the real `fixora-worker` process (outbox dispatcher, BullMQ,
 * consumer runner and the FIX-ID-004 consumer). The API is composed with the test provider of
 * `@fixora/platform-auth/testing` here, in test code only. Assertions read platform and domain rows
 * read-only; the data is created through published operations. The only fixtures written to
 * `identity` tables are the first platform administrator and a household member, because no API can
 * create either (the FIX-ID-005 and FIX-HOME-005 precedent; invitations answer
 * `IDENTITY_INVITATIONS_UNAVAILABLE`). Part 2 (the browser slice and Staging, AC-01, AC-14, AC-15)
 * is not here.
 *
 * Needs `pnpm build` first (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a
 * dedicated test database and `REDIS_URL`.
 */

const CONSUMER = 'customer-identity.property-created';
const PROPERTY_CREATED = 'fixora.home_intelligence.property_created';
/** Fixture coverage in the 997xx test range: never a pilot ZIP code (FD-01 F-1, F-4). */
const COVERED_ZIP = '99701';
const UNCOVERED_ZIP = '99799';
const IN_AREA = Object.freeze({ ...ADDRESS, postal_code: COVERED_ZIP });
const OUT_OF_AREA = Object.freeze({
  ...ADDRESS,
  line1: '77 Faraway Meadow Road',
  postal_code: UNCOVERED_ZIP,
});
/**
 * This suite runs the real worker, whose consumers write a marker row as they reach each event, so
 * a count of the idempotency table could change between two reads with nothing wrong (the flake of
 * AC-10: one marker of a sign-up's `USER_REGISTERED` arrived after the first count). The records
 * the suite's own calls write are still counted.
 */
const WORKER_COUNTS = Object.freeze({ excludeConsumerMarkers: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') {
    throw new Error('REDIS_URL must be set; the FIX-VS-001 suite fails closed without it');
  }
  return raw;
}

async function until<T>(
  description: string,
  check: () => Promise<T | undefined | false> | T | undefined | false,
  ms = 20_000,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

interface Homeowner {
  readonly principal: Principal;
  readonly userId: string;
  readonly householdId: string;
}

describe('FIX-VS-001 part 1: Account + Property, server side', () => {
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
  let admin: { readonly principal: Principal; readonly userId: string };
  let marketId = '';
  let regionId = '';
  let regionOpen = false;
  const measured: number[] = [];
  /** Every principal the suite used, for the log scan. */
  const used: Principal[] = [];

  const queueKeys = async (clear: boolean): Promise<void> => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
    try {
      if (clear) {
        const keys = await connection.client.keys('fixora:development:queue:*');
        if (keys.length > 0) await connection.client.del(...keys);
      }
    } finally {
      await connection.close();
    }
  };

  const manage = (
    operationId: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<CallResult> =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1/manage${path}`,
      principal: admin.principal,
      body,
    });
  const region = async (): Promise<{
    version: number;
    status: string;
    postalCodes: string[];
  }> => {
    const listed = await a().call({
      operationId: 'listMarkets',
      method: 'GET',
      path: '/api/v1/manage/markets',
      principal: admin.principal,
    });
    expect(listed.status).toBe(200);
    const [market] = listed.data.markets as {
      market_id: string;
      service_regions: {
        service_region_id: string;
        version: number;
        status: string;
        postal_codes: string[];
      }[];
    }[];
    const [found] = market?.service_regions ?? [];
    if (market === undefined || found === undefined) throw new Error('no seeded market or region');
    marketId = market.market_id;
    regionId = found.service_region_id;
    return { version: found.version, status: found.status, postalCodes: found.postal_codes };
  };

  beforeAll(async () => {
    await queueKeys(true);
    api = await startIdentityApi();
    // the first platform administrator: a fixture assignment of the platform role found by the
    // permission it holds, never by role key (ADR-0012 R10); no API can assign the first one
    admin = await activeUser(a());
    await a().admin.rows(
      `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
       SELECT $1, r.id, 'platform' FROM identity.roles r
         JOIN identity.role_permissions rp ON rp.role_id = r.id
         JOIN identity.permissions p ON p.id = rp.permission_id
        WHERE p.key = 'geography.manage' AND r.kind = 'staff' AND r.scope_type = 'platform'
        LIMIT 1 RETURNING id`,
      [admin.userId],
    );
    a().authorizer.useReal();
    // AC-17 (CI half): fixture coverage and an opened region, through the privileged commands
    let current = await region();
    const covered = await manage(
      'updateServiceRegionCoverage',
      `/service-regions/${regionId}/coverage`,
      {
        expected_version: current.version,
        postal_codes: [COVERED_ZIP],
      },
    );
    expect(covered.status).toBe(200);
    current = await region();
    const opened = await manage('openServiceRegion', `/service-regions/${regionId}/open`, {
      expected_version: current.version,
    });
    expect(opened.status).toBe(200);
    regionOpen = true;
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    await w().start();
  }, 90_000);

  afterAll(async () => {
    try {
      await worker?.stop();
      if (api !== undefined && regionOpen) {
        const current = await region();
        const closed = await manage('closeServiceRegion', `/service-regions/${regionId}/close`, {
          expected_version: current.version,
        });
        expect(closed.status).toBe(200);
        const emptied = await manage(
          'updateServiceRegionCoverage',
          `/service-regions/${regionId}/coverage`,
          { expected_version: (await region()).version, postal_codes: [] },
        );
        expect(emptied.status).toBe(200);
      }
    } finally {
      await api?.close();
      await queueKeys(true);
    }
  }, 90_000);

  afterEach(() => {
    a().faults.beforeCommit(undefined);
  });

  /** Sign-up as the homeowner journey does it, through the published operations. */
  async function signUp(): Promise<Homeowner> {
    const registered = await register(a());
    used.push(registered.principal);
    // VerifyUser has no route: the verified identity is the provider's job (FIX-HO-001); here the
    // test system actor stands in for it, as every identity suite does
    await verify(a(), registered.userId, registered.version);
    const terms = await a().call({
      operationId: 'acceptTerms',
      method: 'POST',
      path: '/api/v1/me/terms-acceptances',
      principal: registered.principal,
      body: { document_type: 'privacy_policy', version: '2026-11-01' },
    });
    expect([terms.status, terms.code]).toEqual([201, undefined]);
    const household = await a().call({
      operationId: 'createHousehold',
      method: 'POST',
      path: '/api/v1/households',
      principal: registered.principal,
    });
    expect([household.status, household.code]).toEqual([201, undefined]);
    return {
      principal: registered.principal,
      userId: registered.userId,
      householdId: household.data.household_id as string,
    };
  }

  const create = (
    owner: Homeowner,
    options: { address?: unknown; key?: string; correlationId?: string } = {},
  ): Promise<CallResult> =>
    a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      principal: owner.principal,
      body: { household_id: owner.householdId, address: options.address ?? IN_AREA },
      ...(options.key === undefined ? {} : { key: options.key }),
      ...(options.correlationId === undefined ? {} : { correlationId: options.correlationId }),
    });
  const accessOf = async (principal: Principal): Promise<readonly string[]> => {
    const access = await a().call({
      operationId: 'getPropertyAccess',
      method: 'GET',
      path: '/api/v1/me/property-access',
      principal,
    });
    expect(access.status).toBe(200);
    return access.data.property_ids as string[];
  };
  const getProperty = (principal: Principal | undefined, id: string): Promise<CallResult> =>
    a().call({
      operationId: 'getProperty',
      method: 'GET',
      path: `/api/v1/properties/${id}`,
      ...(principal === undefined ? {} : { principal }),
    });
  const correlationOf = (result: CallResult): string =>
    (result.body.meta as { correlation_id: string }).correlation_id;
  const events = (propertyId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(a().database, { aggregateId: propertyId });
  const grantsOf = (propertyId: string) =>
    a().admin.rows<{ household_id: string; revoked_at: Date | null }>(
      'SELECT household_id, revoked_at FROM identity.property_access_grants WHERE property_id = $1',
      [propertyId],
    );
  const markers = async (eventId: string): Promise<number> => {
    const [row] = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [consumerOperation(CONSUMER), eventId],
    );
    return Number(row?.n ?? '0');
  };
  const consumerLines = (eventId: string): WorkerLine[] =>
    w().lines.filter((line) => line.message === 'event consumer' && line.event_id === eventId);
  /** Waits for the household grant to show through the Customer & Identity query; returns ms taken. */
  async function awaitGrant(
    owner: Homeowner,
    propertyId: string,
    started = Date.now(),
  ): Promise<number> {
    await until('the household grant to show in the property-access query', async () =>
      (await accessOf(owner.principal)).includes(propertyId),
    );
    const took = Date.now() - started;
    measured.push(took);
    return took;
  }

  test('AC-02, AC-04, AC-05, AC-06, AC-11, AC-16: the primary journey, one correlation identifier on every server hop', async () => {
    const owner = await signUp();
    const me = await a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal: owner.principal,
    });
    expect(me.data).toMatchObject({ registered: true, user_id: owner.userId });
    expect(me.data.households).toEqual([
      expect.objectContaining({ household_id: owner.householdId }),
    ]);

    // the zone check answers "served" for the fixture ZIP, with the seeded market
    const served = await a().call({
      operationId: 'checkServiceability',
      method: 'GET',
      path: `/api/v1/serviceability?postal_code=${COVERED_ZIP}`,
      principal: owner.principal,
    });
    expect(served.data).toMatchObject({
      result: 'serviceable',
      serviceable: true,
      waitlist_offered: false,
      market: { market_id: marketId },
    });

    const clientCorrelation = randomUUID();
    a().recording.clearWrites();
    const created = await create(owner, { correlationId: clientCorrelation });
    expect(created.status).toBe(201);
    const propertyId = created.data.property_id as string;
    const createdAt = Date.now();

    // the API committed the property, the audit row and the outbox row in one request transaction,
    // writing only the `home` domain beside the platform tables (T1)
    const writes = a().recording.writes.at(-1);
    expect(writes).toBeDefined();
    if (writes !== undefined) assertSingleDomainWrites(writes, { domain: 'home' });

    // hop: the client's identifier is the response header, meta and the request log line
    expect(created.headers.get('x-correlation-id')).toBe(clientCorrelation);
    expect(correlationOf(created)).toBe(clientCorrelation);
    const requestId = created.headers.get('x-request-id') ?? '';
    expect(requestId).toMatch(UUID);
    const line = requestLines(a().sink).find((record) => record.request_id === requestId);
    expect(line).toMatchObject({
      operation_id: 'createProperty',
      status: 201,
      correlation_id: clientCorrelation,
      actor_id: owner.userId,
    });

    // hop: the audit row (AC-04: the internal user id, not the provider subject)
    const audit = await auditRows(a(), propertyId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_type: 'user',
      actor_id: owner.userId,
      correlation_id: clientCorrelation,
      request_id: requestId,
      resource_id: propertyId,
    });
    expect(audit[0]?.actor_id).toBe(me.data.user_id);
    expect(audit[0]?.actor_id).not.toBe(owner.principal.subject);

    // hop: the outbox row and its envelope (AC-05: the seeded market)
    const [event, ...more] = await events(propertyId);
    expect(more).toEqual([]);
    expect(event).toMatchObject({
      event_type: PROPERTY_CREATED,
      correlation_id: clientCorrelation,
      actor_id: owner.userId,
      market_id: marketId,
    });
    expect(event?.causation_id ?? null).toBeNull();
    const eventId = event?.id ?? '';
    expect(eventId).toMatch(UUID);

    // hop: the dispatcher publishes, the consumer runner applies once and logs the correlated line
    await awaitGrant(owner, propertyId, createdAt);
    const consumed = await until('the consumer log line', () => consumerLines(eventId)[0]);
    expect(consumed).toMatchObject({
      consumer: CONSUMER,
      event_type: PROPERTY_CREATED,
      correlation_id: clientCorrelation,
      causation_id: eventId,
    });
    expect(consumed.outcome).not.toBe('failed');
    expect(await markers(eventId)).toBe(1);
    const delivered = await events(propertyId);
    expect(delivered[0]?.published_at).not.toBeNull();

    // AC-06: the effect is visible through the Customer & Identity query, one grant for the household
    expect(await grantsOf(propertyId)).toEqual([
      { household_id: owner.householdId, revoked_at: null },
    ]);
    // the grant's own audit row carries the same correlation, by the consumer's system actor
    const correlated = await a().admin.rows<{
      action: string;
      actor_type: string;
      actor_id: string;
    }>(
      'SELECT action, actor_type, actor_id FROM platform.audit_events WHERE correlation_id = $1 ORDER BY occurred_at, audit_id',
      [clientCorrelation],
    );
    expect(correlated.map((row) => row.actor_type)).toEqual(['user', 'system']);
    // `platform.audit_events` has no causation column and `platform.idempotency_records` (the
    // consumer's processed marker) has no correlation column, so neither can carry them: the
    // causation (the event id) is asserted on the worker's log line above, and the marker is tied
    // to the correlation through its key, the event id of the outbox row that carries it
    expect(correlated[1]?.actor_id).toBe(
      SYSTEM_ACTORS.entries.find((entry) => entry.key === 'customer-identity.property-created')
        ?.actor_id,
    );

    // the property reads now (the grant arrived), and the optional step: one piece of equipment
    // shows on the twin as user-provided (AC-11)
    expect((await getProperty(owner.principal, propertyId)).status).toBe(200);
    const system = await a().call({
      operationId: 'addPropertySystem',
      method: 'POST',
      path: `/api/v1/properties/${propertyId}/systems`,
      principal: owner.principal,
      body: { expected_version: 1, category_key: 'heating_cooling' },
    });
    expect(system.status).toBe(201);
    const systemId = (system.data.system as { system_id: string }).system_id;
    const equipment = await a().call({
      operationId: 'addEquipment',
      method: 'POST',
      path: `/api/v1/properties/${propertyId}/equipment`,
      principal: owner.principal,
      body: { expected_version: 2, system_id: systemId, category_key: 'furnace' },
    });
    expect(equipment.status).toBe(201);
    const equipmentId = (equipment.data.equipment as { equipment_id: string }).equipment_id;
    const equipmentFactId = (equipment.data.fact as { fact_id: string }).fact_id;
    const twin = await a().call({
      operationId: 'getPropertyTwin',
      method: 'GET',
      path: `/api/v1/properties/${propertyId}/twin`,
      principal: owner.principal,
    });
    expect(twin.status).toBe(200);
    expect(twin.data.equipment).toEqual([expect.objectContaining({ equipment_id: equipmentId })]);
    // the fact the addEquipment response returned for this equipment (the twin's facts carry no
    // subject field, so the equipment's own fact is bound by the fact_id the command returned)
    const facts = twin.data.facts as { fact_id: string; category: string; attribute: string }[];
    expect(facts.find((fact) => fact.fact_id === equipmentFactId)).toMatchObject({
      attribute: 'category',
      category: 'USER_PROVIDED',
    });
  });

  test('AC-08: the creation repeated with the same key replays; one property, one audit row, one outbox row', async () => {
    const owner = await signUp();
    const key = `key-${randomUUID()}`;
    const first = await create(owner, { key });
    const second = await create(owner, { key });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.headers.get('idempotency-replayed')).toBeNull();
    expect(second.headers.get('idempotency-replayed')).toBe('true');
    expect(second.data.property_id).toBe(first.data.property_id);
    const id = first.data.property_id as string;
    expect(await auditRows(a(), id)).toHaveLength(1);
    expect(await events(id)).toHaveLength(1);
    const [properties] = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM home.properties WHERE id = $1',
      [id],
    );
    expect(properties?.n).toBe('1');
    await awaitGrant(owner, id);
    expect(await grantsOf(id)).toHaveLength(1);
  });

  test('AC-03: a fault after the state change and before commit leaves no property, audit or outbox row', async () => {
    const owner = await signUp();
    const before = await homeRowCounts(a().admin, WORKER_COUNTS);
    let auditWritten = false;
    let outboxWritten = false;
    a().faults.onStatement((sql) => {
      if (sql.includes('INSERT INTO platform.audit_events')) auditWritten = true;
      if (sql.includes('INSERT INTO platform.outbox_events')) outboxWritten = true;
    });
    a().faults.beforeCommit(() => {
      if (auditWritten && outboxWritten) throw new Error('injected fault before commit');
    });
    const failed = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      principal: owner.principal,
      body: { household_id: owner.householdId, address: IN_AREA },
    });
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
    expect([failed.status, failed.code]).toEqual([500, 'INTERNAL_UNEXPECTED']);
    // the state change, the audit insert and the outbox insert all ran, then none committed
    expect([auditWritten, outboxWritten]).toEqual([true, true]);
    expect(await homeRowCounts(a().admin, WORKER_COUNTS)).toEqual(before);
    // the same call without the fault then succeeds once: nothing was half-recorded
    const retried = await create(owner);
    expect(retried.status).toBe(201);
    const id = retried.data.property_id as string;
    expect(await events(id)).toHaveLength(1);
    // wait for the grant so the worker's writes cannot land in a later test's row counts
    await awaitGrant(owner, id);
  });

  test('AC-09: anonymous 401, forbidden 403 and another household 404, each with no row written', async () => {
    const owner = await signUp();
    const stranger = await signUp();
    // a member of the owner's household holds no property.create (OD-HOME-002-01); invitations
    // answer IDENTITY_INVITATIONS_UNAVAILABLE, so the member is a fixture row
    const member = await activeUser(a());
    const [memberRole] = await a().admin.rows<{ household_role: string }>(
      `SELECT h.household_role FROM identity.household_role_permissions h
         JOIN identity.permissions p ON p.id = h.permission_id
        GROUP BY h.household_role
       HAVING bool_or(p.key = 'property.read') AND NOT bool_or(p.key = 'property.create')`,
    );
    if (memberRole === undefined) throw new Error('no household role reads but cannot create');
    await a().admin.rows(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3) RETURNING id',
      [owner.householdId, member.userId, memberRole.household_role],
    );
    const created = await create(owner);
    const propertyId = created.data.property_id as string;
    await awaitGrant(owner, propertyId);

    const before = await homeRowCounts(a().admin, WORKER_COUNTS);
    const anonymous = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      body: { household_id: owner.householdId, address: IN_AREA },
    });
    const forbidden = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      principal: member.principal,
      body: { household_id: owner.householdId, address: IN_AREA },
    });
    expect([anonymous.status, anonymous.code]).toEqual([401, expect.any(String)]);
    expect([forbidden.status, forbidden.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await homeRowCounts(a().admin, WORKER_COUNTS)).toEqual(before);

    // another household's property answers exactly as a missing one
    const hidden = await getProperty(stranger.principal, propertyId);
    const missing = await getProperty(stranger.principal, randomUUID());
    expect([hidden.status, hidden.code]).toEqual([404, 'HOME_PROPERTY_NOT_FOUND']);
    expect([hidden.status, hidden.code]).toEqual([missing.status, missing.code]);
    // identical in everything but the per-request identifiers and the echoed resource id
    const scrub = (result: CallResult): unknown =>
      JSON.parse(
        JSON.stringify(result.body).replace(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
          '<id>',
        ),
      );
    expect(scrub(hidden)).toEqual(scrub(missing));
    expect(await homeRowCounts(a().admin, WORKER_COUNTS)).toEqual(before);
  });

  test('AC-06: the same PROPERTY_CREATED delivered again changes nothing and leaves one marker', async () => {
    const owner = await signUp();
    const created = await create(owner);
    const propertyId = created.data.property_id as string;
    await awaitGrant(owner, propertyId);
    const [row] = await events(propertyId);
    if (row === undefined) throw new Error('no outbox row');
    const envelope = {
      event_id: row.id,
      event_type: row.event_type,
      event_version: row.event_version,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      occurred_at: row.occurred_at.toISOString(),
      recorded_at: row.recorded_at.toISOString(),
      actor_type: row.actor_type,
      actor_id: row.actor_id,
      market_id: row.market_id,
      correlation_id: row.correlation_id,
      causation_id: row.causation_id,
      payload: row.payload_json,
      metadata: row.metadata_json,
    } as unknown as Parameters<EventConsumer['handle']>[1];
    // the real FIX-ID-004 consumer, delivered the same event a second time under consumeOnce
    // (the queue's own job-id de-duplication would otherwise absorb a second dispatch, so the
    // redelivery is made at the consumer, which is what at-least-once delivery means)
    const logger = createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: createMemorySink(),
    });
    const root = findRepositoryRoot(process.cwd()) ?? '';
    const identity = createCustomerIdentityWorker({
      database: a().database,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) }),
      retentionHolds: UNRESOLVED_RETENTION_HOLDS,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const consumer = identity.consumers.find(
      (candidate: EventConsumer) => candidate.name === CONSUMER,
    );
    if (consumer === undefined) throw new Error(`${CONSUMER} is not registered`);
    const auditBefore = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.audit_events WHERE correlation_id = $1',
      [row.correlation_id],
    );
    const outcome = await runWithContext({ correlation_id: row.correlation_id }, () =>
      a().database.transaction((tx) =>
        consumeOnce(tx, { consumer: CONSUMER, event: envelope }, (handlerTx) =>
          consumer.handle(handlerTx, envelope),
        ),
      ),
    );
    expect(outcome.outcome).toBe('duplicate');
    expect(await markers(row.id)).toBe(1);
    expect(await grantsOf(propertyId)).toHaveLength(1);
    const auditAfter = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.audit_events WHERE correlation_id = $1',
      [row.correlation_id],
    );
    expect(auditAfter[0]?.n).toBe(auditBefore[0]?.n);
  });

  test('AC-07: with the worker stopped, creation succeeds and the row stays pending; after restart it is delivered and consumed once', async () => {
    const owner = await signUp();
    expect(await w().stop()).toBe(0);
    const created = await create(owner);
    expect(created.status).toBe(201);
    const propertyId = created.data.property_id as string;
    const [pending] = await events(propertyId);
    expect(pending?.published_at).toBeNull();
    const eventId = pending?.id ?? '';
    await new Promise((resolve) => setTimeout(resolve, 600));
    // nothing is delivered while the worker is down: no grant, so the read answers 404
    expect((await events(propertyId))[0]?.published_at).toBeNull();
    expect(await accessOf(owner.principal)).not.toContain(propertyId);
    expect((await getProperty(owner.principal, propertyId)).status).toBe(404);
    expect(await markers(eventId)).toBe(0);

    await w().start();
    await awaitGrant(owner, propertyId);
    const line = await until('the consumer line after restart', () => consumerLines(eventId)[0]);
    expect(line).toMatchObject({
      consumer: CONSUMER,
      correlation_id: pending?.correlation_id,
      event_id: pending?.id,
    });
    expect(consumerLines(eventId)).toHaveLength(1);
    expect((await events(propertyId))[0]?.published_at).not.toBeNull();
    expect(await markers(eventId)).toBe(1);
    expect(await grantsOf(propertyId)).toHaveLength(1);
    expect((await getProperty(owner.principal, propertyId)).status).toBe(200);
  });

  test('the consumer fails once on its first attempt: the event is retried and applied once', async () => {
    const owner = await signUp();
    const suffix = randomUUID().replaceAll('-', '').slice(0, 8);
    const sequence = `public.vs001_fault_seq_${suffix}`;
    const fn = `public.vs001_fault_${suffix}`;
    // test-only fault injection in the test database: the first insert of a grant raises, later
    // ones pass (a sequence value survives the rolled-back attempt); no data is written
    try {
      await a().admin.rows(`CREATE SEQUENCE ${sequence}`);
      await a().admin.rows(
        `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('${sequence}') = 1 THEN RAISE EXCEPTION 'vs001 injected consumer fault'; END IF; RETURN NEW; END $$`,
      );
      await a().admin.rows(
        `CREATE TRIGGER vs001_fault_${suffix} BEFORE INSERT ON identity.property_access_grants FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
      );
      const created = await create(owner);
      const propertyId = created.data.property_id as string;
      const [row] = await events(propertyId);
      const eventId = row?.id ?? '';
      await awaitGrant(owner, propertyId);
      const lines = await until('both consumer lines', () => {
        const found = consumerLines(eventId);
        return found.length >= 2 ? found : undefined;
      });
      expect(lines.map((line) => line.outcome === 'failed')).toEqual([true, false]);
      expect(lines[0]).toMatchObject({ correlation_id: row?.correlation_id, consumer: CONSUMER });
      expect(await grantsOf(propertyId)).toHaveLength(1);
      expect(await markers(eventId)).toBe(1);
    } finally {
      await a().admin.rows(
        `DROP TRIGGER IF EXISTS vs001_fault_${suffix} ON identity.property_access_grants`,
      );
      await a().admin.rows(`DROP FUNCTION IF EXISTS ${fn}()`);
      await a().admin.rows(`DROP SEQUENCE IF EXISTS ${sequence}`);
    }
  });

  test('AC-10: out of area, the waitlist is offered and no service; a join needs the waitlist consent; the property record carries no market', async () => {
    const person = await signUp();
    const check = await a().call({
      operationId: 'checkServiceability',
      method: 'GET',
      path: `/api/v1/serviceability?postal_code=${UNCOVERED_ZIP}`,
      principal: person.principal,
    });
    expect(check.data).toMatchObject({
      result: 'out_of_area',
      serviceable: false,
      waitlist_offered: true,
      market: null,
    });
    const entries = (): Promise<{ n: string }[]> =>
      a().admin.rows<{ n: string }>(
        'SELECT count(*)::text AS n FROM home.waitlist_entries WHERE user_id = $1',
        [person.userId],
      );
    const join = (): Promise<CallResult> =>
      a().call({
        operationId: 'joinWaitlist',
        method: 'POST',
        path: '/api/v1/waitlist-entries',
        principal: person.principal,
        body: { postal_code: UNCOVERED_ZIP },
      });
    const before = await homeRowCounts(a().admin, WORKER_COUNTS);
    const refused = await join();
    expect([refused.status, refused.code]).toEqual([422, 'HOME_WAITLIST_CONSENT_REQUIRED']);
    expect((await entries())[0]?.n).toBe('0');
    expect(await homeRowCounts(a().admin, WORKER_COUNTS)).toEqual(before);

    const granted = await a().call({
      operationId: 'grantConsent',
      method: 'POST',
      path: '/api/v1/me/consents/waitlist/grant',
      principal: person.principal,
      body: {},
    });
    expect(granted.status).toBe(200);
    const joined = await join();
    expect(joined.status).toBe(201);
    expect((await entries())[0]?.n).toBe('1');

    // the record of an address outside every open zone may still be created, with no market
    const created = await create(person, { address: OUT_OF_AREA });
    expect(created.status).toBe(201);
    const [row] = await events(created.data.property_id as string);
    expect(row?.market_id).toBeNull();
    await awaitGrant(person, created.data.property_id as string);
  });

  test('a stale expected_version is VERSION_CONFLICT and overwrites nothing', async () => {
    const owner = await signUp();
    const created = await create(owner);
    const id = created.data.property_id as string;
    await awaitGrant(owner, id);
    const update = (version: number, line1: string): Promise<CallResult> =>
      a().call({
        operationId: 'updatePropertyAddress',
        method: 'POST',
        path: `/api/v1/properties/${id}/address`,
        principal: owner.principal,
        body: { expected_version: version, address: { ...IN_AREA, line1 } },
      });
    expect((await update(1, '1 First Street')).status).toBe(200);
    const stale = await update(1, '2 Second Street');
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    const read = await getProperty(owner.principal, id);
    expect(JSON.stringify(read.data)).toContain('1 First Street');
    expect(JSON.stringify(read.data)).not.toContain('2 Second Street');
  });

  test('AC-12: no API or worker log line, audit row or outbox payload holds a credential, a provider subject or an address', async () => {
    const needles = new Set<string>();
    for (const part of [
      ADDRESS.line1,
      ADDRESS.line2,
      ADDRESS.city,
      OUT_OF_AREA.line1,
      '1 First Street',
      '2 Second Street',
    ]) {
      needles.add(part);
    }
    for (const principal of [...used, admin.principal]) {
      needles.add(principal.token);
      needles.add(principal.subject);
    }
    const password = new URL(testDatabaseUrl()).password;
    if (password !== '') needles.add(decodeURIComponent(password));
    const postal = [COVERED_ZIP, UNCOVERED_ZIP, ADDRESS.postal_code];
    expect(needles.size).toBeGreaterThan(10);
    const leaks = (text: string): string[] => {
      const lower = text.toLowerCase();
      return [
        ...[...needles].filter((needle) => lower.includes(needle.toLowerCase())),
        ...postal.filter((code) =>
          new RegExp(`(?<![0-9A-Za-z-])${code}(?![0-9A-Za-z-])`).test(text),
        ),
      ];
    };
    const apiText = JSON.stringify(a().sink.records);
    const workerText = w().text();
    const [auditText] = await a().admin.rows<{ t: string }>(
      "SELECT coalesce(string_agg(to_jsonb(e)::text, chr(10)), '') AS t FROM platform.audit_events e",
    );
    const [outboxText] = await a().admin.rows<{ t: string }>(
      "SELECT coalesce(string_agg(to_jsonb(e)::text, chr(10)), '') AS t FROM platform.outbox_events e",
    );
    // the scan can find what it looks for: planted controls are detected, a clean text is not
    expect(
      leaks(`{"line":"${ADDRESS.line1.toUpperCase()}","zip":"${COVERED_ZIP}"}`).sort(),
    ).toEqual([ADDRESS.line1, COVERED_ZIP].sort());
    expect(leaks('{"message":"clean"}')).toEqual([]);
    for (const [name, text] of [
      ['api log', apiText],
      ['worker log', workerText],
      ['audit rows', auditText?.t ?? ''],
      ['outbox rows', outboxText?.t ?? ''],
    ] as const) {
      expect(text.length, `${name} is not empty`).toBeGreaterThan(1000);
      expect(leaks(text), `${name} holds a forbidden value`).toEqual([]);
    }
  });

  test('AC-16: the time from creation to the visible grant, several samples', () => {
    expect(measured.length).toBeGreaterThanOrEqual(5);
    const sorted = [...measured].sort((x, y) => x - y);
    process.stdout.write(
      `FIX-VS-001 creation to grant visible, ${String(sorted.length)} samples (ms): min ${String(sorted[0])}, median ${String(sorted[Math.floor(sorted.length / 2)])}, max ${String(sorted.at(-1))}\n`,
    );
  });

  test('AC-17: closing the region and removing the coverage leaves it closed and empty', async () => {
    const current = await region();
    expect([current.status, current.postalCodes]).toEqual(['OPEN', [COVERED_ZIP]]);
    const closed = await manage('closeServiceRegion', `/service-regions/${regionId}/close`, {
      expected_version: current.version,
    });
    expect(closed.status).toBe(200);
    const emptied = await manage(
      'updateServiceRegionCoverage',
      `/service-regions/${regionId}/coverage`,
      {
        expected_version: (await region()).version,
        postal_codes: [],
      },
    );
    expect(emptied.status).toBe(200);
    regionOpen = false;
    const after = await region();
    expect([after.status, after.postalCodes]).toEqual(['CLOSED', []]);
  });
});
