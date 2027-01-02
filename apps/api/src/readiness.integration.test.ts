import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { definePermission } from '@fixora/platform-auth';
import {
  createFakeAuthenticationProvider,
  createFakeAuthorizer,
} from '@fixora/platform-auth/testing';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { assertValidEvent } from '@fixora/platform-events';
import { createFixtureEventContracts } from '@fixora/platform-events/testing';
import { consumeOnce } from '@fixora/platform-idempotency';
import {
  type LogRecord,
  continueCorrelation,
  createLogger,
  createMemorySink,
  createTelemetry,
  getContext,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import {
  type EventQueuePublisher,
  type QueueConnection,
  createBullmqEventPublisher,
  createQueueConnection,
  redisSection,
} from '@fixora/platform-queues';
import {
  type TestQueueHarness,
  type TestQueueJob,
  createTestQueueHarness,
} from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { isUuid } from './http/identifiers.js';
import { createStubActorResolver } from './test-support/access.js';
import { createRouter, defineRoute } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';

/**
 * The Wave 1 readiness proof (docs/execution/wave-0/execution-sequence.md, "Wave 1 Readiness
 * Proof"): one synthetic foundation path, end to end, on the real pipeline, the real PostgreSQL named
 * by `DATABASE_URL` and the real Redis named by `REDIS_URL`, without a homeowner business feature:
 *
 *   test request -> API request/auth context -> platform transaction -> audit + outbox
 *   -> worker dispatch/consume -> correlated logs/metrics
 *
 * Everything business-shaped is a test fixture: the route, the permission, the event contract (in
 * memory, not in contracts/events), the consumer and its effect table. The platform pieces are the
 * production ones: `createApiServer` (identifiers, authentication, idempotency transaction, request
 * log, telemetry), `authorize`, `recordAuditEvent`, `createOutbox`, `createOutboxDispatcher`,
 * `createBullmqEventPublisher`, `consumeOnce`, `continueCorrelation`. The job is taken off the queue
 * by the test-only harness of `@fixora/platform-queues/testing`, because no production consumer
 * runner exists yet (it arrives with the first consumer requirement) and BullMQ stays behind that
 * package. Fails closed without either variable. The database is the shared marked test database
 * (one suite at a time, `--concurrency=1`); every Redis key lives under this run's own queue prefix
 * and is removed, and the suite proves none is left.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the Wave 1 readiness proof fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

function testRedisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; the Wave 1 readiness proof fails closed without it');
  const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}`);
  return outcome.value;
}

/** The test consumer's own effect, in a marked approved schema; it stands in for an owning domain's table. */
const EFFECT = 'operations.readiness_probe_effect';

const RUN = `wave1-${randomUUID().slice(0, 8)}`;
const API_IDENTITY = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const WORKER_IDENTITY = { ...API_IDENTITY, service_name: 'fixora-worker' } as const;

/** Fixture identities: the operator holds the fixture permission, the outsider holds none. */
const OPERATOR = { token: 'readiness-operator-token', subject: randomUUID() };
/**
 * The operator's internal User id: the audit and event actor of ADR-0012 R3, never the provider
 * subject. The pipeline resolves it from the principal through the actor port (FIX-ID-002 D4); this
 * suite composes the stub resolver with a fixed mapping in place of the Customer & Identity facade.
 */
const OPERATOR_USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0b1';
const OUTSIDER = { token: 'readiness-outsider-token', subject: randomUUID() };

/** A test-only permission; no business permission is declared anywhere. */
const RECORD_PROBE = definePermission({
  key: 'fixture.readiness-probe.record',
  owner: 'Wave 1 readiness proof',
  description: 'Record a readiness probe in the Wave 1 readiness proof suite.',
});

/** A fixture event contract, built in memory: nothing is added to contracts/events. */
const PRODUCER = 'readiness-fixture';
const EVENT_TYPE = 'fixora.readiness_fixture.probe_recorded';
const PROBE_PAYLOAD_SCHEMA: object = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['probe_id'],
  properties: { probe_id: { type: 'string', format: 'uuid' } },
};
const EXAMPLE_ID = '0f6a9a3e-6c2b-4f0e-9b1a-00000000a001';
const contracts = createFixtureEventContracts({
  events: [
    {
      constant: 'PROBE_RECORDED',
      owner: PRODUCER,
      payloadSchema: PROBE_PAYLOAD_SCHEMA,
      examples: [
        {
          event_id: EXAMPLE_ID,
          event_type: EVENT_TYPE,
          event_version: 1,
          aggregate_type: 'ReadinessProbe',
          aggregate_id: EXAMPLE_ID,
          occurred_at: '2026-11-01T09:00:00.000Z',
          recorded_at: '2026-11-01T09:00:00.100Z',
          actor_type: 'user',
          actor_id: EXAMPLE_ID,
          market_id: null,
          correlation_id: EXAMPLE_ID,
          causation_id: null,
          payload: { probe_id: EXAMPLE_ID },
          metadata: { producer: PRODUCER, schema: `${EVENT_TYPE}.v1` },
        },
      ],
    },
  ],
});

