import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  REQUEST_POOL_SETTINGS,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createKeyring, signDelivery } from '@fixora/platform-integrations';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { readPins } from '@fixora/test-utils/pins';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import { startApi } from './bootstrap.js';
import type * as CommerceComposition from './composition/commerce.js';
import type * as DiagnosisComposition from './composition/diagnosis.js';
import type * as EcosystemComposition from './composition/ecosystem.js';
import type * as CommerceRoutes from './routes/commerce.js';
import type { ListeningAddress } from './http/server.js';

/** What the bootstrap composed Commerce with; the real composition runs unchanged. */
type CommerceDeps = Parameters<(typeof CommerceComposition)['composeCommerceApplication']>[0];
const composedWith = vi.hoisted(() => ({
  commerce: [] as unknown[],
  commerceRoutes: [] as unknown[],
  ecosystem: [] as unknown[],
}));
vi.mock('./composition/commerce.js', async (original) => {
  const real = await original<typeof CommerceComposition>();
  return {
    ...real,
    composeCommerceApplication: (deps: CommerceDeps) => {
      composedWith.commerce.push(deps);
      return real.composeCommerceApplication(deps);
    },
  };
});

/**
 * A Production start is refused while Diagnosis has no released values (its own tests prove that).
 * For the one test that starts as `production` Diagnosis alone is composed as on Staging, so the
 * start goes on to the line under test. Every other environment passes unchanged.
 */
vi.mock('./composition/diagnosis.js', async (original) => {
  const real = await original<typeof DiagnosisComposition>();
  return {
    ...real,
    composeDiagnosis: (deps: Parameters<typeof real.composeDiagnosis>[0]) =>
      real.composeDiagnosis(
        deps.environment === 'production' ? { ...deps, environment: 'staging' } : deps,
      ),
  };
});

/** What the bootstrap handed to the payment routes; the real routes are built unchanged. */
type CommerceRoutesOptions = CommerceRoutes.CommerceRoutesOptions;
vi.mock('./routes/commerce.js', async (original) => {
  const real = await original<typeof CommerceRoutes>();
  return {
    ...real,
    commerceRoutes: (options: CommerceRoutesOptions | undefined) => {
      composedWith.commerceRoutes.push(options);
      return real.commerceRoutes(options);
    },
  };
});

/** The Ecosystem application the bootstrap composed; the real composition runs unchanged. */
type EcosystemApplication = ReturnType<(typeof EcosystemComposition)['composeEcosystem']>;
vi.mock('./composition/ecosystem.js', async (original) => {
  const real = await original<typeof EcosystemComposition>();
  return {
    ...real,
    composeEcosystem: (deps: Parameters<typeof real.composeEcosystem>[0]) => {
      const application = real.composeEcosystem(deps);
      composedWith.ecosystem.push(application);
      return application;
    },
  };
});

/**
 * The API smoke test (FIX-API-001, decision D9): the real bootstrap against the PostgreSQL named by
 * `DATABASE_URL` (the dedicated test database, under the shared marker guard, with the fourteen
 * schemas provisioned so the baseline assertion passes and, since FIX-DEP-007 D4, the bundled
 * migration set applied through the package runner so the migration gate passes) on an ephemeral port; the root route, an
 * unknown route and a credentialed request are probed end to end; the abort signal stops it and
 * everything closes. Fails closed without the variable.
 */
function required(name: 'DATABASE_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the fixora-api smoke test fails closed without it`);
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return raw;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const json = (response: Response): Promise<unknown> => response.json();
/** A loopback http origin, allowed only because APP_ENV is development (FIX-SEC-002 D8). */
const BROWSER_ORIGIN = 'http://localhost:3000';
const source = (version: string): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: version,
  DATABASE_URL: required('DATABASE_URL'),
  PORT: '0',
  API_BODY_LIMIT_BYTES: '65536',
  API_REQUEST_TIMEOUT_MS: '5000',
  API_HEALTH_CHECK_TIMEOUT_MS: '2000',
  API_CORS_ALLOWED_ORIGINS: BROWSER_ORIGIN,
});

