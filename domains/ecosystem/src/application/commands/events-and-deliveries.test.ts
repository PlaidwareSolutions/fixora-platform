import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Transaction } from '@fixora/platform-database';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import type { JobRunContext } from '@fixora/platform-scheduler';
import { describe, expect, test } from 'vitest';

import { ECOSYSTEM_EVENTS } from '../../contracts/events.js';
import { failDelivery, dispatchDelivery } from '../../domain/state-machines/delivery-operations.js';
import { at, delivery, integration } from '../../domain/state-machines/fixtures.test-support.js';
import { configureIntegration } from '../../domain/state-machines/integration-operations.js';
import { ENTITLEMENT_KEYS, EXPOSABLE_EVENT_KEYS } from '../../domain/value-objects/vocabulary.js';
import { EVENT_OF_RECORD, NO_EVENT } from '../ports/transition-sink.js';
import {
  integrationActivatedEvent,
  integrationConfiguredEvent,
  webhookDeliveryFailedEvent,
} from './ecosystem-events.js';
import {
  type DeliveryConsumerRuntime,
  PARTNER_INTEGRATIONS_LIMIT,
  createDeliveriesForEvent,
} from './delivery-consumers.js';
import { runPerIntegration } from './jobs.js';
import { createOutboxTransitionSink } from './outbox-sink.js';
import { assertPartnerBody, partnerWebhookBody, partnerWebhookBytes } from './partner-webhook.js';

/**
 * FIX-ECO-004, hermetic: the event table, the builders' refusals, the partner contract, the outbox
 * writer's order and its fail-closed table, and the integration lane's per-integration grouping.
 */
const context = { actor: { type: 'user' as const, id: randomUUID() } };
const TX = {
  query: () => Promise.reject(new Error('no statement here')),
} as unknown as Transaction;

describe('the event table (plan D-1)', () => {
  test('every record of every operation names a section 9 event or NO_EVENT', () => {
    const names = new Set(ECOSYSTEM_EVENTS.map((e) => e.constant));
    for (const [key, event] of Object.entries(EVENT_OF_RECORD)) {
      expect(event === NO_EVENT || names.has(event), key).toBe(true);
    }
    expect(EVENT_OF_RECORD['WebhookDelivery:failDelivery']).toBe('WEBHOOK_DELIVERY_FAILED');
    expect(EVENT_OF_RECORD['WebhookDelivery:refuseDeliveryBeforeSend']).toBe(
      'WEBHOOK_DELIVERY_FAILED',
    );
    expect(EVENT_OF_RECORD['WebhookDelivery:abandonDelivery']).toBe('WEBHOOK_DELIVERY_FAILED');
    expect(EVENT_OF_RECORD['WebhookDelivery:acknowledgeDelivery']).toBe(NO_EVENT);
  });

  test('exposed: the three health events and the test event only (OD-W10-04 A; G-ECO-001-2)', () => {
    expect([...EXPOSABLE_EVENT_KEYS]).toEqual([
      'INTEGRATION_ACTIVATED',
      'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED',
      'WEBHOOK_TEST',
    ]);
    for (const key of EXPOSABLE_EVENT_KEYS) expect(ENTITLEMENT_KEYS).toContain(key);
  });

  test('every registered payload schema admits no free string: uuids, closed lists, integers, booleans and instants only (G-ECO-DEL-1)', () => {
    const directory = fileURLToPath(
      new URL('../../../../../contracts/events/ecosystem/', import.meta.url),
    );
    const schemas = readdirSync(directory).filter((name) => name.endsWith('.schema.json'));
    expect(schemas).toHaveLength(8);
    for (const name of schemas) {
      const schema = JSON.parse(readFileSync(`${directory}${name}`, 'utf8')) as {
        properties: Record<string, Record<string, unknown>>;
      };
      for (const [field, spec] of Object.entries(schema.properties)) {
        if (spec.type !== 'string') continue;
        const closed =
          Array.isArray(spec.enum) ||
          spec.format === 'uuid' ||
          spec.format === 'date-time' ||
          spec.$ref !== undefined;
        expect(closed, `${name} ${field}`).toBe(true);
      }
    }
  });
});

