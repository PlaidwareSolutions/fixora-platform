import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { connect, createServer } from 'node:net';

import type { LabelReadingComposition } from '@fixora/domain-diagnosis-ai/application';
import { createApiClient, runCommand } from '@fixora/api-client';
import { SecretValue } from '@fixora/platform-config';
import { LOCK_WAIT_MS } from '@fixora/platform-database';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { type RedisStore, createRedisStore, redisSection } from '@fixora/platform-queues';
import { type RateLimiter, createRateLimiter } from '@fixora/platform-security';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { LABEL_READ_BUCKET } from './routes/diagnosis.js';
import { setUpDiagnosisActors } from './test-support/diagnosis-actors.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';
import { ROOM_FOR_THE_DAY, createScriptedLabelReader } from './test-support/label-reader.js';
import { LABEL_RUNS_AS, activateLabelRollout } from './test-support/label-rollout.js';
import { holdLockFor } from './test-support/held-lock.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-DIAG-013 steps 2 and 3 over HTTP, the real pipeline, PostgreSQL, Redis and the real `Authorizer`, with
 * a fake reader and synthetic pictures: who may read a label, in which order the checks run, and that
 * a read leaves one audit row, what it cost, and nothing else. Fails closed without `DATABASE_URL` and `REDIS_URL`.
 */
const LIMIT = 5;
const RUN = randomUUID().slice(0, 8);
const DEADLINE_MS = 9000;
/** The reader's own limit: long, because a request's other work has to fit beside it on a slow machine. */
const READER_LIMIT_MS = 8000;
const MAX_PHOTO_BYTES = 40_000;
const AT_ONCE = 2;
/** How long to wait for something that happens on its own: a call that comes late must not reach the next test. */
const SLOW = { timeout: 30_000 };

const SERIAL = 'CANARY-SERIAL-77';
const PLACE = 'GPS=51.5,-0';
const PICTURE = [0xff, 0xc0, 0, 8, 8, 0, 20, 0, 50, 1, 0xff, 0xda, 0, 3, 1, 42, 0xff, 0xd9];
const jpeg = (...note: number[]) =>
  Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xe1,
    (note.length + 2) >> 8,
    (note.length + 2) & 0xff,
    ...note,
    ...PICTURE,
  ]);
const PHOTO = jpeg(...Buffer.from(PLACE)).toString('base64');
const READING = {
  make: { value: 'CANARY-MAKE', confidence: 'CLEAR' },
  model: { value: 'CANARY-MODEL', confidence: 'UNSURE' },
  serialNumber: { value: SERIAL, confidence: 'CLEAR' },
};

function redisStore(): RedisStore {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') {
    throw new Error('REDIS_URL must name a Redis server; the label-read suite fails closed');
  }
  const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}`);
  return createRedisStore({
    config: { REDIS_URL: new SecretValue(outcome.value) },
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    }),
  });
}

/** Every table of the database with its row count, whoever owns it. */
async function everyRow(api: IdentityApi): Promise<Record<string, number>> {
  const tables = await api.admin.rows<{ name: string }>(
    "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1",
  );
  const out: Record<string, number> = {};
  for (const { name } of tables) {
    // the names come from the catalog, never from input
    const [row] = await api.admin.rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${name}`);
    out[name] = Number(row?.n);
  }
  return out;
}
const changed = (before: Record<string, number>, after: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(after)
      .filter(([name, n]) => n !== before[name])
      .map(([name, n]) => [name, n - (before[name] ?? 0)]),
  );

