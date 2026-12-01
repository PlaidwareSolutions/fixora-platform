import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SecretValue } from '@fixora/platform-config';
import * as testing from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { type ConnectionTestAnswer, createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedAnswer,
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import {
  type LogRecord,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { RETENTION_EXPIRY_ACTOR_KEY } from '@fixora/platform-retention';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type EcosystemApplication,
  type TransitionContext,
  type TransitionSink,
  composeEcosystemApplication,
  createEcosystemAggregateOperationRetention,
} from '../../contracts/application.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  appRejection,
  freshLabel,
  freshVariable,
  newId,
  refusal,
  useTestDatabase,
} from '../../infrastructure/repositories/ecosystem.test-support.js';

/**
 * FIX-ECO-002 against a real PostgreSQL with the scripted partner of FIX-ECO-006 (plan section 8):
 * every command authenticates its actor, checks the version, claims its operation id, refuses
 * automation, moves state only through the FIX-ECO-003 operations and writes its row, its audit row
 * and its transition records in one transaction. `TestIntegration` calls the partner only through
 * the port and records success, refusal and ambiguity, never ambiguity as success. No response, log
 * line, audit row or transition record carries a secret or a credential variable name. The inbound
 * recorder changes only `ecosystem` state.
 */
const SECRET_VALUE = 'eco002-secret-value-0123456789abcdef-0123456789';
const SHORT_VALUE = 'too-short';
const PUBLIC_ADDRESS = '93.184.216.34';
const PATH_TOKEN = 'tok9F3QpathSecret7Zx';
const START = new Date('2026-12-01T09:00:00.000Z');
/** FIX-ECO-004: the compositions without the recording seam write through a real outbox. */
const OUTBOX = createOutbox({
  contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
});

