import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import { consumeOnce } from '@fixora/platform-idempotency';
import { createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import type { JobRunContext } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ATTENTION_RESOLVED_ACTION,
  DELIVERY_CONSUMERS,
  ECOSYSTEM_JOBS,
  type EcosystemApplication,
  type EcosystemWorker,
  composeEcosystemApplication,
  createEcosystemWorker,
} from '../../contracts/application.js';
import {
  INTEGRATION_HEALTH_POLICY,
  automaticHealthMovePermitted,
} from '../../domain/state-machines/invariant-rules.js';
import { attentionItemRepository } from '../../infrastructure/repositories/attention-item-repository.js';
import {
  appRejection,
  freshLabel,
  freshVariable,
  refusal,
  useTestDatabase,
} from '../../infrastructure/repositories/ecosystem.test-support.js';

/**
 * FIX-ECO-005 against a real PostgreSQL with the scripted partner (plan sections 3 and 4):
 *
 * - OD-W10-14 A, the interim fallback: `ListAttentionItems` and the governed, audited
 *   `ResolveAttentionItem`, which records a resolution once and moves nothing else; the guard on the
 *   table admits only that write; the open key is partial, so a resolved item can be raised again.
 * - The entitlement battery (invariant 6; OD-W10-12 A): deny by default, a revocation stops the next
 *   delivery, one key never covers another.
 * - The OD-W10-11 hook at its unresolved placeholder: no policy named, no version, no automatic move.
 */
const SECRET = 'eco005-signing-secret-0123456789abcdef-0123456789';
const INBOUND = 'eco005-inbound-secret-0123456789abcdef-0123456789';
const REPOSITORY_ROOT = findRepositoryRoot(process.cwd()) ?? '';
const CONTRACTS = loadEventContracts({ repositoryRoot: REPOSITORY_ROOT });
const RETRY = { maxAttempts: 3, backoffMs: [60_000, 120_000] } as const;

const runContext = (): JobRunContext =>
  Object.freeze({
    signal: new AbortController().signal,
    correlationId: randomUUID(),
    runBoundMs: 60_000,
    boundReached: () => false,
  });

interface OutboxRow {
  readonly id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload_json: Record<string, unknown>;
  readonly metadata_json: Record<string, unknown>;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
  readonly actor_type: 'user' | 'system';
  readonly actor_id: string;
  readonly market_id: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
}

const envelopeOf = (row: OutboxRow): EventEnvelope =>
  ({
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
  }) as unknown as EventEnvelope;