describe('FIX-DIAG-013: reading an equipment label over HTTP', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const sent: Uint8Array[] = [];
  let answer: () => unknown = () => READING;
  /** Whether the provider says what the call cost. */
  let bills = true;
  const reader = createScriptedLabelReader((photo, _signal, used) => {
    sent.push(photo.bytes);
    if (bills) used({ inputUnits: 1500, outputUnits: 40, costMicroUsd: 1700 });
    return answer();
  });
  const evidence = createMemoryObjectStore();
  let redis: RedisStore | undefined;
  /** The real limiter over Redis; a test that is not about the limit starts a fresh window. */
  let window = 0;
  let world: SupplyWorld;
  let company: Company;
  let colleague: Person;
  let otherCompany: Company;
  let owner: { principal: Principal; userId: string };
  /** A stranger with a home of their own, and a reviewer. */
  const outsiders: Principal[] = [];
  let propertyId = '';
  let workOrderId = '';
  let assignmentId = '';

  /** Whose day each read was counted for, and what the count answers. */
  const counted: unknown[] = [];
  let ofTheDay: 'ALLOWED' | 'LIMIT_PERSON' | 'LIMIT_HOME' = 'ALLOWED';

  const composition: LabelReadingComposition = {
    reader,
    maxPhotoBytes: MAX_PHOTO_BYTES,
    maxPhotoPixels: 2000,
    maxPhotoSidePixels: 2000,
    timeoutMs: READER_LIMIT_MS,
    syntheticWorkOrderReads: true,
    maxReadsAtOnce: AT_ONCE,
    callCostCeilingMicroUsd: 5000,
    monthlySpendLimitMicroUsd: 1_000_000,
    ...ROOM_FOR_THE_DAY,
    dayAllowance: {
      take: (who) => {
        counted.push(who);
        return Promise.resolve(ofTheDay);
      },
    },
    runsAs: LABEL_RUNS_AS,
  };

  beforeAll(async () => {
    const store = redisStore();
    redis = store;
    await store.ping();
    const limiters = new Map<number, RateLimiter>();
    const limiter = (): RateLimiter => {
      const bucket = `${LABEL_READ_BUCKET}-${RUN}-${String(window)}`;
      const existing = limiters.get(window);
      if (existing !== undefined) return existing;
      const made = createRateLimiter({
        store,
        environment: 'development',
        rules: { [bucket]: { limit: LIMIT, windowMs: 60_000 } },
      });
      limiters.set(window, made);
      return made;
    };
    api = await startIdentityApi({
      requestTimeoutMs: DEADLINE_MS,
      labelReading: composition,
      rateLimiter: {
        buckets: [LABEL_READ_BUCKET],
        hit: (_bucket, identity) =>
          limiter().hit(`${LABEL_READ_BUCKET}-${RUN}-${String(window)}`, identity),
      },
      serviceExecution: {
        objectStore: evidence,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 1000 },
        portsOnDecisionPool: true,
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    otherCompany = await world.company();
    colleague = await world.member(company.id, 'technician');
    const technicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, company.tech, company.id],
      [randomUUID(), colleague, company.id],
      [randomUUID(), otherCompany.tech, otherCompany.id],
    ] as const) {
      await world.sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    const fixtures = await setUpDiagnosisActors(a());
    for (const kind of ['stranger', 'reviewer'] as const) {
      const { principal } = fixtures.actors[kind];
      if (principal === undefined) throw new Error(`no ${kind}`);
      outsiders.push(principal);
    }
    const home = await homeowner(a());
    owner = home;
    const created = await createPropertyCall(a(), home.principal, home.householdId);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, home.householdId);

    const requestId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    const candidateId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    assignmentId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await world.sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + interval '1 day', now() + interval '26 hours', now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId],
    );
    const made = await a().call({
      operationId: 'createWorkOrder',
      method: 'POST',
      path: '/api/v1/manage/work-orders',
      principal: world.reviewer.principal,
      body: { assignment_id: assignmentId },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    workOrderId = (made.data.work_order as { id: string }).id;
    await activateLabelRollout(a().database);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
    await redis?.close();
  });
  beforeEach(() => {
    window += 1;
    answer = () => READING;
    bills = true;
    sent.length = 0;
    counted.length = 0;
    ofTheDay = 'ALLOWED';
    a().diagnosis.consent.fail(undefined);
    a().diagnosis.consent.grant(owner.userId);
  });

  const homePath = () => `/api/v1/properties/${propertyId}/equipment-label-reads`;
  const jobPath = () => `/api/v1/technician/work-orders/${workOrderId}/equipment-label-reads`;
  const readHome = (
    principal: Principal = owner.principal,
    over: { photo?: string; key?: string; path?: string } = {},
  ): Promise<CallResult> =>
    a().call({
      operationId: 'readEquipmentLabel',
      method: 'POST',
      path: over.path ?? homePath(),
      principal,
      ...(over.key === undefined ? {} : { key: over.key }),
      body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: over.photo ?? PHOTO },
    });
  const readJob = (who: Person = company.tech, path = jobPath()): Promise<CallResult> =>
    a().call({
      operationId: 'readEquipmentLabelAsTechnician',
      method: 'POST',
      path,
      principal: who.principal,
      body: { purpose: 'WORK_ORDER_EQUIPMENT', photo_base64: PHOTO },
    });
  const outcome = (got: CallResult) => [got.status, got.code];
  const noObjects = () => {
    const { store } = a().diagnosis;
    return [...store.issued(), ...store.deleted(), ...evidence.issued(), ...evidence.deleted()];
  };

  test('AC: a read writes one audit row and what it cost, keeps no key and no object, and shows no value anywhere', async () => {
    const calls = [
      ['property', () => propertyId, 'HOMEOWNER_EQUIPMENT', owner.userId, () => readHome()],
      [
        'work_order',
        () => workOrderId,
        'WORK_ORDER_EQUIPMENT',
        company.tech.userId,
        () => readJob(),
      ],
    ] as const;
    for (const [type, id, purpose, actorId, read] of calls) {
      for (const [scripted, result] of [
        [() => READING, 'READ'],
        [() => ({ make: null, model: null, serialNumber: null }), 'COULD_NOT_READ'],
        [
          () => {
            throw new Error(SERIAL);
          },
          'FAILED_PROVIDER',
        ],
      ] as const) {
        answer = scripted;
        a().sink.clear();
        const before = await everyRow(a());
        const got = await read();
        expect(changed(before, await everyRow(a())), `${type} ${result}`).toEqual({
          'platform.audit_events': 1,
          // the call, before the photo is sent, and what the provider said it cost
          'diagnosis.label_read_calls': 1,
          'diagnosis.ai_provider_calls': 1,
        });
        expect(got.status, JSON.stringify(got.body)).toBe(result === 'FAILED_PROVIDER' ? 502 : 200);
        if (result === 'READ') {
          expect(got.data).toEqual({
            outcome: 'READ',
            make: READING.make,
            model: READING.model,
            serial_number: READING.serialNumber,
          });
        }
        const [row] = await a().admin.rows<Record<string, unknown>>(
          'SELECT * FROM platform.audit_events ORDER BY occurred_at DESC LIMIT 1',
        );
        expect(row).toMatchObject({
          action: 'equipment-label.read',
          resource_type: type,
          resource_id: id(),
          actor_id: actorId,
        });
        const money = await a().admin.rows(
          `SELECT to_jsonb(s) AS sent, to_jsonb(c) AS answered FROM diagnosis.label_read_calls s
             JOIN diagnosis.ai_provider_calls c USING (id) ORDER BY s.started_at DESC LIMIT 1`,
        );
        expect(money).toMatchObject([
          {
            sent: { cost_ceiling_micro_usd: 5000 },
            answered: { purpose: 'LABEL_READING', cost_micro_usd: 1700 },
          },
        ]);
        // the cost names nobody and no home
        for (const who of [propertyId, workOrderId, owner.userId, company.tech.userId]) {
          expect(JSON.stringify(money)).not.toContain(who);
        }
        const kept = JSON.stringify([row, money, a().sink.records]);
        expect(kept).toContain(purpose);
        expect(kept).toContain(result);
        for (const secret of ['CANARY', PLACE, PHOTO]) expect(kept).not.toContain(secret);
      }
    }
    expect(noObjects()).toEqual([]);
  });

  test("a read counts for the one who asks and for the home the label is in, a technician's too", async () => {
    expect((await readHome()).status).toBe(200);
    expect((await readJob()).status).toBe(200);
    expect(counted).toEqual([
      { userId: owner.userId, propertyId },
      { userId: company.tech.userId, propertyId },
    ]);
  });

  test.each(['LIMIT_PERSON', 'LIMIT_HOME'] as const)(
    'a full day (%s) refuses both purposes unsent, writes nothing, and says to type it',
    async (full) => {
      ofTheDay = full;
      const before = await everyRow(a());
      for (const got of [await readHome(), await readJob()]) {
        expect(outcome(got)).toEqual([429, 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED']);
        const said = JSON.stringify(got.body);
        expect(said).toContain('Type the details, or try again in a day.');
        expect(said).not.toContain(full); // whose day it is stays with us
      }
      expect(changed(before, await everyRow(a()))).toEqual({});
      expect(sent).toHaveLength(0);
      expect(JSON.stringify(a().sink.records)).not.toContain(PHOTO);
    },
  );

  test("the phone's position is gone before the reader sees the photo", async () => {
    expect((await readHome()).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect([...(sent[0] ?? [])]).toEqual([0xff, 0xd8, ...PICTURE]);
  });

  test('only the household may read its own, and only the assigned technician the work order: everyone else is refused, unread and unrecorded', async () => {
    const before = await everyRow(a());
    for (const who of [...outsiders, company.tech.principal]) {
      expect(outcome(await readHome(who))).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect(outcome(await readHome())).toEqual([200, undefined]);
    const signedOut = await a().call({
      operationId: 'readEquipmentLabel',
      method: 'POST',
      path: homePath(),
      body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: PHOTO },
    });
    expect(outcome(signedOut)).toEqual([401, 'AUTH_REQUIRED']);
    for (const who of [
      colleague, // the same company, not this work order
      company.admin,
      otherCompany.tech,
      { principal: owner.principal, userId: owner.userId },
    ]) {
      expect(outcome(await readJob(who))).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    const unknown = `/api/v1/technician/work-orders/${randomUUID()}/equipment-label-reads`;
    expect(outcome(await readJob(company.tech, unknown))).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(sent).toHaveLength(1);
    expect(changed(before, await everyRow(a()))).toEqual({
      'platform.audit_events': 1,
      'diagnosis.label_read_calls': 1,
      'diagnosis.ai_provider_calls': 1,
    });
  });

  test("a technician's read needs the homeowner's consent, not their own", async () => {
    a().diagnosis.consent.withdraw(owner.userId);
    a().diagnosis.consent.grant(company.tech.userId); // their own consent is not the homeowner's
    expect(outcome(await readJob())).toEqual([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']);
    a().diagnosis.consent.grant(owner.userId);
    expect((await readJob()).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  test('no consent, or a consent that cannot be read, refuses before the photo is received', async () => {
    a().diagnosis.consent.withdraw(owner.userId);
    // the headers promise a photo that is never sent: an answer proves the body was not waited for
    const refused = (principal: Principal) =>
      new Promise<number | undefined>((resolve, reject) => {
        const request = httpRequest(`${a().base}${homePath()}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${principal.token}`,
            'content-type': 'application/json',
            'content-length': '30000',
            'idempotency-key': randomUUID(),
          },
        });
        request.on('response', (response) => {
          resolve(response.statusCode);
          request.destroy();
        });
        request.on('error', reject);
        request.flushHeaders();
      });
    const startedAt = performance.now();
    expect(await refused(owner.principal)).toBe(403);
    for (const outsider of outsiders) expect(await refused(outsider)).toBe(403);
    a().diagnosis.consent.fail(new Error('consent down'));
    expect(await refused(owner.principal)).toBe(503);
    expect(performance.now() - startedAt).toBeLessThan(DEADLINE_MS);
    expect(outcome(await readHome())).toEqual([503, 'DIAGNOSIS_LABEL_CHECK_UNAVAILABLE']);
    expect(sent).toHaveLength(0);
  });

  test('consent withdrawn while the photo is on its way: the photo is not read', async () => {
    const body = JSON.stringify({ purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: PHOTO });
    const readsBefore = a().diagnosis.consent.reads;
    const status = new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(`${a().base}${homePath()}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${owner.principal.token}`,
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
          'idempotency-key': randomUUID(),
        },
      });
      request.on('response', (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
      request.flushHeaders();
      void (async () => {
        await expect.poll(() => a().diagnosis.consent.reads, SLOW).toBe(readsBefore + 1);
        a().diagnosis.consent.withdraw(owner.userId);
        request.end(body);
      })().catch((error: unknown) => {
        request.destroy();
        reject(error instanceof Error ? error : new Error('the photo was not sent'));
      });
    });
    expect(await status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  test('its own size limit: over the general body limit is read, over the photo limit is refused unread', async () => {
    const photo = (bytes: number) => jpeg(...new Uint8Array(bytes)).toString('base64');
    expect((await readHome(owner.principal, { photo: photo(20_000) })).status).toBe(200);
    expect(outcome(await readHome(owner.principal, { photo: photo(MAX_PHOTO_BYTES + 1) }))).toEqual(
      [422, 'DIAGNOSIS_LABEL_PHOTO_REFUSED'],
    );
    expect(
      outcome(await readHome(owner.principal, { photo: photo(MAX_PHOTO_BYTES + 3000) })),
    ).toEqual([400, 'API_BODY_TOO_LARGE']);
    expect(sent).toHaveLength(1);
  });

  test('a body that is not JSON, is empty or never arrives is answered, unread, and the key is given back', async () => {
    const key = randomUUID();
    const send = (body: string | undefined, length = body?.length ?? 5) =>
      new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
        const request = httpRequest(`${a().base}${homePath()}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${owner.principal.token}`,
            'content-type': 'application/json',
            'content-length': String(length),
            'idempotency-key': key,
          },
        });
        request.on('response', (response) => {
          let text = '';
          response.on('data', (chunk: Buffer) => (text += chunk.toString()));
          response.on('end', () => {
            request.destroy();
            resolve({ status: response.statusCode, text });
          });
        });
        request.on('error', reject);
        if (body === undefined) request.flushHeaders();
        else request.end(body);
      });
    for (const [body, status, code] of [
      ['{"purpose":', 400, 'API_BODY_INVALID_JSON'],
      ['     ', 400, 'API_BODY_INVALID_JSON'],
      ['{}', 400, 'DIAGNOSIS_REQUEST_INVALID'],
      [undefined, 503, 'API_REQUEST_TIMEOUT'],
    ] as const) {
      const got = await send(body);
      expect([got.status, got.text], got.text).toEqual([status, expect.stringContaining(code)]);
    }
    expect(sent).toHaveLength(0);
    expect((await readHome(owner.principal, { key })).status).toBe(200);
  });

  test('O-3: the key refuses a second read while the first runs; a repeat afterwards is a new read', async () => {
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    answer = () => gate.then(() => READING);
    const key = randomUUID();
    const first = readHome(owner.principal, { key });
    await expect.poll(() => sent.length, SLOW).toBe(1);
    expect(outcome(await readHome(owner.principal, { key }))).toEqual([
      409,
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
    ]);
    open();
    expect((await first).status).toBe(200);
    const repeat = await readHome(owner.principal, { key });
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get('idempotency-replayed')).toBeNull();
    expect(sent).toHaveLength(2);
    const kept = await a().admin.rows(
      "SELECT 1 FROM platform.idempotency_records WHERE operation LIKE '%readEquipmentLabel%'",
    );
    expect(kept).toEqual([]);
  });

  test('the limit counts both purposes per caller, refused attempts included, and the reader is never called past it', async () => {
    for (let i = 0; i < LIMIT; i += 1) expect((await readHome()).status).toBe(200);
    const over = await readHome();
    expect(outcome(over)).toEqual([429, 'RATE_LIMITED']);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(outcome(await readJob({ principal: owner.principal, userId: owner.userId }))).toEqual([
      429,
      'RATE_LIMITED',
    ]);
    expect((await readJob()).status).toBe(200); // another caller
    expect(sent).toHaveLength(LIMIT + 1);
  });

  describe('one press never pays for a second read (review of #725)', () => {
    /** Runs `during` while the audit row of a label read does `body` first (`RAISE`, a wait). */
    const withAudit = async (body: string, during: () => Promise<void>) => {
      await world.sql(
        `CREATE FUNCTION platform.label_audit_slow() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN ${body}; RETURN NEW; END $$`,
      );
      await world.sql(
        `CREATE TRIGGER label_audit_slow BEFORE INSERT ON platform.audit_events FOR EACH ROW
           WHEN (NEW.action = 'equipment-label.read') EXECUTE FUNCTION platform.label_audit_slow()`,
      );
      try {
        await during();
      } finally {
        await world.sql('DROP TRIGGER label_audit_slow ON platform.audit_events');
        await world.sql('DROP FUNCTION platform.label_audit_slow()');
      }
    };
    /** One press in an app: the shared client's own runner, with its default three attempts. */
    const press = (baseUrl = a().base) =>
      runCommand(
        (intent) =>
          createApiClient({
            baseUrl,
            client: { app: 'homeowner-web', version: 'test', buildId: 'test' },
            credential: () => owner.principal.token,
          }).call('readEquipmentLabel', {
            params: { propertyId },
            body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: PHOTO },
            idempotencyKey: intent.idempotencyKey,
          }),
        { sleep: () => Promise.resolve() },
      );
    const FAILED = {
      ok: false,
      failure: { kind: 'api', status: 502, code: 'DIAGNOSIS_LABEL_READ_FAILED', retryable: false },
    };

    test('the audit row cannot be written: no value, one reader call', async () => {
      await withAudit("RAISE EXCEPTION 'audit down'", async () => {
        const got = await press();
        expect(got).toMatchObject(FAILED);
        expect(JSON.stringify(got)).not.toContain('CANARY');
      });
      expect(sent).toHaveLength(1);
    });

    test('the request deadline passes after the reader answered: one reader call', async () => {
      await withAudit(`PERFORM pg_sleep(${String(DEADLINE_MS / 1000 + 1)})`, async () => {
        expect(await press()).toMatchObject(FAILED);
      });
      expect(sent).toHaveLength(1);
    });

    test('the request deadline passes while the reader runs: one reader call', async () => {
      // the second check waits just long enough for the reader's own limit to end after the deadline;
      // the rest of the deadline, 7.5 s, is room for the other checks on a slow machine
      const wait = DEADLINE_MS - READER_LIMIT_MS + 500;
      const before = await everyRow(a());
      const { consent } = a().diagnosis;
      const read = consent.readMediaConsent.bind(consent);
      let checks = 0;
      const slow = vi.spyOn(consent, 'readMediaConsent').mockImplementation(async (userId) => {
        checks += 1;
        if (checks === 2) await new Promise((resolve) => setTimeout(resolve, wait));
        return read(userId);
      });
      answer = () => new Promise(() => undefined);
      try {
        const got = await press();
        expect(got).toMatchObject(FAILED);
        // the reader's own limit says so in its answer: here the deadline ended the request, not it
        expect(JSON.stringify(got)).not.toContain('TIMEOUT');
      } finally {
        slow.mockRestore();
      }
      expect(sent).toHaveLength(1);
      // the app has its answer at the deadline, the read writes its rows after that: this test ends
      // when they are there, or the next one counts them as its own
      await expect
        .poll(async () => changed(before, await everyRow(a())), SLOW)
        .toEqual({
          'platform.audit_events': 1,
          'diagnosis.label_read_calls': 1,
          'diagnosis.ai_provider_calls': 1,
        });
    });

    test('the connection drops after the photo is sent: one reader call, and the call is counted', async () => {
      const before = await everyRow(a());
      const release = Promise.withResolvers<undefined>();
      answer = () => release.promise.then(() => READING);
      const base = new URL(a().base);
      // a proxy that hangs up once the reader has the photo
      const proxy = createServer((from) => {
        const to = connect(Number(base.port), base.hostname);
        from.pipe(to);
        to.on('error', () => from.destroy());
        from.on('error', () => to.destroy());
        void expect
          .poll(() => sent.length, SLOW)
          .toBe(1)
          .finally(() => {
            from.destroy();
            release.resolve(undefined);
          });
      });
      await new Promise<void>((listening) => proxy.listen(0, '127.0.0.1', listening));
      const { port } = proxy.address() as { port: number };
      try {
        expect(await press(`http://127.0.0.1:${String(port)}`)).toMatchObject({
          ok: false,
          failure: { kind: 'network', singleAttempt: true },
        });
      } finally {
        await new Promise((closed) => proxy.close(closed));
      }
      expect(sent).toHaveLength(1);
      await expect
        .poll(async () => changed(before, await everyRow(a())), SLOW)
        .toMatchObject({ 'diagnosis.label_read_calls': 1, 'platform.audit_events': 1 });
    });

    test('the reader fails: one reader call', async () => {
      answer = () => {
        throw new Error('down');
      };
      expect(await press()).toMatchObject(FAILED);
      expect(sent).toHaveLength(1);
    });

    test('a refusal before the reader is not repeated either: the contract says once, whatever the app asks', async () => {
      a().diagnosis.consent.fail(new Error('consent down'));
      const readsBefore = a().diagnosis.consent.reads;
      expect(await press()).toMatchObject({ ok: false, failure: { status: 503 } });
      expect(a().diagnosis.consent.reads - readsBefore).toBe(1);
      expect(sent).toHaveLength(0);
    });
  });

  test('a time-out, or an answer with no cost, is not repeated and counts at the most it can cost', async () => {
    const cost = async () => {
      const month = new Date().toISOString().slice(0, 7);
      const { queries } = a().diagnosis.application;
      const got = await queries.getAiCost({ month });
      return [got.unanswered_calls, got.label_reading_cost_micro_usd] as const;
    };
    bills = false;
    for (const [scripted, reason] of [
      [() => new Promise(() => undefined), 'TIMEOUT'],
      [() => ({ make: 'cut' }), 'MALFORMED'],
    ] as const) {
      answer = scripted;
      const [calls, spent] = await cost();
      const got = await readHome();
      expect([got.status, got.code]).toEqual([502, 'DIAGNOSIS_LABEL_READ_FAILED']);
      expect(JSON.stringify(got.body)).toContain(reason);
      expect(await cost()).toEqual([calls + 1, spent + 5000]);
    }
    expect(sent).toHaveLength(2);
  });

  test('what a paid read cost is saved although its table is held for longer than the limit, and nobody pays twice (G-COM-005-62)', async () => {
    let over: (() => Promise<void>) | undefined;
    answer = async () => {
      over = await holdLockFor(
        a().database,
        LOCK_WAIT_MS.API + 600,
        'LOCK TABLE diagnosis.ai_provider_calls IN SHARE MODE',
      );
      return READING;
    };
    const before = await everyRow(a());
    const got = await readHome();
    await over?.();
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(sent).toHaveLength(1);
    expect(changed(before, await everyRow(a()))).toEqual({
      'platform.audit_events': 1,
      'diagnosis.label_read_calls': 1,
      'diagnosis.ai_provider_calls': 1,
    });
  });

  test('only so many reads hold a photo at once, both purposes together; the next is refused before its photo is received', async () => {
    const release = Promise.withResolvers<undefined>();
    answer = () => release.promise.then(() => READING);
    const running = [readHome(), readJob()];
    await expect.poll(() => sent.length, SLOW).toBe(AT_ONCE);
    expect(outcome(await readHome())).toEqual([503, 'DIAGNOSIS_LABEL_CHECK_UNAVAILABLE']);
    expect(sent).toHaveLength(AT_ONCE);
    release.resolve(undefined);
    for (const read of running) expect((await read).status).toBe(200);
    expect((await readHome()).status).toBe(200);
    expect(sent).toHaveLength(AT_ONCE + 1);
  });

  test('with no active rollout for label reading, or another one, a read is "not available"', async () => {
    const set = (statement: string) =>
      a().database.transaction(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(statement);
      });
    for (const [off, on] of [
      [
        "UPDATE diagnosis.ai_rollouts SET purpose = 'DIAGNOSIS' WHERE purpose = 'LABEL_READING'",
        "UPDATE diagnosis.ai_rollouts SET purpose = 'LABEL_READING' WHERE evidence_reference = 'EVAL-SEED'",
      ],
      [
        "UPDATE diagnosis.prompt_versions SET content_checksum = repeat('d', 64) WHERE prompt_key = 'label-prompt'",
        "UPDATE diagnosis.prompt_versions SET content_checksum = repeat('c', 64) WHERE prompt_key = 'label-prompt'",
      ],
    ] as const) {
      await set(off);
      try {
        const before = await everyRow(a());
        expect(outcome(await readHome())).toEqual([503, 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE']);
        expect(changed(before, await everyRow(a()))).toEqual({});
      } finally {
        await set(on);
      }
      expect((await readHome()).status).toBe(200);
    }
    expect(sent).toHaveLength(2);
  });

  // the last of this group: an ended assignment is not reopened
  test('a technician whose assignment has ended is refused', async () => {
    expect((await readJob()).status).toBe(200);
    await world.sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
      [assignmentId],
    );
    expect(outcome(await readJob())).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(sent).toHaveLength(1);
  });
});