describe('FIX-ECO-002: the Ecosystem commands and queries against PostgreSQL', () => {
  const sink = createMemorySink();
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const staff = { type: 'user' as const, userId: newId() };
  // the composition reads its secret environment once (as fixora-api reads the process's), so
  // the suite names its resolvable variables up front and takes a fresh one per reference (the
  // variable name is unique across references)
  const pool = Array.from({ length: 60 }, () => freshVariable());
  const secrets: Record<string, string> = Object.fromEntries(
    pool.map((name, index) => [name, index < 5 ? SHORT_VALUE : SECRET_VALUE]),
  );
  const shortNames = pool.slice(0, 5);
  const goodNames = pool.slice(5);
  const take = (names: string[]): string => {
    const name = names.shift();
    if (name === undefined) throw new Error('the variable pool is exhausted');
    return name;
  };
  const handed: { records: readonly TransitionRecord[]; context: TransitionContext }[] = [];
  let failSink = false;
  const recordingSink: TransitionSink = {
    kind: 'PENDING',
    record: (_tx, records, context) => {
      if (failSink) return Promise.reject(new Error('sink unavailable'));
      handed.push({ records, context });
      return Promise.resolve();
    },
  };
  let partnerPort: ScriptedPartner;
  let app: EcosystemApplication;
  let bare: EcosystemApplication;

  beforeAll(() => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink,
      level: 'debug',
    });
    partnerPort = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        { secret: new SecretValue(SECRET_VALUE), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now: () => START,
    });
    app = composeEcosystemApplication({
      database: db(),
      logger,
      adapters: [partnerPort],
      secrets,
      resolveDestination: () =>
        Promise.resolve([Object.freeze({ address: PUBLIC_ADDRESS, family: 4 as const })]),
      transitions: recordingSink,
      partnerCallTimeoutMs: 200,
    });
    // as fixora-api composes it on main: no adapter, no secret, no resolver; since FIX-ECO-004 the
    // events go through the outbox
    bare = composeEcosystemApplication({ database: db(), logger, outbox: OUTBOX });
  });

  beforeEach(() => {
    failSink = false;
  });

  const run = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, work);
  const tx = <T>(work: Parameters<typeof inTx<T>>[0]): Promise<T> => run(() => inTx(work));
  const op = () => randomUUID();

  /** A partner and a DRAFT integration through the scripted adapter. */
  async function draft(application = app) {
    const partner = await tx((t) =>
      application.commands.createPartner(t, {
        actor: staff,
        operationId: op(),
        partnerKey: freshLabel(),
        displayName: 'Scripted Partner',
        organizations: ['North Branch'],
      }),
    );
    const integration = await tx((t) =>
      application.commands.createIntegration(t, {
        actor: staff,
        operationId: op(),
        partnerId: partner.aggregateId,
        adapterKey: 'scripted-partner',
      }),
    );
    return { partnerId: partner.aggregateId, integrationId: integration.aggregateId };
  }

  const status = (integrationId: string) => app.queries.getIntegrationStatus(integrationId);

  /** A CONFIGURED integration with one resolvable inbound reference. */
  async function configured(value = SECRET_VALUE) {
    const ids = await draft();
    const variable = value === SHORT_VALUE ? take(shortNames) : take(goodNames);
    const rotated = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: 1,
        add: { purpose: 'INBOUND_VERIFICATION', variable_name: variable },
      }),
    );
    const configuredResult = await tx((t) =>
      app.commands.configureIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: rotated.data.version,
      }),
    );
    return { ...ids, variable, version: configuredResult.data.version };
  }

  const testIt = (integrationId: string, expectedVersion: number) =>
    tx((t) =>
      app.commands.testIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion,
      }),
    );

  /** An ACTIVE integration (a stored pass, then activation). */
  async function active() {
    const c = await configured();
    partnerPort.script('testConnection', answer.success({ healthy: true }));
    const tested = await testIt(c.integrationId, c.version);
    const activated = await tx((t) =>
      app.commands.activateIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: c.integrationId,
        expectedVersion: tested.data.integration.version,
      }),
    );
    return { ...c, version: activated.data.version };
  }

  const rowsOf = (sql: string, params: readonly string[]) =>
    db().transaction(async (t) => (await t.query(sql, params)).rows);
  const auditActions = async (resourceId: string) =>
    (await readAuditEvents(db(), { actorId: staff.userId }))
      .filter((row) => row.resource_id === resourceId)
      .map((row) => row.action);

  test('AC-1: a partner is created with its organizations, audited once, its creation record handed to the seam; a replayed operation id changes nothing', async () => {
    handed.length = 0;
    const operationId = op();
    const input = {
      actor: staff,
      operationId,
      partnerKey: freshLabel(),
      displayName: 'Acme Partner',
      organizations: ['Acme North', 'Acme South'],
    };
    const created = await tx((t) => app.commands.createPartner(t, input));
    expect(created.outcome).toBe('created');
    expect(created.aggregateId).toBe(operationId);
    expect(created.data.organizations.map((o) => o.display_name).sort()).toEqual([
      'Acme North',
      'Acme South',
    ]);
    expect(handed.map((h) => h.records.map((r) => `${r.aggregate}:${r.operation}`))).toEqual([
      ['Partner:createPartner'],
    ]);
    const replay = await tx((t) => app.commands.createPartner(t, input));
    expect(replay.outcome).toBe('unchanged');
    expect(await auditActions(operationId)).toEqual(['ecosystem.partner.created']);
    expect((await app.queries.getPartner(operationId)).partner_key).toBe(input.partnerKey);
  });

  test('a command refuses a missing or non-user actor and a malformed body before any write', async () => {
    const bad = await appRejection(
      tx((t) =>
        app.commands.createPartner(t, {
          actor: staff,
          operationId: op(),
          partnerKey: 'Not A Label',
          displayName: '',
        }),
      ),
    );
    expect(bad.code).toBe('INTEGRATION_REQUEST_INVALID');
    expect(bad.details).toEqual({ fields: ['display_name', 'partner_key'] });
    await expect(
      tx((t) =>
        app.commands.createPartner(t, {
          actor: { type: 'system', id: newId() },
          operationId: op(),
          partnerKey: freshLabel(),
          displayName: 'x',
        }),
      ),
    ).rejects.toThrow(TypeError);
  });

  test('AC-2 (D-7): one operation id for another command is refused; a stale version is a conflict and writes nothing', async () => {
    const c = await active();
    // the operation id is claimed by the command that ran with it
    const claimed = op();
    const disabled = await tx((t) =>
      app.commands.disableIntegration(t, {
        actor: staff,
        operationId: claimed,
        integrationId: c.integrationId,
        expectedVersion: c.version,
        reasonCode: 'STAFF_PAUSE',
      }),
    );
    expect(disabled.data.state).toBe('DISABLED');
    const mismatch = await appRejection(
      tx((t) =>
        app.commands.configureIntegration(t, {
          actor: staff,
          operationId: claimed,
          integrationId: c.integrationId,
          expectedVersion: disabled.data.version,
        }),
      ),
    );
    expect(mismatch.code).toBe('INTEGRATION_IDEMPOTENCY_MISMATCH');
    const stale = await appRejection(
      tx((t) =>
        app.commands.configureIntegration(t, {
          actor: staff,
          operationId: op(),
          integrationId: c.integrationId,
          expectedVersion: c.version,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect((await status(c.integrationId)).state).toBe('DISABLED');
    const missing = await appRejection(
      tx((t) =>
        app.commands.configureIntegration(t, {
          actor: staff,
          operationId: op(),
          integrationId: c.integrationId,
          expectedVersion: undefined,
        }),
      ),
    );
    expect(missing.code).toBe('INTEGRATION_REQUEST_INVALID');
  });

  test('AC-3: a healthy probe is PASSED and activation then succeeds; the outcome is stored', async () => {
    const c = await configured();
    partnerPort.script('testConnection', answer.success({ healthy: true }));
    const before = partnerPort.calls.testConnection;
    const tested = await testIt(c.integrationId, c.version);
    expect(partnerPort.calls.testConnection).toBe(before + 1);
    expect(tested.data.outcome).toBe('PASSED');
    expect(tested.data.integration.state).toBe('TESTING');
    expect(tested.data.integration.last_test?.outcome).toBe('PASSED');
    const activated = await tx((t) =>
      app.commands.activateIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: c.integrationId,
        expectedVersion: tested.data.integration.version,
      }),
    );
    expect(activated.data.state).toBe('ACTIVE');
    expect(await auditActions(c.integrationId)).toEqual(
      expect.arrayContaining(['ecosystem.integration.tested', 'ecosystem.integration.activated']),
    );
  });

  test.each<readonly [string, ScriptedAnswer<ConnectionTestAnswer>, string]>([
    ['an unhealthy answer', answer.success({ healthy: false }), 'REFUSED'],
    ["the partner's refusal", answer.refusal(), 'REFUSED'],
    ['a timeout', answer.timeout(), 'AMBIGUOUS'],
    ['a lost answer', answer.lostAnswer(), 'AMBIGUOUS'],
    [
      'an answer slower than the deadline',
      answer.slow(1_000, answer.success({ healthy: true })),
      'AMBIGUOUS',
    ],
  ])(
    'AC-3: %s is recorded %s, the integration ends FAILED and can never be activated from it',
    async (_name, scripted, outcome) => {
      const c = await configured();
      partnerPort.script('testConnection', scripted);
      const tested = await testIt(c.integrationId, c.version);
      expect(tested.data.outcome).toBe(outcome);
      expect(tested.data.integration.state).toBe('FAILED');
      expect(tested.data.integration.last_test?.outcome).toBe(outcome);
      const refused = await appRejection(
        tx((t) =>
          app.commands.activateIntegration(t, {
            actor: staff,
            operationId: op(),
            integrationId: c.integrationId,
            expectedVersion: tested.data.integration.version,
          }),
        ),
      );
      expect(refused.code).toBe('ECOSYSTEM_INVALID_STATE_TRANSITION');
      expect((await status(c.integrationId)).state).toBe('FAILED');
    },
  );

  test('an unresolvable credential refuses the test before any partner call; the variable name appears nowhere', async () => {
    const c = await configured(SHORT_VALUE);
    const before = partnerPort.calls.testConnection;
    const refused = await appRejection(testIt(c.integrationId, c.version));
    expect(refused.code).toBe('INTEGRATION_CREDENTIAL_UNRESOLVABLE');
    expect(JSON.stringify({ message: refused.message, details: refused.details })).not.toContain(
      c.variable,
    );
    expect(partnerPort.calls.testConnection).toBe(before);
    expect((await status(c.integrationId)).state).toBe('CONFIGURED');
  });

  test('D-17: with no adapter composed the test is refused and nothing is written', async () => {
    const ids = await draft(bare);
    const variable = freshVariable();
    const rotated = await tx((t) =>
      bare.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: 1,
        add: { purpose: 'INBOUND_VERIFICATION', variable_name: variable },
      }),
    );
    const configuredResult = await tx((t) =>
      bare.commands.configureIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: rotated.data.version,
      }),
    );
    // the reference is unresolvable in the bare composition (no secret), so make it resolvable
    // by testing the adapter refusal through a composition with secrets but no adapter
    const noAdapter = composeEcosystemApplication({
      database: db(),
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      secrets: { [variable]: SECRET_VALUE },
      outbox: OUTBOX,
    });
    const refused = await appRejection(
      run(() =>
        db().transaction((t) =>
          noAdapter.commands.testIntegration(t, {
            actor: staff,
            operationId: op(),
            integrationId: ids.integrationId,
            expectedVersion: configuredResult.data.version,
          }),
        ),
      ),
    );
    expect(refused.code).toBe('INTEGRATION_ADAPTER_NOT_COMPOSED');
    const after = await bare.queries.getIntegrationStatus(ids.integrationId);
    expect(after.state).toBe('CONFIGURED');
    expect(after.version).toBe(configuredResult.data.version);
    expect(after.last_test).toBeNull();
    expect(bare.transitionSinkKind).toBe('OUTBOX');
  });

  test('a failing transition seam rolls the whole command back: no state, no audit row', async () => {
    const c = await active();
    failSink = true;
    await expect(
      tx((t) =>
        app.commands.disableIntegration(t, {
          actor: staff,
          operationId: op(),
          integrationId: c.integrationId,
          expectedVersion: c.version,
          reasonCode: 'STAFF_PAUSE',
        }),
      ),
    ).rejects.toThrow('sink unavailable');
    failSink = false;
    const after = await status(c.integrationId);
    expect(after.state).toBe('ACTIVE');
    expect(after.version).toBe(c.version);
    expect(await auditActions(c.integrationId)).not.toContain('ecosystem.integration.disabled');
  });

  test('degrade and recover move an active integration by staff with an audited reason; disable stops inbound acceptance', async () => {
    const a = await active();
    const degraded = await tx((t) =>
      app.commands.degradeIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: a.integrationId,
        expectedVersion: a.version,
        reasonCode: 'PARTNER_SLOW',
      }),
    );
    expect(degraded.data.state).toBe('DEGRADED');
    const recovered = await tx((t) =>
      app.commands.recoverIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: a.integrationId,
        expectedVersion: degraded.data.version,
        reasonCode: 'PARTNER_OK',
      }),
    );
    expect(recovered.data.state).toBe('ACTIVE');
    const audit = (await readAuditEvents(db(), { actorId: staff.userId })).find(
      (row) =>
        row.resource_id === a.integrationId && row.action === 'ecosystem.integration.degraded',
    );
    expect(audit?.after_summary).toMatchObject({ state: 'DEGRADED', reason_code: 'PARTNER_SLOW' });
  });

  test('endpoints: a refused destination writes nothing; an outbound reference keeps its endpoint from retiring; retirement is written once', async () => {
    const ids = await draft();
    const refused = await appRejection(
      tx((t) =>
        app.commands.registerWebhookEndpoint(t, {
          actor: staff,
          operationId: op(),
          integrationId: ids.integrationId,
          expectedVersion: 1,
          url: 'https://hooks.partner.example/in',
        }),
      ),
    );
    expect(refused.code).toBe('INTEGRATION_ENDPOINT_REFUSED');
    expect(refused.details).toEqual({ reason: 'HOST_NAME' });
    expect((await status(ids.integrationId)).endpoints).toEqual([]);
    const registered = await tx((t) =>
      app.commands.registerWebhookEndpoint(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: 1,
        url: `https://hooks.acme-partner.com/in/${PATH_TOKEN}`,
      }),
    );
    const endpoint = registered.data.endpoints[0];
    // D-10: the answer (and so the stored idempotency snapshot) shows the origin and `/…` only
    expect(endpoint?.url).toBe('https://hooks.acme-partner.com/…');
    expect(JSON.stringify(registered)).not.toContain(PATH_TOKEN);
    expect(JSON.stringify(await status(ids.integrationId))).not.toContain(PATH_TOKEN);
    // 0114: before any retirement, a retirement time is a finite instant
    const infinite = await refusal(
      rowsOf(`UPDATE ecosystem.webhook_endpoints SET retired_at = 'infinity' WHERE id = $1`, [
        endpoint?.id ?? '',
      ]),
    );
    expect(infinite.constraint).toBe('webhook_endpoints_retired_after_created_check');
    const variable = freshVariable();
    const signed = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: registered.data.version,
        add: {
          purpose: 'OUTBOUND_SIGNING',
          webhook_endpoint_id: endpoint?.id,
          variable_name: variable,
        },
      }),
    );
    const inUse = await appRejection(
      tx((t) =>
        app.commands.retireWebhookEndpoint(t, {
          actor: staff,
          operationId: op(),
          integrationId: ids.integrationId,
          expectedVersion: signed.data.version,
          endpointId: endpoint?.id,
        }),
      ),
    );
    expect(inUse.code).toBe('INTEGRATION_ENDPOINT_IN_USE');
    const reference = signed.data.references[0];
    const unsigned = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: signed.data.version,
        retireReferenceId: reference?.id,
      }),
    );
    const retired = await tx((t) =>
      app.commands.retireWebhookEndpoint(t, {
        actor: staff,
        operationId: op(),
        integrationId: ids.integrationId,
        expectedVersion: unsigned.data.version,
        endpointId: endpoint?.id,
      }),
    );
    expect(retired.data.endpoints[0]?.retired_at).not.toBeNull();
    const again = await appRejection(
      tx((t) =>
        app.commands.retireWebhookEndpoint(t, {
          actor: staff,
          operationId: op(),
          integrationId: ids.integrationId,
          expectedVersion: retired.data.version,
          endpointId: endpoint?.id,
        }),
      ),
    );
    expect(again.code).toBe('INTEGRATION_ENDPOINT_IN_USE');
    // the audit rows of the endpoint commands never carry the URL
    const rows = (await readAuditEvents(db(), { actorId: staff.userId })).filter(
      (row) => row.resource_id === ids.integrationId,
    );
    expect(JSON.stringify(rows)).not.toContain('acme-partner.com');
    // the full address stays stored for the transport
    const stored = await rowsOf('SELECT url FROM ecosystem.webhook_endpoints WHERE id = $1', [
      endpoint?.id ?? '',
    ]);
    expect(stored).toEqual([{ url: `https://hooks.acme-partner.com/in/${PATH_TOKEN}` }]);
    expect(sink.records.map((record) => JSON.stringify(record)).join('\n')).not.toContain(
      PATH_TOKEN,
    );
  });

  test('rotation on an operating integration: the added name must resolve, and the last reference of a purpose cannot be retired', async () => {
    const a = await active();
    const unresolvable = await appRejection(
      tx((t) =>
        app.commands.rotateIntegrationCredential(t, {
          actor: staff,
          operationId: op(),
          integrationId: a.integrationId,
          expectedVersion: a.version,
          add: { purpose: 'INBOUND_VERIFICATION', variable_name: freshVariable() },
        }),
      ),
    );
    expect(unresolvable.code).toBe('INTEGRATION_CREDENTIAL_UNRESOLVABLE');
    const current = await status(a.integrationId);
    const last = await appRejection(
      tx((t) =>
        app.commands.rotateIntegrationCredential(t, {
          actor: staff,
          operationId: op(),
          integrationId: a.integrationId,
          expectedVersion: current.version,
          retireReferenceId: current.references[0]?.id,
        }),
      ),
    );
    expect(last.code).toBe('INTEGRATION_CREDENTIAL_REQUIRED');
    // replacing it in one command (add the new name, retire the old) is allowed
    const next = take(goodNames);
    const rotated = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId: a.integrationId,
        expectedVersion: current.version,
        add: { purpose: 'INBOUND_VERIFICATION', variable_name: next },
        retireReferenceId: current.references[0]?.id,
      }),
    );
    expect(rotated.data.references.filter((r) => r.retired_at === null)).toHaveLength(1);
  });

  test('rotation: the last signing reference is counted per webhook endpoint, and a replacement only stands in for its own endpoint', async () => {
    const a = await active();
    let version = a.version;
    const endpoints: string[] = [];
    for (const host of ['hooks-a.acme-partner.com', 'hooks-b.acme-partner.com']) {
      const registered = await tx((t) =>
        app.commands.registerWebhookEndpoint(t, {
          actor: staff,
          operationId: op(),
          integrationId: a.integrationId,
          expectedVersion: version,
          url: `https://${host}/in`,
        }),
      );
      const endpointId = registered.data.endpoints.at(-1)?.id ?? '';
      endpoints.push(endpointId);
      const signed = await tx((t) =>
        app.commands.rotateIntegrationCredential(t, {
          actor: staff,
          operationId: op(),
          integrationId: a.integrationId,
          expectedVersion: registered.data.version,
          add: {
            purpose: 'OUTBOUND_SIGNING',
            webhook_endpoint_id: endpointId,
            variable_name: take(goodNames),
          },
        }),
      );
      version = signed.data.version;
    }
    const [endpointA, endpointB] = endpoints;
    const signingOf = async (endpointId: string | undefined) =>
      (await status(a.integrationId)).references.find(
        (r) => r.webhook_endpoint_id === endpointId && r.retired_at === null,
      );
    const referenceA = await signingOf(endpointA);
    // B's signing reference does not keep A signed
    const alone = await appRejection(
      tx((t) =>
        app.commands.rotateIntegrationCredential(t, {
          actor: staff,
          operationId: op(),
          integrationId: a.integrationId,
          expectedVersion: version,
          retireReferenceId: referenceA?.id,
        }),
      ),
    );
    expect(alone.code).toBe('INTEGRATION_CREDENTIAL_REQUIRED');
    // nor does a replacement added for B
    const elsewhere = await appRejection(
      tx((t) =>
        app.commands.rotateIntegrationCredential(t, {
          actor: staff,
          operationId: op(),
          integrationId: a.integrationId,
          expectedVersion: version,
          add: {
            purpose: 'OUTBOUND_SIGNING',
            webhook_endpoint_id: endpointB,
            variable_name: take(goodNames),
          },
          retireReferenceId: referenceA?.id,
        }),
      ),
    );
    expect(elsewhere.code).toBe('INTEGRATION_CREDENTIAL_REQUIRED');
    // a replacement for A itself is allowed
    const replaced = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId: a.integrationId,
        expectedVersion: version,
        add: {
          purpose: 'OUTBOUND_SIGNING',
          webhook_endpoint_id: endpointA,
          variable_name: take(goodNames),
        },
        retireReferenceId: referenceA?.id,
      }),
    );
    expect(
      replaced.data.references.filter(
        (r) => r.webhook_endpoint_id === endpointA && r.retired_at === null,
      ),
    ).toHaveLength(1);
  });

  test('invariant 6 (OD-W10-12 A): one current entitlement per key; revocation is versioned; another partner cannot reach it', async () => {
    const { partnerId } = await draft();
    const other = await draft();
    const granted = await tx((t) =>
      app.commands.grantPartnerEntitlement(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        entitlementKey: 'INTEGRATION_DEGRADED',
        reasonCode: 'CONTRACT_SIGNED',
      }),
    );
    expect(granted.outcome).toBe('created');
    expect(granted.data.current).toBe(true);
    expect(JSON.stringify(granted.data)).not.toContain(staff.userId);
    const twice = await appRejection(
      tx((t) =>
        app.commands.grantPartnerEntitlement(t, {
          actor: staff,
          operationId: op(),
          partnerId,
          entitlementKey: 'INTEGRATION_DEGRADED',
          reasonCode: 'CONTRACT_SIGNED',
        }),
      ),
    );
    expect(twice.code).toBe('ECOSYSTEM_WRITE_CONFLICT');
    const elsewhere = await appRejection(
      tx((t) =>
        app.commands.revokePartnerEntitlement(t, {
          actor: staff,
          operationId: op(),
          partnerId: other.partnerId,
          entitlementId: granted.aggregateId,
          reasonCode: 'CONTRACT_ENDED',
          expectedVersion: granted.data.version,
        }),
      ),
    );
    expect(elsewhere.code).toBe('ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND');
    const revoked = await tx((t) =>
      app.commands.revokePartnerEntitlement(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        entitlementId: granted.aggregateId,
        reasonCode: 'CONTRACT_ENDED',
        expectedVersion: granted.data.version,
      }),
    );
    expect(revoked.data.current).toBe(false);
    const listed = await app.queries.getPartnerEntitlements(partnerId);
    expect(listed.items.map((e) => e.current)).toEqual([false]);
  });

  test('invariant 2: a mapping carries provenance; resolve finds it; another partner answers not found', async () => {
    const { partnerId } = await draft();
    const other = await draft();
    const mapped = await tx((t) =>
      app.commands.mapExternalIdentifier(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        externalSource: 'crm',
        externalId: 'ACC-1001',
        sourceVersion: 'v1',
        subjectType: 'PARTNER',
      }),
    );
    expect(mapped.outcome).toBe('created');
    const resolved = await app.queries.resolveExternalIdentifier({
      partnerId,
      externalSource: 'crm',
      externalId: 'ACC-1001',
    });
    expect(resolved).toMatchObject({ source_version: 'v1', subject_type: 'PARTNER' });
    const missing = await appRejection(
      app.queries.resolveExternalIdentifier({
        partnerId: other.partnerId,
        externalSource: 'crm',
        externalId: 'ACC-1001',
      }),
    );
    expect(missing.code).toBe('INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND');
    const audit = (await readAuditEvents(db(), { actorId: staff.userId })).filter(
      (row) => row.resource_id === mapped.aggregateId,
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('ACC-1001');
    // a newer version is a sync: its audit row holds the two Fixora sync times, never the tokens
    const synced = await tx((t) =>
      app.commands.mapExternalIdentifier(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        externalSource: 'crm',
        externalId: 'ACC-1001',
        sourceVersion: 'v2',
        subjectType: 'PARTNER',
      }),
    );
    expect(synced.outcome).toBe('changed');
    const syncRow = (await readAuditEvents(db(), { actorId: staff.userId })).find(
      (row) =>
        row.resource_id === mapped.aggregateId &&
        row.action === 'ecosystem.external-identifier.synced',
    );
    expect(syncRow?.before_summary).toEqual({ last_synced_at: mapped.data.last_synced_at });
    expect(syncRow?.after_summary).toMatchObject({ last_synced_at: synced.data.last_synced_at });
    expect(synced.data.last_synced_at > mapped.data.last_synced_at).toBe(true);
    expect(JSON.stringify(syncRow)).not.toContain('ACC-1001');
  });

  test('catalogue sync: only an operating integration; an unusable page records nothing; unchanged versions are not rewritten', async () => {
    const c = await configured();
    const notOperating = await appRejection(
      tx((t) =>
        app.commands.syncExternalCatalog(t, {
          actor: staff,
          operationId: op(),
          integrationId: c.integrationId,
          externalSource: 'catalog',
        }),
      ),
    );
    expect(notOperating.code).toBe('ECOSYSTEM_INBOUND_NOT_ACCEPTED');
    const a = await active();
    partnerPort.script('fetchCatalogPage', answer.lostAnswer());
    const lost = await appRejection(
      tx((t) =>
        app.commands.syncExternalCatalog(t, {
          actor: staff,
          operationId: op(),
          integrationId: a.integrationId,
          externalSource: 'catalog',
        }),
      ),
    );
    expect(lost.code).toBe('INTEGRATION_PARTNER_UNAVAILABLE');
    const page = {
      entries: [
        { externalId: 'SKU-1', sourceVersion: '1' },
        { externalId: 'SKU-2', sourceVersion: '1' },
      ],
      nextCursor: null,
    };
    partnerPort.script('fetchCatalogPage', answer.success(page), answer.success(page));
    const handedBefore = handed.length;
    const first = await tx((t) =>
      app.commands.syncExternalCatalog(t, {
        actor: staff,
        operationId: op(),
        integrationId: a.integrationId,
        externalSource: 'catalog',
      }),
    );
    expect(first.data).toEqual({
      integration_id: a.integrationId,
      recorded: 2,
      unchanged: 0,
      more: false,
    });
    const second = await tx((t) =>
      app.commands.syncExternalCatalog(t, {
        actor: staff,
        operationId: op(),
        integrationId: a.integrationId,
        externalSource: 'catalog',
      }),
    );
    expect(second.data).toMatchObject({ recorded: 0, unchanged: 2 });
    // one creation record per reference written, under that reference's id; none for unchanged ones
    const written = await rowsOf(
      `SELECT r.id FROM ecosystem.external_catalog_refs r
         JOIN ecosystem.integrations i ON i.partner_id = r.partner_id
        WHERE i.id = $1 ORDER BY r.external_id`,
      [a.integrationId],
    );
    const syncRecords = handed
      .slice(handedBefore)
      .filter((h) => h.context.operation === 'SyncExternalCatalog')
      .flatMap((h) => h.records);
    expect(syncRecords.map((r) => `${r.aggregate}:${r.aggregateId}`).sort()).toEqual(
      written.map((row) => `ExternalCatalogReference:${(row as { id: string }).id}`).sort(),
    );
    expect(written).toHaveLength(2);
  });

  test('D-11: the inbound recorder applies the two closed types, a same-version event is NOT_NEWER, anything else is REJECTED; a disabled integration accepts nothing', async () => {
    const a = await active();
    const partner = await app.queries.getPartner(a.partnerId);
    const recorder = app.inboundRecorder({
      partnerKey: partner.partner_key,
      adapterKey: 'scripted-partner',
    });
    await tx((t) =>
      app.commands.mapExternalIdentifier(t, {
        actor: staff,
        operationId: op(),
        partnerId: a.partnerId,
        externalSource: 'crm',
        externalId: 'ACC-77',
        sourceVersion: 'v1',
        subjectType: 'PARTNER',
      }),
    );
    expect(await tx((t) => recorder.accepting(t))).toBe(true);
    const record = (eventType: string, payload: unknown) =>
      tx((t) =>
        recorder.record(t, {
          eventId: `evt_${randomUUID()}`,
          eventType,
          payload: payload as never,
        }),
      );
    await record('external_identifier.synced', {
      external_source: 'crm',
      external_id: 'ACC-77',
      source_version: 'v2',
    });
    expect(
      (
        await app.queries.resolveExternalIdentifier({
          partnerId: a.partnerId,
          externalSource: 'crm',
          externalId: 'ACC-77',
        })
      ).source_version,
    ).toBe('v2');
    await record('external_identifier.synced', {
      external_source: 'crm',
      external_id: 'ACC-77',
      source_version: 'v2',
    });
    const handedBefore = handed.length;
    await record('catalog_reference.synced', {
      external_source: 'catalog',
      external_id: 'SKU-9',
      source_version: '3',
    });
    const sku9 = await rowsOf(
      `SELECT id FROM ecosystem.external_catalog_refs WHERE partner_id = $1 AND external_id = 'SKU-9'`,
      [a.partnerId],
    );
    expect(
      handed
        .slice(handedBefore)
        .flatMap((h) =>
          h.records.map((r) => `${h.context.operation}:${r.aggregate}:${r.aggregateId}`),
        ),
    ).toEqual([`RecordInboundWebhook:ExternalCatalogReference:${(sku9[0] as { id: string }).id}`]);
    await record('partner.renamed', { name: 'x' });
    await record('external_identifier.synced', {
      external_source: 'crm',
      external_id: 'UNKNOWN',
      source_version: 'v1',
    });
    const actorId = systemActorId('ecosystem.inbound-webhook', SYSTEM_ACTORS);
    const outcomes = (await readAuditEvents(db(), { actorId }))
      .filter((row) => row.resource_id === a.integrationId)
      .map((row) => row.after_summary as { outcome: string; reason: string | null });
    expect(outcomes.map((o) => `${o.outcome}:${String(o.reason)}`)).toEqual([
      'APPLIED:null',
      'NOT_NEWER:null',
      'APPLIED:null',
      'REJECTED:EVENT_TYPE_UNKNOWN',
      'REJECTED:IDENTIFIER_NOT_MAPPED',
    ]);
    const current = await status(a.integrationId);
    await tx((t) =>
      app.commands.disableIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: a.integrationId,
        expectedVersion: current.version,
        reasonCode: 'STAFF_PAUSE',
      }),
    );
    expect(await tx((t) => recorder.accepting(t))).toBe(false);
    const refused = await appRejection(record('catalog_reference.synced', {}));
    expect(refused.code).toBe('ECOSYSTEM_INBOUND_NOT_ACCEPTED');
  });

  test('lists page by id with next_after; an unknown cursor is refused', async () => {
    const ids = await draft();
    await draft();
    const first = await app.queries.listPartners({ limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.next_after).toBe(first.items[0]?.id);
    const next = await app.queries.listPartners({ limit: 1, after: first.next_after ?? '' });
    expect(next.items[0]?.id).not.toBe(first.items[0]?.id);
    const unknown = await appRejection(app.queries.listPartners({ limit: 1, after: newId() }));
    expect(unknown.code).toBe('INTEGRATION_REQUEST_INVALID');
    const ofPartner = await app.queries.listIntegrations({ limit: 50, partnerId: ids.partnerId });
    expect(ofPartner.items.map((i) => i.id)).toEqual([ids.integrationId]);
    expect(ofPartner.next_after).toBeNull();
  });

  test('invariant 5 (D-9): no response, log line, audit row or transition record carries a secret value or a credential variable name', async () => {
    const a = await active();
    const statusDto = await status(a.integrationId);
    const auditRows = await readAuditEvents(db(), { actorId: staff.userId });
    const logs = sink.records.map((record: LogRecord) => JSON.stringify(record)).join('\n');
    const everything = [
      JSON.stringify(statusDto),
      JSON.stringify(await app.queries.listIntegrations({ limit: 50 })),
      JSON.stringify(auditRows),
      JSON.stringify(handed),
      logs,
    ].join('\n');
    expect(everything).not.toContain(a.variable);
    expect(everything).not.toContain('INTEGRATION_SECRET_');
    expect(everything).not.toContain(SECRET_VALUE);
    expect(Object.keys(statusDto.references[0] ?? {})).not.toContain('variable_name');
  });

  test('the retention operation expires operation keys older than the cutoff and nothing newer', async () => {
    const retention = createEcosystemAggregateOperationRetention();
    const old = newId();
    await rowsOf(
      `INSERT INTO ecosystem.aggregate_operations (aggregate_type, aggregate_id, operation_id, command, recorded_at)
       VALUES ('Partner', $1, $2, 'createPartner', now() - interval '40 days')`,
      [old, newId()],
    );
    const actor = { type: 'system' as const, id: systemActorId(RETENTION_EXPIRY_ACTOR_KEY) };
    const asOf = new Date();
    const cutoff = new Date(asOf.getTime() - 30 * 86_400_000);
    const overdue = await db().transaction((t) => retention.oldestOverdue(t, { asOf, cutoff }));
    expect(overdue).not.toBeNull();
    const result = await db().transaction((t) =>
      retention.expire(t, { actor, asOf, cutoff, batchSize: 1000 }),
    );
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect(
      await rowsOf('SELECT 1 FROM ecosystem.aggregate_operations WHERE aggregate_id = $1', [old]),
    ).toEqual([]);
    expect(
      (await rowsOf('SELECT count(*)::int AS n FROM ecosystem.aggregate_operations', []))[0],
    ).not.toEqual({ n: 0 });
  });
});