describe('the builders refuse a row that does not show the fact (plan D-1)', () => {
  test('INTEGRATION_CONFIGURED needs the CONFIGURED row and a move from DRAFT, FAILED or DISABLED', () => {
    const draft = integration('DRAFT');
    const moved = configureIntegration(draft).transition;
    const saved = { ...draft, state: 'CONFIGURED' as const, version: draft.version + 1 };
    const event = integrationConfiguredEvent(context, moved, saved);
    expect(event.payload).toMatchObject({ previous_state: 'DRAFT', integration_id: draft.id });
    expect(() => integrationConfiguredEvent(context, moved, draft)).toThrow(TypeError);
    expect(() => integrationActivatedEvent(context, moved, saved)).toThrow(TypeError);
    expect(() =>
      integrationConfiguredEvent(context, { ...moved, aggregateId: randomUUID() }, saved),
    ).toThrow(/another integration/);
  });

  test('WEBHOOK_DELIVERY_FAILED needs a FAILED_FINAL row, a final reason and the escalation', () => {
    const sent = delivery('SENT');
    const failed = failDelivery(sent, { kind: 'REJECTED', reason: 'STATUS', status: 400 }, 1, {
      maxAttempts: 3,
    }).transition;
    const row = { ...sent, state: 'FAILED_FINAL' as const, stateChangedAt: at };
    const event: OutboxEventInput = webhookDeliveryFailedEvent(context, failed, row);
    expect(event.payload).toMatchObject({
      final_reason: 'PARTNER_REJECTED',
      escalate: true,
      event_type: 'INTEGRATION_DEGRADED',
    });
    expect(Object.keys(event.payload).sort()).toEqual([
      'attempts_made',
      'escalate',
      'event_type',
      'failed_at',
      'final_reason',
      'integration_id',
      'partner_id',
      'webhook_delivery_id',
    ]);
    expect(() => webhookDeliveryFailedEvent(context, failed, sent)).toThrow(TypeError);
    const unescalated = Object.fromEntries(
      Object.entries(failed).filter(([key]) => key !== 'escalate'),
    ) as unknown as typeof failed;
    expect(() => webhookDeliveryFailedEvent(context, unescalated, row)).toThrow(/escalation/);
    expect(() =>
      webhookDeliveryFailedEvent(context, failed, { ...row, eventType: 'PARTNER_CREATED' }),
    ).toThrow(/never exposed/);
  });
});

describe('the partner contract, version 1 (plan D-6, D-7)', () => {
  const row = delivery('PENDING');

  test('the body is rebuilt from ids, the key and one instant, in a fixed order; the bytes are stable', () => {
    const body = partnerWebhookBody(row);
    expect(Object.keys(body)).toEqual([
      'contract',
      'contract_version',
      'delivery_id',
      'event_id',
      'event_type',
      'occurred_at',
      'data',
    ]);
    expect(body.data).toEqual({ partner_id: row.partnerId, integration_id: row.integrationId });
    expect(
      Buffer.from(partnerWebhookBytes(row)).equals(Buffer.from(partnerWebhookBytes(row))),
    ).toBe(true);
  });

  test('anything else is refused: an extra field, free text, an unexposed key, a missing subject', () => {
    const body = partnerWebhookBody(row);
    expect(() => {
      assertPartnerBody({ ...body, note: 'hello' });
    }).toThrow(TypeError);
    expect(() => {
      assertPartnerBody({ ...body, event_type: 'PARTNER_CREATED' });
    }).toThrow(TypeError);
    expect(() => {
      assertPartnerBody({ ...body, data: { ...body.data, integration_id: 'Kitchen sink' } });
    }).toThrow(TypeError);
    expect(() => {
      assertPartnerBody({ ...body, data: { ...body.data, household_id: randomUUID() } });
    }).toThrow(TypeError);
    expect(() => partnerWebhookBody({ ...row, subjectIntegrationId: null })).toThrow(/no subject/);
  });
});