describe('FIX-DIAG-013: with no reader composed, as every deployable', () => {
  test('a read answers "not available" and writes nothing', async () => {
    const api = await startIdentityApi({});
    try {
      const fixtures = await setUpDiagnosisActors(api);
      const owner = fixtures.actors.owner;
      if (owner.principal === undefined || owner.userId === undefined) throw new Error('no owner');
      api.diagnosis.consent.grant(owner.userId);
      const before = await everyRow(api);
      const got = await api.call({
        operationId: 'readEquipmentLabel',
        method: 'POST',
        path: `/api/v1/properties/${fixtures.propertyId}/equipment-label-reads`,
        principal: owner.principal,
        body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: PHOTO },
      });
      expect([got.status, got.code]).toEqual([503, 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE']);
      expect(changed(before, await everyRow(api))).toEqual({});
    } finally {
      await api.close();
    }
  }, 60_000);
});

const MONTH_FULL = [503, 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE'] as const;
const DAY_FULL = [429, 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED'] as const;

describe('FIX-DIAG-013: the last read there is room for', () => {
  test.each([
    ["the month's money", { monthlySpendLimitMicroUsd: 1000 }, MONTH_FULL],
    ["the day's money", { dailySpendLimitMicroUsd: 1000 }, DAY_FULL],
    ["the day's reads of the whole environment", { dailyReadLimit: 1 }, DAY_FULL],
  ] as const)(
    '%s: two reads at the same moment, one is recorded, and no more is sent',
    async (_name, limits, full) => {
      let photosSent = 0;
      const api = await startIdentityApi({
        requestTimeoutMs: 60_000,
        rateLimiter: {
          buckets: [LABEL_READ_BUCKET],
          hit: () => Promise.resolve({ outcome: 'allowed' }),
        },
        labelReading: {
          reader: createScriptedLabelReader((_photo, _signal, used) => {
            photosSent += 1;
            used({ inputUnits: 1, outputUnits: 1, costMicroUsd: 600 });
            return READING;
          }),
          maxPhotoBytes: MAX_PHOTO_BYTES,
          maxPhotoPixels: 2000,
          maxPhotoSidePixels: 2000,
          timeoutMs: 2000,
          maxReadsAtOnce: 4,
          callCostCeilingMicroUsd: 600,
          monthlySpendLimitMicroUsd: 1_000_000,
          ...ROOM_FOR_THE_DAY,
          ...limits,
          runsAs: LABEL_RUNS_AS,
        },
      });
      try {
        api.authorizer.useReal();
        await activateLabelRollout(api.database);
        const owner = await homeowner(api);
        const created = await createPropertyCall(api, owner.principal, owner.householdId);
        const propertyId = String(created.data.property_id);
        await grantHousehold(api, propertyId, owner.householdId);
        api.diagnosis.consent.grant(owner.userId);
        const read = () =>
          api.call({
            operationId: 'readEquipmentLabel',
            method: 'POST',
            path: `/api/v1/properties/${propertyId}/equipment-label-reads`,
            principal: owner.principal,
            body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: PHOTO },
          });
        const locks = async (which: string) => {
          const [row] = await api.admin.rows<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_locks
            WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND pid <> pg_backend_pid() AND ${which}`,
          );
          return row?.n;
        };
        let both: Promise<CallResult[]> = Promise.resolve([]);
        await api.database.transaction(async (tx) => {
          // no row can be written while this is held: without the reads' own lock both reads have
          // looked at the money by the time it is let go, and both have found room
          await tx.query('LOCK TABLE diagnosis.label_read_calls IN SHARE MODE');
          both = Promise.all([read(), read()]);
          await expect.poll(() => locks('NOT granted'), { timeout: 45_000 }).toBe(2);
        });
        const answers = await both;
        // a read that waited too long has already answered 503 while its transaction still runs, so
        // the count is taken when nothing holds a lock; it is the same however slow the machine is
        await expect.poll(() => locks('true'), { timeout: 45_000 }).toBe(0);
        const [row] = await api.admin.rows<{ n: number }>(
          'SELECT count(*)::int AS n FROM diagnosis.label_read_calls',
        );
        expect(row?.n).toBe(1);
        expect(photosSent).toBeLessThanOrEqual(1);
        expect(answers.filter(({ status }) => status === 200)).toHaveLength(photosSent);
        // the one that is not read is refused for the limit, or because it waited too long for the lock
        const others = answers.filter(({ status }) => status !== 200).map(({ code }) => code);
        expect(others.length).toBeGreaterThan(0);
        for (const code of others) {
          expect([full[1], 'DIAGNOSIS_LABEL_CHECK_UNAVAILABLE']).toContain(code);
        }
        // and the next one is told which it is, before anything is sent
        const next = await read();
        expect([next.status, next.code]).toEqual(full);
        expect(photosSent).toBeLessThanOrEqual(1);
      } finally {
        await api.close();
      }
    },
    180_000,
  );
});