/** Hides the migration ledger for `body`, so the gate sees no ledger at all, and restores it. */
async function withoutLedger(admin: DatabaseTestAdmin, body: () => Promise<void>): Promise<void> {
  await admin.rows('ALTER TABLE platform.schema_versions RENAME TO schema_versions_gate_probe');
  try {
    await body();
  } finally {
    await admin.rows('ALTER TABLE platform.schema_versions_gate_probe RENAME TO schema_versions');
  }
}

describe('fixora-api bootstrap against the real database', () => {
  const sink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      // FIX-DEP-007 D4: the bundled set through the package runner, so the migration gate passes
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('starts on an ephemeral port, answers the root, an unknown route and a credentialed request, stops on the signal and closes everything', async () => {
    const controller = new AbortController();
    let bound: ListeningAddress | undefined;
    let listening: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      listening = resolve;
    });
    const run = startApi({
      source: source('smoke-1'),
      signal: controller.signal,
      sink,
      onListening: (address) => {
        bound = address;
        listening();
      },
    });
    let base: string | undefined;
    try {
      await Promise.race([ready, run]);
      expect(bound).toBeDefined();
      expect(bound?.port).toBeGreaterThan(0);
      base = `http://127.0.0.1:${String(bound?.port ?? 0)}`;

      const root = await fetch(`${base}/api/v1`, {
        headers: { 'x-correlation-id': 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC' },
      });
      expect(root.status).toBe(200);
      expect(root.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(root.headers.get('x-correlation-id')).toBe('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
      expect(root.headers.get('x-request-id')).toMatch(UUID);
      expect(await json(root)).toEqual({
        data: { service_name: 'fixora-api', api_version: 'v1' },
        meta: {
          request_id: root.headers.get('x-request-id'),
          correlation_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        },
      });

      // FIX-SEC-002: the configured origin is answered cross-origin, from the real configuration
      const preflight = await fetch(`${base}/api/v1`, {
        method: 'OPTIONS',
        headers: {
          origin: BROWSER_ORIGIN,
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization',
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(BROWSER_ORIGIN);
      const crossOrigin = await fetch(`${base}/api/v1`, { headers: { origin: BROWSER_ORIGIN } });
      expect(crossOrigin.status).toBe(200);
      expect(crossOrigin.headers.get('access-control-allow-origin')).toBe(BROWSER_ORIGIN);

      const missing = await fetch(`${base}/api/v1/nothing/here`);
      expect(missing.status).toBe(404);
      expect(await json(missing)).toMatchObject({
        error: { code: 'API_ROUTE_NOT_FOUND', retryable: false },
        meta: { request_id: missing.headers.get('x-request-id') },
      });

      const credentialed = await fetch(`${base}/api/v1`, {
        headers: { authorization: 'Bearer smoke-token-that-no-provider-can-verify' },
      });
      expect(credentialed.status).toBe(503);
      expect(await json(credentialed)).toMatchObject({
        error: { code: 'AUTH_PROVIDER_UNAVAILABLE', retryable: true },
      });

      // FIX-ID-002: the identity routes are mounted and, with the unselected provider, refuse an
      // anonymous caller before the Customer & Identity authoriser (FIX-ID-005) is consulted
      const me = await fetch(`${base}/api/v1/me`);
      expect(me.status).toBe(401);
      expect(await json(me)).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });

      // FIX-OBS-001: alive, and ready against the real database and its approved schemas
      expect((await fetch(`${base}/health/live`)).status).toBe(200);
      const readiness = await fetch(`${base}/health/ready`);
      expect(readiness.status).toBe(200);
      expect(await json(readiness)).toMatchObject({
        data: {
          status: 'ready',
          checks: [
            { name: 'database', status: 'pass' },
            { name: 'shutdown', status: 'pass' },
          ],
        },
      });
    } finally {
      controller.abort();
      await run;
    }
    await expect(fetch(`${base}/api/v1`)).rejects.toThrow();

    const messages = sink.records.map((record) => record.message);
    expect(
      sink.records.find((record) => record.message === 'fixora-api started: listening'),
    ).toMatchObject({
      // src/pins/routes.txt, less the two Operations streams: this start has no stream settings, so
      // they are not mounted (FIX-OPSW-014 D-2; the test below starts with them)
      routes: readPins(new URL('./pins/routes.txt', import.meta.url)).filter(
        (name) => !['streamOpsCaseEvents', 'streamOpsQueueEvents'].includes(name),
      ).length,
      auth_provider: 'unselected',
      authorizer: 'customer-identity', // FIX-ID-005 AC-01: the domain authoriser, not deny-all
      log_level: 'info',
      port: bound?.port,
      address: expect.stringMatching(/^(::|0\.0\.0\.0)$/) as string, // the deployed start accepts on every address
      cors_allowed_origins: 1,
      declared_policies: 21, // G-FUL-002-1 (Q7a) the unreached homeowner; G-SVC-006-1 the minimum job price; FIX-COM-002 Part 3 the payout release rule; FIX-RISK-009 D-3 the claim outcome list; FIX-RISK-008 D-3 the complaint category list; FIX-COM-002 the fee and refund policies; FIX-RISK-007 D-2 the incident reason list; FIX-FUL-006 the booking blocks; FIX-SVC-002 review M4 the completion evidence policy; FIX-DIAG-002 D-8 safety check; FIX-RISK-013 D-2 technician compliance; FIX-FUL-002 matching, scheduling, eligibility freshness; FIX-DIAG-008 deletion veto window; FIX-VS-003 Part 2b the five onboarding step policies
    });
    // the two successful probes are logged at debug, below this logger's info level (D5)
    expect(messages.filter((message) => message === 'api request')).toHaveLength(6);
    expect(messages.at(-1)).toBe('fixora-api stopped');
    const text = JSON.stringify(sink.records);
    expect(text).not.toContain(required('DATABASE_URL'));
    expect(text).not.toContain('smoke-token-that-no-provider-can-verify');
    expect(text).not.toContain(BROWSER_ORIGIN); // the start line counts origins; no line names one
  });

  test('the Operations streams exist only where the three stream settings are set (FIX-OPSW-014 D-2)', async () => {
    const EVENTS = '/api/v1/manage/ops/queues/11111111-1111-4111-8111-111111111111/events';
    async function statusWith(extra: Record<string, string>, version: string): Promise<number> {
      const controller = new AbortController();
      let listening: (address: ListeningAddress) => void = () => undefined;
      const ready = new Promise<ListeningAddress>((resolve) => {
        listening = resolve;
      });
      const run = startApi({
        source: { ...source(version), ...extra },
        signal: controller.signal,
        sink: createMemorySink(),
        onListening: listening,
      });
      try {
        const bound = await Promise.race([ready, run.then(() => undefined)]);
        if (bound === undefined) throw new Error('the API stopped before listening');
        return (await fetch(`http://127.0.0.1:${String(bound.port)}${EVENTS}`)).status;
      } finally {
        controller.abort();
        await run;
      }
    }
    // without them the API starts as before and the route does not exist
    expect(await statusWith({}, 'streams-off')).toBe(404);
    // with them the route exists and asks for a credential before any byte
    expect(
      await statusWith(
        {
          API_SSE_HEARTBEAT_MS: '1000',
          API_SSE_MAX_LIFETIME_MS: '10000',
          API_SSE_MAX_STREAMS: '2',
        },
        'streams-on',
      ),
    ).toBe(401);
  });

  test('FIX-VS-012 Part 2b: the test receiver answers only while the switch is on, and then only a signed delivery, recorded once', async () => {
    const VALUE = 'vs012-receiver-secret-0123456789abcdef-0123';
    const RECEIVER = '/webhooks/integrations/fixora-test-receiver';
    const markers = () =>
      admin?.rows(
        "SELECT operation FROM platform.idempotency_records WHERE operation LIKE '%integrations.fixora-test-receiver%'",
      );
    // the partner contract, version 1: its own published example, the shape Fixora sends
    const [example] = JSON.parse(
      readFileSync(
        new URL(
          '../../../contracts/schemas/partner-webhooks/partner-webhook.v1.examples.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as unknown[];
    const body = Buffer.from(JSON.stringify(example));
    const signed = (secret: string, deliveryId: string) =>
      signDelivery({
        deliveryId,
        body,
        keyring: createKeyring([{ secret: new SecretValue(secret), activeFrom: new Date(0) }]),
        now: new Date(),
      });
    async function started<T>(
      extra: Record<string, string>,
      work: (post: (headers: Record<string, string>) => Promise<Response>) => Promise<T>,
    ) {
      const logs = createMemorySink();
      const controller = new AbortController();
      let listening: (address: ListeningAddress) => void = () => undefined;
      const ready = new Promise<ListeningAddress>((resolve) => {
        listening = resolve;
      });
      const run = startApi({
        source: { ...source('partner'), ...extra },
        signal: controller.signal,
        sink: logs,
        onListening: listening,
      });
      try {
        const bound = await Promise.race([ready, run.then(() => undefined)]);
        if (bound === undefined) throw new Error('the API stopped before listening');
        const result = await work((headers) =>
          fetch(`http://127.0.0.1:${String(bound.port)}${RECEIVER}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body,
          }),
        );
        return { result, records: logs.records };
      } finally {
        controller.abort();
        await run;
      }
    }
    const codes = async (answer: Response) => [
      answer.status,
      ((await answer.json()) as { error?: { code: string } }).error?.code,
    ];

    // off, unset or written out, and even with the secret set: no route, a signature changes nothing
    for (const extra of [
      {},
      { INTEGRATION_SCRIPTED_PARTNER: 'off', INTEGRATION_SECRET_TEST_RECEIVER: VALUE },
    ]) {
      const off = await started(extra, async (post) => codes(await post(signed(VALUE, 'd-off'))));
      expect(off.result).toEqual([404, 'API_ROUTE_NOT_FOUND']);
      expect(JSON.stringify(off.records)).not.toMatch(/scripted/i);
      const line = off.records.find((r) => r.message === 'fixora-api started: listening');
      const without = sink.records.find((r) => r.message === 'fixora-api started: listening');
      // the start line of an API without the switch (the first test of this file): same fields, same routes
      expect(Object.keys(line ?? {}).sort()).toEqual(Object.keys(without ?? {}).sort());
      expect(line?.routes).toBe(without?.routes);
    }
    expect(await markers()).toEqual([]);

    for (const mode of ['answering', 'down']) {
      const id = `d-${mode}`;
      const on = await started(
        { INTEGRATION_SCRIPTED_PARTNER: mode, INTEGRATION_SECRET_TEST_RECEIVER: VALUE },
        async (post) => {
          expect(await codes(await post({}))).toEqual([401, 'WEBHOOK_SIGNATURE_INVALID']);
          expect(await codes(await post(signed(`${VALUE}-other`, id)))).toEqual([
            401,
            'WEBHOOK_SIGNATURE_INVALID',
          ]);
          const none = await markers();
          const headers = signed(VALUE, id);
          const answers = [await post(headers), await post(headers)];
          return {
            none: none?.length,
            answers: await Promise.all(
              answers.map(async (a) => [a.status, ((await a.json()) as { data: unknown }).data]),
            ),
            after: (await markers())?.length,
          };
        },
      );
      const before = mode === 'answering' ? 0 : 1;
      expect(on.result).toEqual({
        none: before,
        answers: [
          [202, { event_id: id, duplicate: false }],
          [202, { event_id: id, duplicate: true }],
        ],
        after: before + 1,
      });
      expect(on.records.filter((r) => r.message.includes('SCRIPTED PARTNER'))).toMatchObject([
        { level: 'warn', scripted_partner: mode },
      ]);
      expect(JSON.stringify(on.records)).not.toContain(VALUE);
    }
  });

  test("FIX-VS-012 Part 2b: a staff connection test follows the API's own switch: passed while answering, not passed while down", async () => {
    const staff = { type: 'user' as const, userId: randomUUID() };
    const by = () => ({ actor: staff, operationId: randomUUID() });
    const outcomes: unknown[] = [];
    for (const mode of ['answering', 'down']) {
      // a variable's name is registered once, for one integration
      const variable = `INTEGRATION_SECRET_CONNECTION_${mode.toUpperCase()}`;
      const controller = new AbortController();
      let listening: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        listening = resolve;
      });
      const run = startApi({
        source: {
          ...source(`connection-${mode}`),
          INTEGRATION_SCRIPTED_PARTNER: mode,
          INTEGRATION_SECRET_TEST_RECEIVER: 'vs012-receiver-secret-0123456789abcdef-0123',
          [variable]: 'vs012-connection-secret-0123456789abcdef-01',
        },
        signal: controller.signal,
        sink: createMemorySink(),
        onListening: listening,
      });
      try {
        await Promise.race([ready, run]);
        // the application this start composed, with the partner its own switch chose
        const { commands } = composedWith.ecosystem.at(-1) as EcosystemApplication;
        const tx = <T>(work: (t: Transaction) => Promise<T>): Promise<T> => {
          if (database === undefined) throw new Error('not initialised');
          const handle = database;
          return runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
            handle.transaction(work),
          );
        };
        const partner = await tx((t) =>
          commands.createPartner(t, {
            ...by(),
            partnerKey: `connection-${mode}`,
            displayName: 'Scripted Partner',
          }),
        );
        const created = await tx((t) =>
          commands.createIntegration(t, {
            ...by(),
            partnerId: partner.aggregateId,
            adapterKey: 'scripted-partner',
          }),
        );
        const at = (expectedVersion: number) => ({
          ...by(),
          integrationId: created.aggregateId,
          expectedVersion,
        });
        const signed = await tx((t) =>
          commands.rotateIntegrationCredential(t, {
            ...at(created.data.version),
            add: {
              purpose: 'INBOUND_VERIFICATION',
              webhook_endpoint_id: null,
              variable_name: variable,
            },
          }),
        );
        const configured = await tx((t) =>
          commands.configureIntegration(t, at(signed.data.version)),
        );
        const tested = await tx((t) => commands.testIntegration(t, at(configured.data.version)));
        outcomes.push([mode, tested.data.outcome]);
      } finally {
        controller.abort();
        await run;
      }
    }
    expect(outcomes).toEqual([
      ['answering', 'PASSED'],
      ['down', 'AMBIGUOUS'], // a time-out is never a pass
    ]);
  });

  test('G-COM-004-3: the API asks Trust & Risk itself for the open claims of a work order', async () => {
    const [claimed, unclaimed] = [randomUUID(), randomUUID()];
    await admin?.rows(
      "INSERT INTO risk.claims (work_order_id, service_request_id, opened_by_actor_type, opened_by_actor_id, operation_id) VALUES ($1, $2, 'user', $3, $4)",
      [claimed, randomUUID(), randomUUID(), randomUUID()],
    );
    composedWith.commerce.length = 0;
    const controller = new AbortController();
    let listening: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      listening = resolve;
    });
    const run = startApi({
      source: source('claims-1'),
      signal: controller.signal,
      sink,
      onListening: () => {
        listening();
      },
    });
    try {
      await Promise.race([ready, run]);
      expect(composedWith.commerce).toHaveLength(1);
      const { workOrderClaims } = composedWith.commerce[0] as CommerceDeps;
      expect(await workOrderClaims?.openClaimState(claimed)).toBe('OPEN');
      expect(await workOrderClaims?.openClaimState(unclaimed)).toBe('NONE');
    } finally {
      controller.abort();
      await run;
    }
  });

  test.each([
    ['development', true],
    ['staging', true],
    ['production', false],
  ] as const)(
    'FIX-COM-005 (TM-A-52): started as %s, the API tells the payment routes that one person may decide: %s',
    async (environment, allowed) => {
      composedWith.commerceRoutes.length = 0;
      const controller = new AbortController();
      let listening: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        listening = resolve;
      });
      const run = startApi({
        source: {
          ...source(`one-person-${environment}`),
          APP_ENV: environment,
          ...(environment === 'development'
            ? {}
            : { API_CORS_ALLOWED_ORIGINS: 'https://app.example.test' }),
        },
        signal: controller.signal,
        sink,
        onListening: () => {
          listening();
        },
      });
      try {
        await Promise.race([ready, run]);
        expect(composedWith.commerceRoutes).toHaveLength(1);
        const [options] = composedWith.commerceRoutes as CommerceRoutesOptions[];
        expect(options?.onePersonMayDecide).toBe(allowed);
      } finally {
        controller.abort();
        await run;
      }
    },
  );

  test('FIX-COM-002: the API reads the approved price on the decision pool: it answers while every connection of the request pool is held', async () => {
    composedWith.commerce.length = 0;
    const controller = new AbortController();
    let listening: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      listening = resolve;
    });
    const run = startApi({
      source: source('approved-price-1'),
      signal: controller.signal,
      sink,
      onListening: () => {
        listening();
      },
    });
    let release: () => void = () => undefined;
    let holders: Promise<void>[] = [];
    try {
      await Promise.race([ready, run]);
      const { approvedScope, database } = composedWith.commerce[0] as CommerceDeps;
      if (approvedScope === undefined) throw new Error('no approved-price read composed');
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let taken = 0;
      holders = Array.from({ length: REQUEST_POOL_SETTINGS.max }, () =>
        database.transaction(async () => {
          taken += 1;
          await held;
        }),
      );
      await expect.poll(() => taken).toBe(REQUEST_POOL_SETTINGS.max);
      const waited = new Promise((resolve) =>
        setTimeout(resolve, 3_000, 'waited for a connection'),
      );
      // no such work order: the read ran and found none
      expect(
        await Promise.race([approvedScope.approvedScope(randomUUID()), waited]),
      ).toBeUndefined();
    } finally {
      release();
      await Promise.all(holders);
      controller.abort();
      await run;
    }
  });

  test('a stop signal during start-up ends the process without listening', async () => {
    const controller = new AbortController();
    const quiet = createMemorySink();
    controller.abort();
    await startApi({
      source: source('smoke-2'),
      signal: controller.signal,
      sink: quiet,
      onListening: () => {
        throw new Error('the server must not listen after the stop signal');
      },
    });
    const messages = quiet.records.map((record) => record.message);
    expect(messages).toContain(
      'fixora-api stopped before listening: the stop signal arrived during start-up',
    );
    expect(messages).not.toContain('fixora-api stopped');
    expect(messages).not.toContain('fixora-api started: listening');
  });

  test('violation (FIX-DEP-007 D4): with no ledger the gate, with no wait, refuses the start with DATABASE_MIGRATION_PENDING before listening', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    const controller = new AbortController();
    const memory = createMemorySink();
    await withoutLedger(admin, async () => {
      const error = await startApi({
        source: source('smoke-3'),
        signal: controller.signal,
        sink: memory,
        onListening: () => {
          throw new Error('the server must not listen while a migration is pending');
        },
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'DATABASE_MIGRATION_PENDING' });
    });
    const messages = memory.records.map((r) => r.message);
    expect(messages).not.toContain('fixora-api started: listening');
    expect(memory.records.find((r) => r.message === 'fixora-api failed to start')).toMatchObject({
      error_code: 'DATABASE_MIGRATION_PENDING',
      service_name: 'fixora-api',
    });
  });
});