describe('the outbox writer (plan D-1, D-14)', () => {
  const readers = (overrides: Record<string, unknown> = {}) =>
    ({
      partners: { loadPartner: () => Promise.resolve(undefined) },
      integrations: { loadIntegration: () => Promise.resolve(undefined) },
      identifiers: { loadExternalIdentifier: () => Promise.resolve(undefined) },
      catalog: { loadCatalogReference: () => Promise.resolve(undefined) },
      deliveries: { loadDelivery: () => Promise.resolve(undefined) },
      attention: { raiseAttentionItem: () => Promise.reject(new Error('not expected')) },
      ...overrides,
    }) as never;

  test('a record the table does not hold is a TypeError; a NO_EVENT record appends nothing', async () => {
    const appended: unknown[] = [];
    const sink = createOutboxTransitionSink({
      outbox: {
        append: (_tx: unknown, e: unknown) => Promise.resolve(void appended.push(e)),
      } as never,
      readers: readers(),
      audit: () => Promise.resolve(),
    });
    const sent = dispatchDelivery(delivery('PENDING')).transition;
    await sink.record(TX, [sent], { operation: 'x', actor: context.actor });
    expect(appended).toEqual([]);
    await expect(
      sink.record(TX, [{ ...sent, operation: 'inventedOperation' }], {
        operation: 'x',
        actor: context.actor,
      }),
    ).rejects.toThrow(/no entry in the event table/);
  });

  test('a FAILED_FINAL record appends its event, then raises the attention item; an append failure raises nothing', async () => {
    const sent = delivery('SENT');
    const failed = failDelivery(sent, { kind: 'REJECTED', reason: 'STATUS', status: 400 }, 1, {
      maxAttempts: 3,
    }).transition;
    const row = { ...sent, state: 'FAILED_FINAL' as const };
    const order: string[] = [];
    const raised: unknown[] = [];
    const sink = createOutboxTransitionSink({
      outbox: {
        append: () => {
          order.push('append');
          return Promise.resolve();
        },
      } as never,
      readers: readers({
        deliveries: { loadDelivery: () => Promise.resolve(row) },
        attention: {
          raiseAttentionItem: (_tx: unknown, item: unknown) => {
            order.push('raise');
            raised.push(item);
            return Promise.resolve({
              item: {
                id: randomUUID(),
                kind: 'DELIVERY_FAILED_FINAL',
                reasonCode: 'PARTNER_REJECTED',
              },
              raised: true,
            });
          },
        },
      }),
      audit: () => {
        order.push('audit');
        return Promise.resolve();
      },
    });
    await sink.record(TX, [failed], { operation: 'x', actor: context.actor });
    expect(order).toEqual(['append', 'raise', 'audit']);
    expect(raised).toEqual([
      expect.objectContaining({
        kind: 'DELIVERY_FAILED_FINAL',
        subjectId: sent.id,
        reasonCode: 'PARTNER_REJECTED',
      }),
    ]);
    const failing = createOutboxTransitionSink({
      outbox: { append: () => Promise.reject(new Error('down')) },
      readers: readers({ deliveries: { loadDelivery: () => Promise.resolve(row) } }),
      audit: () => Promise.reject(new Error('not expected')),
    });
    await expect(
      failing.record(TX, [failed], { operation: 'x', actor: context.actor }),
    ).rejects.toThrow('down');
  });
});

