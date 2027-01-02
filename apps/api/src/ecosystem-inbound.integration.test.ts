import { randomUUID } from 'node:crypto';

import { composeEcosystemApplication } from '@fixora/domain-ecosystem/application';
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
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { integrationWebhookRoutes } from './routes/integrations-webhook.js';

/**
 * FIX-ECO-002 `RecordInboundWebhook` (plan D-11) behind the FIX-ECO-006 ingress, on the real
 * pipeline and database: a verified partner event changes only `ecosystem` state and writes one
 * audit row; the same callback again is a duplicate that changes nothing (the receipt marker is the
 * deduplication record); a disabled integration refuses the delivery retryably and leaves no
 * marker, so the partner's retry is applied once it accepts again.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error(
      'DATABASE_URL must be set; the FIX-ECO-002 inbound suite fails closed without it',
    );
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

function repositoryRoot(): string {
  const root = findRepositoryRoot(process.cwd());
  if (root === undefined) throw new Error('no repository root');
  return root;
}

const PARTNER = 'eco002-acme';
const INBOUND_SECRET = 'eco002-acme-inbound-secret-0123456789abcdef';
const VARIABLE = `INTEGRATION_SECRET_ECO002_${randomUUID().replaceAll('-', '').toUpperCase()}`;
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-ECO-002: RecordInboundWebhook behind the partner ingress', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';
  let scripted: ScriptedPartner;
  let integrationId = '';
  let partnerId = '';
  let version = 0;
  const staff = { type: 'user' as const, userId: randomUUID() };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  let app: ReturnType<typeof composeEcosystemApplication>;
  const run = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, work);

  beforeAll(async () => {
    const logger = createLogger({ identity, sink: createMemorySink() });
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    scripted = createScriptedPartner({
      environment: 'development',
      partner: PARTNER,
      inboundKeyring: createKeyring([
        { secret: new SecretValue(INBOUND_SECRET), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now: () => new Date(),
    });
    app = composeEcosystemApplication({
      database,
      logger,
      // FIX-ECO-004: the events go through a real outbox over the repository's contracts
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot: repositoryRoot() }) }),
      adapters: [scripted],
      secrets: { [VARIABLE]: INBOUND_SECRET },
    });
    // the partner, an ACTIVE integration through the scripted adapter, and one mapping
    const tx = <T>(work: Parameters<Database['transaction']>[0]) =>
      run(() => db().transaction(work)) as Promise<T>;
    const partner = await run(() =>
      db().transaction((t) =>
        app.commands.createPartner(t, {
          actor: staff,
          operationId: randomUUID(),
          partnerKey: PARTNER,
          displayName: 'Acme',
        }),
      ),
    );
    partnerId = partner.aggregateId;
    const created = await run(() =>
      db().transaction((t) =>
        app.commands.createIntegration(t, {
          actor: staff,
          operationId: randomUUID(),
          partnerId,
          adapterKey: scripted.adapterKey,
        }),
      ),
    );
    integrationId = created.aggregateId;
    const rotated = await run(() =>
      db().transaction((t) =>
        app.commands.rotateIntegrationCredential(t, {
          actor: staff,
          operationId: randomUUID(),
          integrationId,
          expectedVersion: created.data.version,
          add: { purpose: 'INBOUND_VERIFICATION', variable_name: VARIABLE },
        }),
      ),
    );
    const configured = await run(() =>
      db().transaction((t) =>
        app.commands.configureIntegration(t, {
          actor: staff,
          operationId: randomUUID(),
          integrationId,
          expectedVersion: rotated.data.version,
        }),
      ),
    );
    scripted.script('testConnection', answer.success({ healthy: true }));
    const tested = await run(() =>
      db().transaction((t) =>
        app.commands.testIntegration(t, {
          actor: staff,
          operationId: randomUUID(),
          integrationId,
          expectedVersion: configured.data.version,
        }),
      ),
    );
    const activated = await run(() =>
      db().transaction((t) =>
        app.commands.activateIntegration(t, {
          actor: staff,
          operationId: randomUUID(),
          integrationId,
          expectedVersion: tested.data.integration.version,
        }),
      ),
    );
    expect(activated.data.state).toBe('ACTIVE');
    version = activated.data.version;
    await tx(async (t) =>
      app.commands.mapExternalIdentifier(t, {
        actor: staff,
        operationId: randomUUID(),
        partnerId,
        externalSource: 'crm',
        externalId: 'ACC-1',
        sourceVersion: 'v1',
        subjectType: 'PARTNER',
      }),
    );
    server = createApiServer({
      router: createRouter(
        integrationWebhookRoutes(
          [
            {
              partner: PARTNER,
              adapterKey: scripted.adapterKey,
              verifier: scripted.inboundVerifier,
              recorder: app.inboundRecorder({
                partnerKey: PARTNER,
                adapterKey: scripted.adapterKey,
              }),
            },
          ],
          'development',
        ),
      ),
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

  const deliver = (event: { eventId: string; type: string; data: unknown }) => {
    const signed = scripted.callback(event as never);
    return fetch(`${base}/webhooks/integrations/${PARTNER}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signed.headers },
      body: signed.rawBody,
    });
  };
  const markers = (eventId: string) =>
    adm().rows(
      'SELECT idempotency_key FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [`webhook:integrations.${PARTNER}`, eventId],
    );
  const inboundAudit = async () =>
    (
      await adm().rows(
        'SELECT after_summary FROM platform.audit_events WHERE actor_id = $1 AND resource_id = $2 ORDER BY occurred_at, audit_id',
        [systemActorId('ecosystem.inbound-webhook', SYSTEM_ACTORS), integrationId],
      )
    ).map((row) => (row as { after_summary: { outcome: string } }).after_summary.outcome);
  const sourceVersion = async () =>
    (
      await app.queries.resolveExternalIdentifier({
        partnerId,
        externalSource: 'crm',
        externalId: 'ACC-1',
      })
    ).source_version;

  test('a verified event is applied once and audited; the same callback again is a duplicate that changes nothing', async () => {
    const event = {
      eventId: `evt_${randomUUID()}`,
      type: 'external_identifier.synced',
      data: { external_source: 'crm', external_id: 'ACC-1', source_version: 'v2' },
    };
    const first = await deliver(event);
    expect(first.status).toBe(202);
    expect(await sourceVersion()).toBe('v2');
    const auditedOnce = await inboundAudit();
    const again = await deliver(event);
    expect(again.status).toBe(202);
    expect(await again.json()).toMatchObject({ data: { duplicate: true } });
    expect(await sourceVersion()).toBe('v2');
    expect(await inboundAudit()).toEqual(auditedOnce);
    expect(await markers(event.eventId)).toHaveLength(1);
    // the audit row never holds the external id or the payload
    expect(
      JSON.stringify(
        await adm().rows('SELECT after_summary FROM platform.audit_events WHERE resource_id = $1', [
          integrationId,
        ]),
      ),
    ).not.toContain('ACC-1');
  });

  test('an unknown event type is recorded REJECTED and answered normally, so the partner does not retry it', async () => {
    const response = await deliver({
      eventId: `evt_${randomUUID()}`,
      type: 'partner.renamed',
      data: { name: 'x' },
    });
    expect(response.status).toBe(202);
    expect((await inboundAudit()).at(-1)).toBe('REJECTED');
  });

  test('a disabled integration refuses the delivery retryably and leaves no marker; nothing changes', async () => {
    await run(() =>
      db().transaction((t) =>
        app.commands.disableIntegration(t, {
          actor: staff,
          operationId: randomUUID(),
          integrationId,
          expectedVersion: version,
          reasonCode: 'STAFF_PAUSE',
        }),
      ),
    );
    const event = {
      eventId: `evt_${randomUUID()}`,
      type: 'external_identifier.synced',
      data: { external_source: 'crm', external_id: 'ACC-1', source_version: 'v3' },
    };
    const refused = await deliver(event);
    expect(refused.status).toBe(503);
    expect(await markers(event.eventId)).toEqual([]);
    expect(await sourceVersion()).toBe('v2');
  });
});