describe('FIX-ECO-005: the fallback, the entitlement battery and the OD-W10-11 hook against PostgreSQL', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const staff = { type: 'user' as const, userId: randomUUID() };
  const other = { type: 'user' as const, userId: randomUUID() };
  const variables = Array.from({ length: 40 }, () => freshVariable());
  const secrets: Record<string, string> = Object.fromEntries(
    variables.map((name) => [name, SECRET]),
  );
  const take = (): string => {
    const name = variables.shift();
    if (name === undefined) throw new Error('the variable pool is exhausted');
    return name;
  };
  let partner: ScriptedPartner;
  let outbox: Outbox;
  let app: EcosystemApplication;
  let worker: EcosystemWorker;
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });

  beforeAll(() => {
    partner = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        { secret: new SecretValue(INBOUND), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now: () => new Date(),
    });
    outbox = createOutbox({ contracts: CONTRACTS });
    app = composeEcosystemApplication({
      database: db(),
      logger,
      adapters: [partner],
      secrets,
      resolveDestination: () =>
        Promise.resolve([Object.freeze({ address: '93.184.216.34', family: 4 as const })]),
      outbox,
      partnerCallTimeoutMs: 200,
    });
    worker = createEcosystemWorker({
      database: db(),
      outbox,
      logger,
      adapters: [partner],
      secrets,
      partnerCallTimeoutMs: 200,
      jobs: { delivery: RETRY },
    });
  });

  const run = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, work);
  const tx = <T>(work: (t: Transaction) => Promise<T>): Promise<T> => run(() => inTx(work));
  const op = () => randomUUID();
  const rows = async <T>(sql: string, params: readonly unknown[] = []): Promise<T[]> =>
    db().transaction(async (t) => (await t.query(sql, params as never[])).rows as unknown as T[]);
  const eventsOf = async (aggregateId: string, eventType?: string): Promise<OutboxRow[]> =>
    (await readOutboxEvents(db(), { aggregateId }))
      .map((row) => row as unknown as OutboxRow)
      .filter((row) => eventType === undefined || row.event_type === eventType);
  const runJob = (name: string) =>
    run(() => {
      const job = worker.integrationJobs.find((candidate) => candidate.name === name);
      if (job === undefined) return Promise.reject(new Error(`no job ${name}`));
      return job.run(runContext());
    });
  const consume = (name: string, event: EventEnvelope) =>
    run(() =>
      db().transaction((t) =>
        consumeOnce(t, { consumer: name, event }, (claimTx) => {
          const consumer = worker.consumers.find((candidate) => candidate.name === name);
          if (consumer === undefined) throw new Error(`no consumer ${name}`);
          return consumer.handle(claimTx, event);
        }),
      ),
    );
  const deliveriesOfPartner = (partnerId: string) =>
    rows<{ id: string; event_type: string; state: string; attempts_made: number }>(
      `SELECT id, event_type, state, attempts_made FROM ecosystem.webhook_deliveries
       WHERE partner_id = $1 ORDER BY created_at, id`,
      [partnerId],
    );
  const integrationRow = (id: string) =>
    rows<{ state: string; version: number }>(
      'SELECT state, version FROM ecosystem.integrations WHERE id = $1',
      [id],
    ).then((r) => r[0]);
  /** Every event a partner's integration announced, as envelopes, newest last. */
  const lastEvent = async (integrationId: string, type: string): Promise<EventEnvelope> => {
    const found = (await eventsOf(integrationId, `fixora.ecosystem.${type}`)).at(-1);
    if (found === undefined) throw new Error(`no ${type}`);
    return envelopeOf(found);
  };

  /** One more ACTIVE integration (one signed endpoint) of `partnerId`. */
  async function operatingIntegration(partnerId: string) {
    const integration = await tx((t) =>
      app.commands.createIntegration(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        adapterKey: 'scripted-partner',
      }),
    );
    const integrationId = integration.aggregateId;
    const registered = await tx((t) =>
      app.commands.registerWebhookEndpoint(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: integration.data.version,
        url: 'https://hooks.acme-partner.com/in',
      }),
    );
    const signed = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: registered.data.version,
        add: {
          purpose: 'OUTBOUND_SIGNING',
          webhook_endpoint_id: registered.data.endpoints[0]?.id,
          variable_name: take(),
        },
      }),
    );
    const configured = await tx((t) =>
      app.commands.configureIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: signed.data.version,
      }),
    );
    partner.script('testConnection', answer.success({ healthy: true }));
    const tested = await tx((t) =>
      app.commands.testIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: configured.data.version,
      }),
    );
    const activated = await tx((t) =>
      app.commands.activateIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: tested.data.integration.version,
      }),
    );
    return { integrationId, version: activated.data.version };
  }

  /** A partner with an ACTIVE integration (one signed endpoint) and entitlements for `entitled`. */
  async function world(entitled: readonly string[]) {
    const created = await tx((t) =>
      app.commands.createPartner(t, {
        actor: staff,
        operationId: op(),
        partnerKey: freshLabel(),
        displayName: 'Scripted Partner',
      }),
    );
    const partnerId = created.aggregateId;
    const entitlements: Record<string, { id: string; version: number }> = {};
    for (const key of entitled) {
      const granted = await tx((t) =>
        app.commands.grantPartnerEntitlement(t, {
          actor: staff,
          operationId: op(),
          partnerId,
          entitlementKey: key,
          reasonCode: 'SCRIPTED_TEST',
        }),
      );
      entitlements[key] = { id: granted.aggregateId, version: granted.data.version };
    }
    const { integrationId, version } = await operatingIntegration(partnerId);
    return { partnerId, integrationId, entitlements, version };
  }

  const degrade = (integrationId: string, expectedVersion: number) =>
    tx((t) =>
      app.commands.degradeIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion,
        reasonCode: 'PARTNER_SLOW',
      }),
    );
  const recover = (integrationId: string, expectedVersion: number) =>
    tx((t) =>
      app.commands.recoverIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion,
        reasonCode: 'PARTNER_BACK',
      }),
    );
  const revoke = (partnerId: string, entitlement: { id: string; version: number }) =>
    tx((t) =>
      app.commands.revokePartnerEntitlement(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        entitlementId: entitlement.id,
        reasonCode: 'PARTNER_OFFBOARDED',
        expectedVersion: entitlement.version,
      }),
    );
  /**
   * Every pending delivery that will be attempted acknowledged, so the next test starts with none
   * due. A delivery whose integration no longer operates or whose entitlement was revoked is refused
   * before any call, so it gets no scripted answer (one left over would answer a later test).
   */
  const drain = async () => {
    const [due] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM ecosystem.webhook_deliveries d
         JOIN ecosystem.integrations i ON i.id = d.integration_id
         JOIN ecosystem.partner_entitlements e ON e.id = d.partner_entitlement_id
        WHERE d.state = 'PENDING' AND i.state IN ('ACTIVE', 'DEGRADED') AND e.revoked_at IS NULL`,
    );
    const scripted = due?.n ?? 0;
    const before = partner.calls.deliver;
    partner.script('deliver', ...Array.from({ length: scripted }, () => answer.success(200)));
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(partner.calls.deliver - before).toBe(scripted);
  };

  /** One open attention item of a fresh partner, raised as the jobs raise it. */
  async function openItem(reason = 'TEST_REFUSED') {
    const w = await world([]);
    const raised = await tx((t) =>
      attentionItemRepository.raiseAttentionItem(t, {
        kind: 'PARTNER_HEALTH_CHECK_FAILED',
        partnerId: w.partnerId,
        integrationId: w.integrationId,
        subjectId: w.integrationId,
        reasonCode: reason,
        raisedAt: new Date(),
      }),
    );
    return { ...w, itemId: raised.item.id };
  }
  const resolve = (itemId: string, actor = staff, code: unknown = 'PARTNER_CONTACTED') =>
    tx((t) =>
      app.commands.resolveAttentionItem(t, {
        actor,
        attentionItemId: itemId,
        resolutionCode: code,
      }),
    );
  const listAll = async (state: 'OPEN' | 'RESOLVED') => {
    const ids: string[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await app.queries.listAttentionItems({
        limit: 50,
        state,
        ...(after === undefined ? {} : { after }),
      });
      ids.push(...page.items.map((item) => item.id));
      if (page.next_after === null) return ids;
      after = page.next_after;
    }
  };

  // ---- OD-W10-14 A: the list and the resolution ----------------------------------------------

  test('OD-W10-14: an open item is listed OPEN; resolving it records the resolution once, audits it and moves nothing else', async () => {
    const w = await openItem();
    expect(await listAll('OPEN')).toContain(w.itemId);
    const before = await integrationRow(w.integrationId);
    const eventsBefore = (await eventsOf(w.integrationId)).length;
    const resolved = await resolve(w.itemId);
    expect(resolved.outcome).toBe('changed');
    expect(resolved.data).toMatchObject({
      id: w.itemId,
      kind: 'PARTNER_HEALTH_CHECK_FAILED',
      state: 'RESOLVED',
      resolution_code: 'PARTNER_CONTACTED',
    });
    expect(Object.keys(resolved.data)).not.toContain('resolved_by');
    // nothing else moved: the integration, its events and the item's own outbox (none)
    expect(await integrationRow(w.integrationId)).toEqual(before);
    expect(await eventsOf(w.integrationId)).toHaveLength(eventsBefore);
    expect(await eventsOf(w.itemId)).toEqual([]);
    const audit = (await readAuditEvents(db(), { actorId: staff.userId })).filter(
      (row) => row.action === ATTENTION_RESOLVED_ACTION && row.resource_id === w.itemId,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.resource_type).toBe('attention_item');
    expect(audit[0]?.after_summary).toMatchObject({
      state: 'RESOLVED',
      kind: 'PARTNER_HEALTH_CHECK_FAILED',
      reason_code: 'TEST_REFUSED',
      resolution_code: 'PARTNER_CONTACTED',
      partner_id: w.partnerId,
    });
    expect(await listAll('OPEN')).not.toContain(w.itemId);
    expect(await listAll('RESOLVED')).toContain(w.itemId);
  });

  test('OD-W10-14: a second resolution is ECOSYSTEM_ATTENTION_ITEM_RESOLVED, an unknown id NOT_FOUND, a malformed code INTEGRATION_REQUEST_INVALID; none writes', async () => {
    const w = await openItem();
    const refusedCode = await appRejection(resolve(w.itemId, staff, 'not a code'));
    expect(refusedCode.code).toBe('INTEGRATION_REQUEST_INVALID');
    await resolve(w.itemId);
    const again = await appRejection(resolve(w.itemId, other));
    expect(again.code).toBe('ECOSYSTEM_ATTENTION_ITEM_RESOLVED');
    expect((await appRejection(resolve(randomUUID()))).code).toBe(
      'ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND',
    );
    expect(
      (await readAuditEvents(db(), { actorId: other.userId })).filter(
        (row) => row.action === ATTENTION_RESOLVED_ACTION,
      ),
    ).toEqual([]);
    const [row] = await rows<{ resolved_by: string }>(
      'SELECT resolved_by FROM ecosystem.attention_items WHERE id = $1',
      [w.itemId],
    );
    expect(row?.resolved_by).toBe(staff.userId);
  });

  test('OD-W10-14 D-7: two staff members resolving at once: exactly one resolves, the other is refused', async () => {
    const w = await openItem();
    const outcomes = await Promise.allSettled([resolve(w.itemId), resolve(w.itemId, other)]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.find((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(refused?.reason).toMatchObject({
      code: 'ECOSYSTEM_ATTENTION_ITEM_RESOLVED',
    });
  });

  test('OD-W10-14 D-4: once resolved, the same kind, subject and reason is raised again as a new open item; while open it is not', async () => {
    const w = await openItem();
    const raise = () =>
      tx((t) =>
        attentionItemRepository.raiseAttentionItem(t, {
          kind: 'PARTNER_HEALTH_CHECK_FAILED',
          partnerId: w.partnerId,
          integrationId: w.integrationId,
          subjectId: w.integrationId,
          reasonCode: 'TEST_REFUSED',
          raisedAt: new Date(),
        }),
      );
    const whileOpen = await raise();
    expect(whileOpen).toMatchObject({ raised: false, item: { id: w.itemId } });
    await resolve(w.itemId);
    const again = await raise();
    expect(again.raised).toBe(true);
    expect(again.item.id).not.toBe(w.itemId);
    expect(again.item.resolvedAt).toBeNull();
    expect((await raise()).item.id).toBe(again.item.id);
  });

  test('OD-W10-14 D-3: the table admits only the one resolution of an open item; any other change, DELETE and TRUNCATE are refused', async () => {
    const w = await openItem();
    const update = (sql: string) =>
      refusal(inTx((t) => t.query(sql, [w.itemId, staff.userId] as never[])));
    for (const sql of [
      `UPDATE ecosystem.attention_items SET reason_code = 'OTHER' WHERE id = $1 AND $2::uuid IS NOT NULL`,
      `UPDATE ecosystem.attention_items SET resolved_at = now(), resolved_by = $2, resolution_code = 'X',
         subject_id = gen_random_uuid() WHERE id = $1`,
    ]) {
      expect((await update(sql)).constraint).toBe('attention_items_resolved_once');
    }
    // the resolution columns are all or none
    expect(
      (
        await update(
          `UPDATE ecosystem.attention_items SET resolved_at = now() WHERE id = $1 AND $2::uuid IS NOT NULL`,
        )
      ).constraint,
    ).toBe('attention_items_resolution_check');
    await resolve(w.itemId);
    expect(
      (
        await update(
          `UPDATE ecosystem.attention_items SET resolution_code = 'CHANGED_MIND' WHERE id = $1 AND $2::uuid IS NOT NULL`,
        )
      ).constraint,
    ).toBe('attention_items_resolved_once');
    expect(
      (
        await refusal(
          inTx((t) => t.query('DELETE FROM ecosystem.attention_items WHERE id = $1', [w.itemId])),
        )
      ).constraint,
    ).toBe('attention_items_append_only');
    expect(
      (await refusal(inTx((t) => t.query('TRUNCATE ecosystem.attention_items')))).constraint,
    ).toBe('attention_items_append_only');
  });

  test('OD-W10-14 D-8: the list pages by its cursor to the end, each item once; an unknown cursor or state is refused', async () => {
    for (let i = 0; i < 3; i += 1) await openItem(`TEST_PAGE_${String(i)}`);
    const all = await listAll('OPEN');
    const paged: string[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await app.queries.listAttentionItems({
        limit: 2,
        ...(after === undefined ? {} : { after }),
      });
      paged.push(...page.items.map((item) => item.id));
      if (page.next_after === null) break;
      after = page.next_after;
    }
    expect(paged).toEqual(all);
    expect(new Set(paged).size).toBe(paged.length);
    expect(
      (await appRejection(app.queries.listAttentionItems({ limit: 5, after: randomUUID() }))).code,
    ).toBe('INTEGRATION_REQUEST_INVALID');
    expect(
      (await appRejection(app.queries.listAttentionItems({ limit: 5, state: 'CLOSED' }))).code,
    ).toBe('INTEGRATION_REQUEST_INVALID');
  });

  // ---- the entitlement battery (invariant 6; OD-W10-12 A) -------------------------------------

  /**
   * Each health event consumed while some integration of the partner still operates, so the only
   * thing between the event and a delivery is the entitlement check: the activation before the
   * degrade, the degrade before the disable, and the disable with a second ACTIVE integration of the
   * same partner to deliver to.
   */
  async function everyHealthEvent(entitled: readonly string[]) {
    const w = await world(entitled);
    const other = await operatingIntegration(w.partnerId);
    await consume(
      DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED,
      await lastEvent(w.integrationId, 'integration_activated'),
    );
    const degraded = await degrade(w.integrationId, w.version);
    await consume(
      DELIVERY_CONSUMERS.INTEGRATION_DEGRADED,
      await lastEvent(w.integrationId, 'integration_degraded'),
    );
    await tx((t) =>
      app.commands.disableIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: w.integrationId,
        expectedVersion: degraded.data.version,
        reasonCode: 'PARTNER_GONE',
      }),
    );
    expect(await integrationRow(other.integrationId)).toMatchObject({ state: 'ACTIVE' });
    await consume(
      DELIVERY_CONSUMERS.INTEGRATION_DISABLED,
      await lastEvent(w.integrationId, 'integration_disabled'),
    );
    return { ...w, otherIntegrationId: other.integrationId };
  }

  test('entitlement, deny by default: a partner entitled to nothing gets no delivery for any exposed event, though an integration operates at each', async () => {
    const w = await everyHealthEvent([]);
    expect(await deliveriesOfPartner(w.partnerId)).toEqual([]);
  });

  test('entitlement, the positive control of deny by default: the same events with every key granted deliver each one', async () => {
    const w = await everyHealthEvent([
      'INTEGRATION_ACTIVATED',
      'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED',
    ]);
    // the activation and the degrade reach both integrations' endpoints; the disable only the other
    const types = (await deliveriesOfPartner(w.partnerId)).map((d) => d.event_type).sort();
    expect(types).toEqual([
      'INTEGRATION_ACTIVATED',
      'INTEGRATION_ACTIVATED',
      'INTEGRATION_DEGRADED',
      'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED',
    ]);
    await drain();
  });

  test('entitlement, a revocation stops the next delivery: the next event creates none, and a delivery created before it is refused at its attempt without a call', async () => {
    const w = await world(['INTEGRATION_DEGRADED']);
    const entitlement = w.entitlements.INTEGRATION_DEGRADED;
    if (entitlement === undefined) throw new Error('no entitlement');
    // delivered while current
    const first = await degrade(w.integrationId, w.version);
    await consume(
      DELIVERY_CONSUMERS.INTEGRATION_DEGRADED,
      await lastEvent(w.integrationId, 'integration_degraded'),
    );
    await drain();
    expect((await deliveriesOfPartner(w.partnerId)).map((d) => d.state)).toEqual(['ACKNOWLEDGED']);
    // a second event's delivery is created, then the entitlement is revoked before its attempt
    const recovered = await recover(w.integrationId, first.data.version);
    const second = await degrade(w.integrationId, recovered.data.version);
    await consume(
      DELIVERY_CONSUMERS.INTEGRATION_DEGRADED,
      await lastEvent(w.integrationId, 'integration_degraded'),
    );
    await revoke(w.partnerId, entitlement);
    const calls = partner.calls.deliver;
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(partner.calls.deliver).toBe(calls);
    const [, refused] = await deliveriesOfPartner(w.partnerId);
    expect(refused).toMatchObject({ state: 'FAILED_FINAL', attempts_made: 0 });
    const [failed] = await eventsOf(refused?.id ?? '', 'fixora.ecosystem.webhook_delivery_failed');
    expect(failed?.payload_json).toMatchObject({ final_reason: 'NOT_DELIVERABLE' });
    // the person who must look at it finds it in the fallback list
    const open = (await app.queries.listAttentionItems({ limit: 50 })).items;
    expect(open).toContainEqual(
      expect.objectContaining({ kind: 'DELIVERY_FAILED_FINAL', subject_id: refused?.id }),
    );
    // and the next event after the revocation creates nothing at all
    const again = await recover(w.integrationId, second.data.version);
    await degrade(w.integrationId, again.data.version);
    await consume(
      DELIVERY_CONSUMERS.INTEGRATION_DEGRADED,
      await lastEvent(w.integrationId, 'integration_degraded'),
    );
    expect(await deliveriesOfPartner(w.partnerId)).toHaveLength(2);
  });

  test('entitlement, one key never covers another: an activation entitlement delivers the activation only; a test entitlement covers no health event', async () => {
    const w = await everyHealthEvent(['INTEGRATION_ACTIVATED', 'WEBHOOK_TEST']);
    // the activation reaches both integrations' endpoints; the degrade and the disable none
    expect((await deliveriesOfPartner(w.partnerId)).map((d) => d.event_type)).toEqual([
      'INTEGRATION_ACTIVATED',
      'INTEGRATION_ACTIVATED',
    ]);
    await drain();
  });

  // ---- OD-W10-11: the policy hook at its placeholder ------------------------------------------

  test('OD-W10-11 policy version: no policy is named and none is versioned; repeated failed health checks raise one item and never move the integration', async () => {
    expect(INTEGRATION_HEALTH_POLICY).toEqual({ policyName: null, decision: 'OD-W10-11' });
    expect(Object.keys(INTEGRATION_HEALTH_POLICY)).not.toContain('policyVersion');
    expect(automaticHealthMovePermitted()).toBe(false);
    const w = await world([]);
    const before = await integrationRow(w.integrationId);
    for (let i = 0; i < 4; i += 1) {
      // the job probes every operating integration of the suite: one refusal each
      const [operating] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM ecosystem.integrations WHERE state IN ('ACTIVE', 'DEGRADED')`,
      );
      partner.script(
        'testConnection',
        ...Array.from({ length: operating?.n ?? 0 }, () => answer.success({ healthy: false })),
      );
      await runJob(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.name);
    }
    expect(await integrationRow(w.integrationId)).toEqual(before);
    const items = (await app.queries.listAttentionItems({ limit: 50 })).items.filter(
      (item) => item.subject_id === w.integrationId,
    );
    expect(items).toEqual([
      expect.objectContaining({ kind: 'PARTNER_HEALTH_CHECK_FAILED', reason_code: 'TEST_REFUSED' }),
    ]);
    // no policy decision was written for it: the job's only audit row on the integration is the
    // one attention item raised (no state move, no decision record), and no degrade event exists
    const automation = await readAuditEvents(db(), {
      actorId: systemActorId(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.actor),
    });
    expect(
      automation.filter((row) => row.resource_id === w.integrationId).map((row) => row.action),
    ).toEqual(['ecosystem.attention-item.raised']);
    expect(
      (await eventsOf(w.integrationId)).filter(
        (e) => e.event_type === 'fixora.ecosystem.integration_degraded',
      ),
    ).toEqual([]);
  });
});