/** The test-only consumer's name: `<domain>.<handler>` of `consumeOnce`. */
const CONSUMER = 'fixture.readiness-probe';
const CONSUMED = 'readiness probe event consumed';

describe('Wave 1 readiness proof: request to correlated consume on the real platform', () => {
  const apiSink = createMemorySink();
  const workerSink = createMemorySink();
  const apiMetrics = createMemoryExporter();
  const workerMetrics = createMemoryExporter();
  const apiLogger = createLogger({ identity: API_IDENTITY, sink: apiSink });
  const workerLogger = createLogger({ identity: WORKER_IDENTITY, sink: workerSink });
  const workerTelemetry = createTelemetry({ identity: WORKER_IDENTITY, exporter: workerMetrics });
  let apiDatabase: Database | undefined;
  let workerDatabase: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  let publisher: EventQueuePublisher | undefined;
  let base = '';
  const need = <T>(value: T | undefined, name: string): T => {
    if (value === undefined) throw new Error(`${name} not initialised`);
    return value;
  };

  beforeAll(async () => {
    apiDatabase = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: apiLogger,
    });
    // the worker deployable has its own pool, as it does in production
    workerDatabase = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: workerLogger,
    });
    admin = createDatabaseTestAdmin(apiDatabase, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
      probeTables: [
        {
          name: EFFECT,
          columns:
            'event_id uuid PRIMARY KEY, correlation_id uuid NOT NULL, causation_id uuid NOT NULL',
        },
      ],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();

    connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(testRedisUrl()) },
      logger: workerLogger,
    });
    await connection.client.connect(); // an unreachable server fails the suite here, explicitly
    harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger: workerLogger,
      run: RUN,
    });
    publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger: workerLogger,
      createQueue: harness.createQueue, // the real BullMQ queue, under this run's prefix only
    });

    const outbox = createOutbox({ contracts });
    server = createApiServer({
      router: createRouter([
        defineRoute({
          method: 'POST',
          path: '/api/v1/readiness-probes',
          operationId: 'recordReadinessProbe',
          auth: 'authenticated',
          body: 'json',
          idempotency: 'required',
          // authorised by the pipeline before the transaction opens (ADR-0011 S5), so a refusal
          // writes nothing, not even the idempotency claim
          access: { permission: RECORD_PROBE },
          handle: async (request) => {
            const { transaction, actor } = request;
            if (transaction === undefined) throw new Error('unreachable: an idempotent route');
            const probeId = (request.body as { probe_id?: unknown }).probe_id;
            if (!isUuid(probeId)) throw new TypeError('fixture: probe_id must be a uuid');
            if (actor?.kind !== 'user') throw new Error('unreachable: a registered actor');
            const userId = actor.id;
            const audit = await recordAuditEvent(transaction, {
              actor: { type: 'user', id: userId },
              action: 'readiness_probe.record',
              resource: { type: 'readiness_probe', id: probeId },
              after: { recorded: true },
            });
            const event = await outbox.append(transaction, {
              event_type: EVENT_TYPE,
              event_version: 1,
              producer: PRODUCER,
              aggregate_type: 'ReadinessProbe',
              aggregate_id: probeId,
              occurred_at: new Date(),
              actor_type: 'user',
              actor_id: userId,
              market_id: null,
              // the request is the direct cause of the event (Canonical Event Architecture section 9)
              causation_id: request.context.request_id,
              payload: { probe_id: probeId },
            });
            if ((request.body as { fail_after_effects?: unknown }).fail_after_effects === true) {
              // a failure after both writes: they must roll back together with the request
              throw new Error('fixture: failure after the audit and outbox writes');
            }
            return {
              status: 201,
              data: { probe_id: probeId, audit_id: audit.auditId, event_id: event.event_id },
            };
          },
        }),
      ]),
      logger: apiLogger,
      database: apiDatabase,
      provider: createFakeAuthenticationProvider({
        credentials: {
          [OPERATOR.token]: { subject: OPERATOR.subject },
          [OUTSIDER.token]: { subject: OUTSIDER.subject },
        },
      }),
      authorizer: createFakeAuthorizer({
        grants: [{ provider: 'fake', subject: OPERATOR.subject, permission: RECORD_PROBE.key }],
      }),
      actorResolver: createStubActorResolver({
        actors: { [OPERATOR.subject]: { kind: 'user', id: OPERATOR_USER_ID, status: 'ACTIVE' } },
      }),
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
      telemetry: createTelemetry({ identity: API_IDENTITY, exporter: apiMetrics }),
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  });

  afterAll(async () => {
    try {
      await server?.close(1000);
      await harness?.close();
      await publisher?.close();
      await connection?.close();
      await admin?.tearDown();
    } finally {
      await apiDatabase?.close();
      await workerDatabase?.close();
    }
  });

  const post = (input: {
    readonly token?: string;
    readonly correlationId: string;
    readonly key: string;
    readonly probeId: string;
    readonly failAfterEffects?: boolean;
  }) =>
    fetch(`${base}/api/v1/readiness-probes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': input.correlationId,
        'idempotency-key': input.key,
        ...(input.token === undefined ? {} : { authorization: `Bearer ${input.token}` }),
      },
      body: JSON.stringify({
        probe_id: input.probeId,
        ...(input.failAfterEffects === true ? { fail_after_effects: true } : {}),
      }),
    });

  const rows = <Row extends Record<string, unknown>>(sql: string, params: string[]) =>
    need(admin, 'admin').rows<Row>(sql, params);
  const auditRows = (correlationId: string) =>
    rows<{ request_id: string | null; actor_id: string; action: string; resource_id: string }>(
      'SELECT request_id, actor_id, action, resource_id FROM platform.audit_events WHERE correlation_id = $1',
      [correlationId],
    );
  const outboxRows = (correlationId: string) =>
    rows<{
      id: string;
      event_type: string;
      causation_id: string | null;
      published_at: Date | null;
    }>(
      'SELECT id, event_type, causation_id, published_at FROM platform.outbox_events WHERE correlation_id = $1',
      [correlationId],
    );
  const httpRecords = (key: string) =>
    rows<{ status: string }>(
      // the stored key is scoped to the caller: <actor scope>:<Idempotency-Key>
      "SELECT status FROM platform.idempotency_records WHERE operation = 'http:recordReadinessProbe' AND right(idempotency_key, length($1) + 1) = ':' || $1",
      [key],
    );
  const requestLines = (correlationId: string): LogRecord[] =>
    apiSink.records.filter(
      (record) => record.message === 'api request' && record.correlation_id === correlationId,
    );

  /**
   * The test-only consumer: what a worker's consumer does with one delivered job, using only platform
   * pieces. The envelope is validated against the contracts as it arrives, the job runs in the event's
   * correlation with the event as its causation, and its effect commits with the processed marker.
   */
  const consume = (job: TestQueueJob): Promise<'applied' | 'duplicate'> => {
    const envelope = assertValidEvent(contracts, job.data);
    const context = {
      ...continueCorrelation(
        { correlation_id: envelope.correlation_id },
        { causation_id: envelope.event_id },
      ),
      job_id: job.id,
    };
    return runWithContext(context, () =>
      workerTelemetry.span('event.consume', async () => {
        const outcome = await need(workerDatabase, 'workerDatabase').transaction((tx) =>
          consumeOnce(tx, { consumer: CONSUMER, event: envelope }, async (effect) => {
            const current = getContext();
            await effect.query(
              `INSERT INTO ${EFFECT} (event_id, correlation_id, causation_id) VALUES ($1, $2, $3)`,
              [envelope.event_id, current?.correlation_id ?? null, current?.causation_id ?? null],
            );
          }),
        );
        workerLogger.info(CONSUMED, {
          event_id: envelope.event_id,
          event_type: envelope.event_type,
          outcome: outcome.outcome,
        });
        return outcome.outcome;
      }),
    );
  };

  test('negative: an anonymous request is 401 and an operator without the permission is 403; neither writes anything', async () => {
    const anonymous = { correlationId: randomUUID(), key: `anon-${RUN}`, probeId: randomUUID() };
    const refusedAnonymous = await post(anonymous);
    expect(refusedAnonymous.status).toBe(401);
    expect(await refusedAnonymous.json()).toMatchObject({
      error: { code: 'AUTH_REQUIRED' },
      meta: { correlation_id: anonymous.correlationId },
    });

    const outsider = {
      token: OUTSIDER.token,
      correlationId: randomUUID(),
      key: `outsider-${RUN}`,
      probeId: randomUUID(),
    };
    const forbidden = await post(outsider);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      error: { code: 'AUTH_FORBIDDEN' },
      meta: { correlation_id: outsider.correlationId },
    });

    for (const refused of [anonymous, outsider]) {
      expect(await auditRows(refused.correlationId)).toEqual([]);
      expect(await outboxRows(refused.correlationId)).toEqual([]);
      expect(await httpRecords(refused.key)).toEqual([]);
      // still logged once, under the caller's correlation
      expect(requestLines(refused.correlationId)).toHaveLength(1);
    }
    expect(requestLines(anonymous.correlationId)[0]).toMatchObject({ status: 401 });
    expect(requestLines(outsider.correlationId)[0]).toMatchObject({ status: 403 });
  });

  test('negative: a failure after the audit and outbox writes rolls both back with the request transaction', async () => {
    const failing = {
      token: OPERATOR.token,
      correlationId: randomUUID(),
      key: `fail-${RUN}`,
      probeId: randomUUID(),
      failAfterEffects: true,
    };
    const failed = await post(failing);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({
      error: { code: 'INTERNAL_UNEXPECTED' },
      meta: { correlation_id: failing.correlationId },
    });
    // both writes happened in the handler and neither survived: one transaction
    expect(await auditRows(failing.correlationId)).toEqual([]);
    expect(await outboxRows(failing.correlationId)).toEqual([]);
    expect(await httpRecords(failing.key)).toEqual([]);
    expect(requestLines(failing.correlationId)).toHaveLength(1);
    expect(requestLines(failing.correlationId)[0]).toMatchObject({ status: 500 });
  });

  test('one correlation id from the request to the consumer: response, request log, metrics, audit, outbox, job, consumer log and processed marker', async () => {
    const correlationId = randomUUID();
    const probeId = randomUUID();
    const key = `probe-${RUN}`;

    // 1. the test request through the real pipeline: identifiers, authentication, idempotency transaction
    const response = await post({ token: OPERATOR.token, correlationId, key, probeId });
    expect(response.status).toBe(201);
    const requestId = response.headers.get('x-request-id') ?? '';
    expect(isUuid(requestId)).toBe(true);
    expect(response.headers.get('x-correlation-id')).toBe(correlationId);
    const body = (await response.json()) as {
      data: { probe_id: string; audit_id: string; event_id: string };
      meta: { request_id: string; correlation_id: string };
    };
    expect(body.meta).toEqual({ request_id: requestId, correlation_id: correlationId });
    expect(body.data.probe_id).toBe(probeId);
    const eventId = body.data.event_id;

    // 2. the API request log line and the API metrics carry the request's identifiers
    expect(requestLines(correlationId)).toHaveLength(1);
    expect(requestLines(correlationId)[0]).toMatchObject({
      service_name: 'fixora-api',
      request_id: requestId,
      status: 201,
      idempotency: 'applied',
      actor_id: OPERATOR_USER_ID,
    });
    expect(requestLines(correlationId)[0]?.auth_subject).toBeUndefined();
    const apiRecords = apiMetrics.records.filter((r) => r.correlation_id === correlationId);
    expect(apiRecords.map((r) => `${r.kind}:${'name' in r ? r.name : r.operation}`).sort()).toEqual(
      ['metric:http.server.duration', 'metric:http.server.requests', 'span:http.request'],
    );
    for (const record of apiRecords) expect(record.request_id).toBe(requestId);
    expect(apiRecords.find((r) => 'name' in r && r.name === 'http.server.requests')).toMatchObject({
      value: 1,
      labels: { operation: 'recordReadinessProbe', method: 'POST', status_class: '2xx' },
    });

    // 3. audit and outbox committed together in the request's platform transaction
    expect(await auditRows(correlationId)).toEqual([
      {
        request_id: requestId,
        actor_id: OPERATOR_USER_ID,
        action: 'readiness_probe.record',
        resource_id: probeId,
      },
    ]);
    expect(await outboxRows(correlationId)).toEqual([
      { id: eventId, event_type: EVENT_TYPE, causation_id: requestId, published_at: null },
    ]);
    expect(await httpRecords(key)).toEqual([{ status: 'completed' }]);

    // a retried request replays the stored answer and writes no second audit or outbox row
    const retry = await post({ token: OPERATOR.token, correlationId, key, probeId });
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotency-replayed')).toBe('true');
    expect(((await retry.json()) as typeof body).data.event_id).toBe(eventId);
    expect(await auditRows(correlationId)).toHaveLength(1);
    expect(await outboxRows(correlationId)).toHaveLength(1);

    // 4. worker dispatch: the real dispatcher, once, through the real BullMQ publisher
    const dispatcher = createOutboxDispatcher({
      database: need(workerDatabase, 'workerDatabase'),
      publisher: need(publisher, 'publisher'),
      logger: workerLogger,
      settings: {
        batchSize: 10,
        maxAttempts: 3,
        backoffBaseMs: 1_000,
        backoffMaxMs: 1_000,
        publishTimeoutMs: 5_000,
      },
    });
    expect(await dispatcher.tick()).toMatchObject({ claimed: 1, published: 1, failed: 0 });
    expect((await outboxRows(correlationId))[0]?.published_at).toBeInstanceOf(Date);
    expect(need(publisher, 'publisher').queueNamesFor(EVENT_TYPE)).toEqual(['core-jobs']);
    const queues = need(harness, 'harness');
    expect(await queues.counts('core-jobs')).toMatchObject({ waiting: 1 });

    // 5. worker consume: the job on core-jobs carries the envelope with the same correlation
    const first = await queues.takeNext('core-jobs');
    if (first === undefined) throw new Error('the dispatcher published no job');
    expect(first).toMatchObject({ id: eventId, name: 'event.dispatch', attemptsStarted: 1 });
    expect(first.data).toMatchObject({
      event_id: eventId,
      event_type: EVENT_TYPE,
      correlation_id: correlationId,
      causation_id: requestId,
      payload: { probe_id: probeId },
    });
    expect(await consume(first)).toBe('applied');

    // duplicate delivery: the acknowledgement is lost, BullMQ delivers the same job again
    await first.release();
    const again = await queues.takeNext('core-jobs');
    if (again === undefined) throw new Error('the released job was not delivered again');
    expect(again).toMatchObject({ id: eventId, attemptsStarted: 2 });
    expect(await consume(again)).toBe('duplicate');
    await again.complete();
    expect(await queues.takeNext('core-jobs')).toBeUndefined();
    expect(await queues.counts('core-jobs')).toMatchObject({ waiting: 0, active: 0, completed: 1 });

    // 6. processed once: one marker, one effect, both under the event's correlation
    expect(
      await rows(
        'SELECT status FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
        [`event-consumer:${CONSUMER}`, eventId],
      ),
    ).toEqual([{ status: 'completed' }]);
    expect(await rows(`SELECT event_id, correlation_id, causation_id FROM ${EFFECT}`, [])).toEqual([
      { event_id: eventId, correlation_id: correlationId, causation_id: eventId },
    ]);

    // 7. the consumer's log lines and spans carry the same correlation, with the event as causation
    const consumed = workerSink.records.filter((record) => record.message === CONSUMED);
    expect(consumed.map((record) => record.outcome)).toEqual(['applied', 'duplicate']);
    for (const record of consumed) {
      expect(record).toMatchObject({
        service_name: 'fixora-worker',
        correlation_id: correlationId,
        causation_id: eventId,
        job_id: eventId,
        event_id: eventId,
      });
    }
    const consumeSpans = workerMetrics.records.filter(
      (r) => r.kind === 'span' && r.name === 'event.consume',
    );
    expect(consumeSpans).toHaveLength(2);
    for (const span of consumeSpans) {
      expect(span).toMatchObject({
        kind: 'span',
        status: 'ok',
        correlation_id: correlationId,
        causation_id: eventId,
      });
    }

    // 8. nothing of this run is left in Redis once the harness is closed
    await queues.close();
    expect(await queues.remainingKeys()).toEqual([]);
  });
});