describe('the integration lane groups work by integration (plan D-13)', () => {
  const runContext = (stopAfter = Infinity): JobRunContext => {
    let checks = 0;
    return {
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 1000,
      boundReached: () => (checks += 1) > stopAfter,
    };
  };

  test('one unit at a time per integration, at most `parallel` integrations at once', async () => {
    const items = ['a', 'a', 'a', 'b', 'b', 'c', 'd'].map((integrationId, i) => ({
      integrationId,
      i,
    }));
    const running = new Map<string, number>();
    let peak = 0;
    let peakPerIntegration = 0;
    const done: number[] = [];
    await runPerIntegration(
      items,
      (item) => item.integrationId,
      2,
      runContext(),
      async (item) => {
        running.set(item.integrationId, (running.get(item.integrationId) ?? 0) + 1);
        peak = Math.max(peak, [...running.values()].filter((n) => n > 0).length);
        peakPerIntegration = Math.max(peakPerIntegration, ...running.values());
        await new Promise((resolve) => setTimeout(resolve, 5));
        running.set(item.integrationId, (running.get(item.integrationId) ?? 1) - 1);
        done.push(item.i);
      },
    );
    expect(done.sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(2);
    expect(peakPerIntegration).toBe(1);
  });

  test('a slow integration does not hold up another one', async () => {
    const finished: string[] = [];
    await runPerIntegration(
      [{ id: 'slow' }, { id: 'fast' }, { id: 'fast' }],
      (item) => item.id,
      2,
      runContext(),
      async (item) => {
        await new Promise((resolve) => setTimeout(resolve, item.id === 'slow' ? 50 : 1));
        finished.push(item.id);
      },
    );
    expect(finished).toEqual(['fast', 'fast', 'slow']);
  });

  test("round robin: every integration's first unit before any second; a stopped integration waits for the next run (review round 2)", async () => {
    const order: string[] = [];
    await runPerIntegration(
      ['hang-a', 'hang-a', 'hang-b', 'hang-b', 'ok', 'ok'].map((id) => ({ id })),
      (item) => item.id,
      1,
      runContext(),
      (item) => {
        order.push(item.id);
        return Promise.resolve(item.id.startsWith('hang') ? 'stop-integration' : 'continue');
      },
    );
    expect(order).toEqual(['hang-a', 'hang-b', 'ok', 'ok']);
  });

  test('round robin without any stop: a, b, c, a, b, a', async () => {
    const order: string[] = [];
    await runPerIntegration(
      ['a', 'a', 'a', 'b', 'b', 'c'].map((id) => ({ id })),
      (item) => item.id,
      1,
      runContext(),
      (item) => Promise.resolve(void order.push(item.id)),
    );
    expect(order).toEqual(['a', 'b', 'c', 'a', 'b', 'a']);
  });

  test('the run stops between units at its bound and says so', async () => {
    const seen: number[] = [];
    const interrupted = await runPerIntegration(
      [1, 2, 3, 4],
      () => 'one',
      4,
      runContext(2),
      (item) => Promise.resolve(void seen.push(item)),
    );
    expect(interrupted).toBe(true);
    expect(seen).toEqual([1, 2]);
  });
});

describe('the partner contract file matches the builder (plan D-6)', () => {
  const directory = fileURLToPath(
    new URL('../../../../../contracts/schemas/partner-webhooks/', import.meta.url),
  );
  const schema = JSON.parse(readFileSync(`${directory}partner-webhook.v1.schema.json`, 'utf8')) as {
    required: string[];
    properties: Record<string, { enum?: string[]; required?: string[] }>;
  };
  const examples = JSON.parse(
    readFileSync(`${directory}partner-webhook.v1.examples.json`, 'utf8'),
  ) as unknown[];

  test('the schema names the keys the builder writes, in order, and the exposed keys', () => {
    expect(schema.required).toEqual(Object.keys(partnerWebhookBody(delivery('PENDING'))));
    expect(schema.properties.event_type?.enum).toEqual([...EXPOSABLE_EVENT_KEYS]);
    expect(schema.properties.data?.required).toEqual(['partner_id', 'integration_id']);
  });

  test('every example is a body the guard accepts', () => {
    expect(examples.length).toBeGreaterThanOrEqual(1);
    for (const example of examples)
      expect(() => {
        assertPartnerBody(example);
      }).not.toThrow();
  });
});

describe('the delivery consumer reads the entitlement FOR SHARE (plan D-8; FIX-ECO-001 hand-off)', () => {
  test("the current entitlement is read with { lock: 'share' } in the consumer's transaction; none: nothing created", async () => {
    const partnerId = randomUUID();
    const integrationId = randomUUID();
    const reads: unknown[][] = [];
    const runtime = {
      integrations: {
        loadIntegration: () => Promise.resolve({ id: integrationId, partnerId }),
        listOperatingIntegrations: () => Promise.reject(new Error('not reached')),
        listWebhookEndpoints: () => Promise.reject(new Error('not reached')),
      },
      entitlements: {
        findCurrentEntitlement: (...args: unknown[]) => {
          reads.push(args);
          return Promise.resolve(undefined);
        },
      },
      deliveries: { createDeliveryForEvent: () => Promise.reject(new Error('not reached')) },
    } as unknown as DeliveryConsumerRuntime;
    const event = {
      event_id: randomUUID(),
      event_type: 'INTEGRATION_DEGRADED',
      occurred_at: at.toISOString(),
      payload: { partner_id: partnerId, integration_id: integrationId },
    } as never;
    const result = await createDeliveriesForEvent(runtime, TX, 'INTEGRATION_DEGRADED', event);
    expect(result).toEqual({ effect: 'skipped', created: 0 });
    expect(reads).toEqual([[TX, partnerId, 'INTEGRATION_DEGRADED', { lock: 'share' }]]);
  });
});

describe("the delivery consumer reads every page of the partner's integrations (review round 1, item 5)", () => {
  test('a partner with more operating integrations than a page gets a delivery on each of them', async () => {
    const partnerId = randomUUID();
    const total = PARTNER_INTEGRATIONS_LIMIT * 2 + 3;
    const all = Array.from({ length: total }, (_, i) => ({
      id: randomUUID(),
      partnerId,
      createdAt: new Date(at.getTime() + i),
    }));
    const pages: unknown[] = [];
    const created: string[] = [];
    const runtime = {
      integrations: {
        loadIntegration: () => Promise.resolve(all[0]),
        listOperatingIntegrations: (
          _tx: unknown,
          query: { limit: number; after?: { id: string } },
        ) => {
          pages.push(query.after?.id ?? null);
          const start =
            query.after === undefined ? 0 : all.findIndex((i) => i.id === query.after?.id) + 1;
          return Promise.resolve(all.slice(start, start + query.limit));
        },
        listWebhookEndpoints: (_tx: unknown, integrationId: string) =>
          Promise.resolve([{ id: `endpoint-${integrationId}`, retiredAt: null }]),
      },
      entitlements: {
        findCurrentEntitlement: () =>
          Promise.resolve({
            id: randomUUID(),
            partnerId,
            entitlementKey: 'INTEGRATION_DEGRADED',
            revokedAt: null,
            revokedByUserId: null,
          }),
      },
      deliveries: {
        createDeliveryForEvent: (_tx: unknown, input: { integrationId: string }) => {
          created.push(input.integrationId);
          return Promise.resolve({ created: true });
        },
      },
    } as unknown as DeliveryConsumerRuntime;
    const event = {
      event_id: randomUUID(),
      event_type: 'INTEGRATION_DEGRADED',
      occurred_at: at.toISOString(),
      payload: { partner_id: partnerId, integration_id: all[0]?.id },
    } as never;
    const result = await createDeliveriesForEvent(runtime, TX, 'INTEGRATION_DEGRADED', event);
    expect(result).toEqual({ effect: 'applied', created: total });
    expect(created).toEqual(all.map((i) => i.id));
    expect(pages).toHaveLength(3);
  });
});

describe('the delivery consumer never calls a partner (invariant 4; plan D-13)', () => {
  const source = readFileSync(
    fileURLToPath(new URL('./delivery-consumers.ts', import.meta.url)),
    'utf8',
  );
  // comments and string literals out: a consumer name such as `ecosystem.deliver-...` is not a call
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const bare = code.replace(/'[^'\n]*'/g, "''");

  test('it imports no partner port, adapter, partner call or delivery runner', () => {
    const imported = [...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
    expect(imported.sort()).toEqual([
      '../../contracts/events.js',
      '../../domain/aggregates/model.js',
      '../../domain/state-machines/invariant-rules.js',
      '../../domain/value-objects/checks.js',
      '../../domain/value-objects/vocabulary.js',
      '@fixora/event-types',
      '@fixora/platform-database',
      '@fixora/platform-idempotency',
      '@fixora/platform-observability',
      '@fixora/shared-types',
    ]);
  });

  test('its runtime holds no adapter and its code names no partner call', () => {
    expect(bare).not.toMatch(
      /\b(adapter|PartnerPort|deliver|testConnection|fetchCatalogPage|attemptDelivery)\b/,
    );
  });
});
