import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  INBOUND_TIMESTAMP_TOLERANCE_SECONDS,
  createKeyring,
  signDelivery,
} from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import {
  type IntegrationWebhookComposition,
  integrationWebhookRoutes,
} from './routes/integrations-webhook.js';
import { holdLockFor } from './test-support/held-lock.js';

/**
 * FIX-ECO-006 acceptance criteria on the real pipeline and database: the partner ingress composed for
 * three scripted partners (two accepting, one whose integration does not accept deliveries), each
 * with its own inbound secret, and a recorder that stands in for Ecosystem's `RecordInboundWebhook`
 * (FIX-ECO-002) by writing a probe row in the receipt's transaction.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-ECO-006 API suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const PROBE = `operations.eco006_inbound_${String(process.pid)}`;
const SECRETS = {
  acme: 'eco006-acme-inbound-secret-0123456789abcdef',
  globex: 'eco006-globex-inbound-secret-0123456789abcd',
  paused: 'eco006-paused-inbound-secret-0123456789abcd',
} as const;
type Partner = keyof typeof SECRETS;
const START = new Date('2026-11-28T12:00:00.000Z');
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-ECO-006 partner webhook ingress against the real database', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';
  let clock = START;
  const sink = createMemorySink();
  const partners = {} as Record<Partner, ScriptedPartner>;
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };

  beforeAll(async () => {
    const logger = createLogger({ identity, sink });
    database = createDatabase({
      // one second here, three in the API: a report is saved and applied although it waits longer (G-COM-005-62)
      lockWaitMs: 1_000,
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      probeTables: [
        {
          name: PROBE,
          columns:
            'partner text NOT NULL, event_id text NOT NULL, event_type text NOT NULL, PRIMARY KEY (partner, event_id)',
        },
      ],
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const compositions: IntegrationWebhookComposition[] = (Object.keys(SECRETS) as Partner[]).map(
      (partner) => {
        const scripted = createScriptedPartner({
          environment: 'development',
          partner,
          inboundKeyring: createKeyring([
            {
              secret: new SecretValue(SECRETS[partner]),
              activeFrom: new Date('2026-11-01T00:00:00Z'),
            },
          ]),
          now: () => clock,
        });
        partners[partner] = scripted;
        return {
          partner,
          adapterKey: scripted.adapterKey,
          verifier: scripted.inboundVerifier,
          recorder: {
            accepting: () => Promise.resolve(partner !== 'paused'),
            record: async (transaction, event) => {
              await transaction.query(
                `INSERT INTO ${PROBE} (partner, event_id, event_type) VALUES ($1, $2, $3)`,
                [partner, event.eventId, event.eventType],
              );
            },
          },
        };
      },
    );
    server = createApiServer({
      router: createRouter(integrationWebhookRoutes(compositions, 'development')),
      logger,
      database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  });

  afterAll(async () => {
    try {
      await server?.close(1000);
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const post = (path: string, rawBody: Uint8Array, headers: Readonly<Record<string, string>>) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: rawBody,
    });
  const deliver = (
    partner: Partner,
    signed: { rawBody: Uint8Array; headers: Readonly<Record<string, string>> },
  ) => post(`/webhooks/integrations/${partner}`, signed.rawBody, signed.headers);
  const event = (eventId: string) => ({ eventId, type: 'catalog.updated', data: { ref: 'sku-1' } });
  const rows = (partner: string, eventId: string) =>
    adm().rows(`SELECT event_type FROM ${PROBE} WHERE partner = $1 AND event_id = $2`, [
      partner,
      eventId,
    ]);
  const markers = (partner: string, eventId: string) =>
    adm().rows(
      'SELECT idempotency_key FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [`webhook:integrations.${partner}`, eventId],
    );
  const codeOf = async (response: Response) =>
    ((await response.json()) as { error?: { code?: string } }).error?.code;

  test('a verified delivery is applied once; the same callback again is a duplicate and is not applied again', async () => {
    clock = START;
    const callback = partners.acme.callback(event('evt_dup'));
    const first = await deliver('acme', callback);
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({ data: { event_id: 'evt_dup', duplicate: false } });
    const again = await deliver('acme', partners.acme.callback(event('evt_dup')));
    expect(again.status).toBe(202);
    expect(await again.json()).toMatchObject({ data: { event_id: 'evt_dup', duplicate: true } });
    expect(await rows('acme', 'evt_dup')).toEqual([{ event_type: 'catalog.updated' }]);
    expect(await markers('acme', 'evt_dup')).toHaveLength(1);
  });

  test('a callback whose record is held for longer than the limit is applied once; a second delivery is a duplicate', async () => {
    clock = START;
    if (database === undefined) throw new Error('no database');
    const over = await holdLockFor(database, 1_600, `LOCK TABLE ${PROBE} IN SHARE MODE`);
    const started = Date.now();
    const first = await deliver('acme', partners.acme.callback(event('evt_held')));
    await over();
    expect(first.status).toBe(202);
    expect(Date.now() - started).toBeGreaterThan(1_200);
    expect(await rows('acme', 'evt_held')).toHaveLength(1);
    const again = await deliver('acme', partners.acme.callback(event('evt_held')));
    expect(await again.json()).toMatchObject({ data: { duplicate: true } });
    expect(await rows('acme', 'evt_held')).toHaveLength(1);
  });

  test('a captured delivery replayed inside the timestamp tolerance is refused as a duplicate', async () => {
    clock = START;
    const captured = partners.acme.callback(event('evt_replay'));
    expect((await deliver('acme', captured)).status).toBe(202);
    clock = new Date(START.getTime() + (INBOUND_TIMESTAMP_TOLERANCE_SECONDS - 1) * 1000);
    const replay = await deliver('acme', captured);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({ data: { duplicate: true } });
    expect(await rows('acme', 'evt_replay')).toHaveLength(1);
    // outside the tolerance the same bytes no longer verify at all
    clock = new Date(START.getTime() + (INBOUND_TIMESTAMP_TOLERANCE_SECONDS + 1) * 1000);
    expect(await codeOf(await deliver('acme', captured))).toBe('WEBHOOK_SIGNATURE_INVALID');
    clock = START;
  });

  test('an unsigned, wrongly signed, stale or unknown-partner delivery is refused and records nothing (zero transactions: routes/integrations-webhook.test.ts)', async () => {
    clock = START;
    const signed = partners.acme.callback(event('evt_forged'));
    const unsigned = Object.fromEntries(
      Object.entries(signed.headers).filter(([name]) => name !== 'fixora-webhook-signature'),
    );
    const unsignedResponse = await post('/webhooks/integrations/acme', signed.rawBody, unsigned);
    expect(unsignedResponse.status).toBe(401);
    expect(await codeOf(unsignedResponse)).toBe('WEBHOOK_SIGNATURE_INVALID');
    // signed with another partner's secret
    const wrong = await deliver('acme', partners.globex.callback(event('evt_forged')));
    expect(wrong.status).toBe(401);
    // a body changed after signing
    const tampered = await post(
      '/webhooks/integrations/acme',
      new TextEncoder().encode('{"type":"catalog.updated","data":{"ref":"sku-2"}}'),
      signed.headers,
    );
    expect(tampered.status).toBe(401);
    // stale: signed long before the receiver's clock
    clock = new Date(START.getTime() - (INBOUND_TIMESTAMP_TOLERANCE_SECONDS + 5) * 1000);
    const stale = partners.acme.callback(event('evt_forged'));
    clock = START;
    expect(await codeOf(await deliver('acme', stale))).toBe('WEBHOOK_SIGNATURE_INVALID');
    // an unknown partner has no route
    const unknown = await post('/webhooks/integrations/initech', signed.rawBody, signed.headers);
    expect(unknown.status).toBe(404);
    expect(await codeOf(unknown)).toBe('API_ROUTE_NOT_FOUND');
    expect(await rows('acme', 'evt_forged')).toEqual([]);
    expect(await markers('acme', 'evt_forged')).toEqual([]);
  });

  test('the same event id from two partners is recorded once per partner', async () => {
    clock = START;
    expect((await deliver('acme', partners.acme.callback(event('evt_shared')))).status).toBe(202);
    const globex = await deliver('globex', partners.globex.callback(event('evt_shared')));
    expect(await globex.json()).toMatchObject({ data: { duplicate: false } });
    expect(await rows('acme', 'evt_shared')).toHaveLength(1);
    expect(await rows('globex', 'evt_shared')).toHaveLength(1);
    expect(await markers('acme', 'evt_shared')).toHaveLength(1);
    expect(await markers('globex', 'evt_shared')).toHaveLength(1);
    expect((await deliver('globex', partners.globex.callback(event('evt_shared')))).status).toBe(
      202,
    );
    expect(await rows('globex', 'evt_shared')).toHaveLength(1);
  });

  test('a delivery for an integration that does not accept deliveries is refused retryably and leaves no receipt marker', async () => {
    clock = START;
    const refused = await deliver('paused', partners.paused.callback(event('evt_paused')));
    expect(refused.status).toBe(503);
    expect(await codeOf(refused)).toBe('INTEGRATION_WEBHOOK_NOT_ACCEPTED');
    expect(await markers('paused', 'evt_paused')).toEqual([]);
    expect(await rows('paused', 'evt_paused')).toEqual([]);
  });

  test('a signature over a delivery id with a different event in the body is still the signed id', async () => {
    clock = START;
    const rawBody = new TextEncoder().encode('{"type":"catalog.updated","data":null}');
    const keyring = createKeyring([
      { secret: new SecretValue(SECRETS.acme), activeFrom: new Date('2026-11-01T00:00:00Z') },
    ]);
    const headers = signDelivery({
      deliveryId: 'evt_header_id',
      body: rawBody,
      keyring,
      now: clock,
    });
    const response = await post('/webhooks/integrations/acme', rawBody, headers);
    expect(await response.json()).toMatchObject({ data: { event_id: 'evt_header_id' } });
  });

  test('no secret appears in any log line the suite produced', () => {
    const text = JSON.stringify(sink.records);
    expect(text.length).toBeGreaterThan(0);
    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/fixora-webhook-signature|v1=[0-9a-f]{64}/);
  });
});
