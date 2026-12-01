import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  providerFailure,
} from '@fixora/platform-adapters';
import type { PartnerPort } from '@fixora/platform-integrations';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import {
  ECOSYSTEM_PERMISSIONS,
  EVENT_OF_RECORD,
  INTEGRATION_APPLICATION_ERRORS,
  PENDING_TRANSITION_SINK,
  composeEcosystemApplication,
} from '../../contracts/application.js';
import {
  at,
  credentialReference,
  integration,
} from '../../domain/state-machines/fixtures.test-support.js';
import {
  redactEndpointUrl,
  toIntegrationStatusDto,
  toIntegrationSummaryDto,
  toPage,
  toReferenceDto,
} from '../queries/dto.js';
import { createInboundWebhookRecorder } from './inbound-webhook.js';

const NO_OUTBOX = Object.freeze({
  append: () => Promise.reject(new Error('this suite appends no event')),
}) as unknown as Outbox;
import { adapterOf, fetchCatalogPage, probeConnection } from './partner-calls.js';
import { type EcosystemRuntime, isResolvable } from './runtime.js';

/**
 * The pure parts of FIX-ECO-002 (plan section 8): the probe classification (D-6: ambiguity is never
 * a pass), the catalogue page check, the credential resolution that never lets a message out (D-9),
 * the DTOs that never carry a variable name, the closed error list and the composition defaults.
 */
const LABELS = { provider: 'scripted-partner', operation: 'testConnection' };
const VARIABLE = 'INTEGRATION_SECRET_NEEDLE_7F3A';

function runtimeWith(overrides: Partial<EcosystemRuntime> = {}): EcosystemRuntime {
  return { partnerCallTimeoutMs: 50, secrets: {}, ...overrides } as unknown as EcosystemRuntime;
}

function port(testConnection: () => Promise<unknown>, fetchPage?: () => Promise<unknown>) {
  return {
    adapterKey: 'scripted-partner',
    testConnection,
    fetchCatalogPage: fetchPage ?? (() => Promise.reject(new Error('unused'))),
  } as unknown as PartnerPort;
}

describe('D-6: the connection test is classified, and only a healthy answer passes', () => {
  test.each([
    ['healthy: true', 'PASSED', () => Promise.resolve({ healthy: true })],
    ['healthy: false', 'REFUSED', () => Promise.resolve({ healthy: false })],
    [
      'the partner refused',
      'REFUSED',
      () => Promise.reject(providerFailure(PROVIDER_REJECTED, LABELS)),
    ],
    [
      'the outcome is unknown',
      'AMBIGUOUS',
      () => Promise.reject(providerFailure(PROVIDER_OUTCOME_UNKNOWN, LABELS)),
    ],
    [
      'the partner is unavailable',
      'AMBIGUOUS',
      () => Promise.reject(providerFailure(PROVIDER_UNAVAILABLE, LABELS)),
    ],
    ['any other throw', 'AMBIGUOUS', () => Promise.reject(new Error('boom'))],
    ['a healthy string', 'AMBIGUOUS', () => Promise.resolve({ healthy: 'true' })],
    ['no answer object', 'AMBIGUOUS', () => Promise.resolve(null)],
    ['no answer in time', 'AMBIGUOUS', () => new Promise(() => undefined)],
  ] as const)('%s is %s', async (_name, outcome, call) => {
    expect(await probeConnection(runtimeWith(), port(call))).toBe(outcome);
  });

  test('the probe cancels the call it gave up on', async () => {
    let signal: AbortSignal | undefined;
    const adapter = {
      adapterKey: 'scripted-partner',
      testConnection: (context: { cancellation: AbortSignal }) => {
        signal = context.cancellation;
        return new Promise(() => undefined);
      },
    } as unknown as PartnerPort;
    expect(await probeConnection(runtimeWith(), adapter)).toBe('AMBIGUOUS');
    expect(signal?.aborted).toBe(true);
  });

  test('an adapter is used only under its own label', () => {
    const adapter = port(() => Promise.resolve({ healthy: true }));
    expect(adapterOf(runtimeWith({ adapter: () => adapter }), 'scripted-partner')).toBe(adapter);
    expect(() => adapterOf(runtimeWith({ adapter: () => adapter }), 'other-partner')).toThrow(
      expect.objectContaining({ code: 'INTEGRATION_ADAPTER_NOT_COMPOSED' }),
    );
    expect(() => adapterOf(runtimeWith({ adapter: () => undefined }), 'x')).toThrow(
      expect.objectContaining({ code: 'INTEGRATION_ADAPTER_NOT_COMPOSED' }),
    );
  });

  test('a catalogue page that is late, partial or malformed records nothing (PARTNER_UNAVAILABLE)', async () => {
    const page = (value: unknown) =>
      fetchCatalogPage(
        runtimeWith(),
        port(
          () => Promise.resolve({}),
          () => Promise.resolve(value),
        ),
        null,
      );
    await expect(
      page({ entries: [{ externalId: 'a', sourceVersion: '1' }], nextCursor: null }),
    ).resolves.toMatchObject({ nextCursor: null });
    for (const bad of [
      null,
      { entries: 'x', nextCursor: null },
      { entries: [{ externalId: '', sourceVersion: '1' }], nextCursor: null },
      { entries: [], nextCursor: 7 },
    ]) {
      await expect(page(bad)).rejects.toMatchObject({ code: 'INTEGRATION_PARTNER_UNAVAILABLE' });
    }
  });
});

describe('D-11: the inbound recorder finds the operating integration on any page', () => {
  test('an operating integration past the first page of 100 is found; none at all is not accepting', async () => {
    const draft = (n: number) => ({
      ...integration('DRAFT'),
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    });
    const all = [...Array.from({ length: 150 }, (_, n) => draft(n)), integration('ACTIVE')];
    const pages: (string | undefined)[] = [];
    const runtime = (rows: readonly ReturnType<typeof integration>[]) =>
      runtimeWith({
        partners: { findPartnerByKey: () => Promise.resolve({ id: 'partner' }) },
        integrations: {
          listIntegrations: (_tx: unknown, page: { limit: number; after?: string }) => {
            pages.push(page.after);
            const start =
              page.after === undefined ? 0 : rows.findIndex((r) => r.id === page.after) + 1;
            return Promise.resolve(rows.slice(start, start + page.limit));
          },
        },
      } as unknown as Partial<EcosystemRuntime>);
    const tx = {} as never;
    const options = { partnerKey: 'acme', adapterKey: 'scripted-partner' };
    expect(await createInboundWebhookRecorder(runtime(all), options).accepting(tx)).toBe(true);
    expect(pages).toHaveLength(2);
    pages.length = 0;
    expect(
      await createInboundWebhookRecorder(runtime(all.slice(0, 150)), options).accepting(tx),
    ).toBe(false);
    expect(pages).toHaveLength(2);
  });
});

describe('D-10: an endpoint address is shown redacted', () => {
  test.each([
    ['https://hooks.acme-partner.com/in/tok123', 'https://hooks.acme-partner.com/…'],
    ['https://hooks.acme-partner.com', 'https://hooks.acme-partner.com/…'],
    ['https://hooks.acme-partner.com:443/a?b=c#d', 'https://hooks.acme-partner.com/…'],
    ['https://user:pw@hooks.acme-partner.com:8443/x', 'https://hooks.acme-partner.com:8443/…'],
    ['not a url', '/…'],
  ])('%s is shown as %s', (url, shown) => {
    expect(redactEndpointUrl(url)).toBe(shown);
  });
});

describe('D-9: a credential is resolved by name only and never disclosed', () => {
  test('resolvable only with a long enough value; a short value never lets its message (naming the variable) out', () => {
    const reference = credentialReference();
    expect(isResolvable(runtimeWith({ secrets: { [VARIABLE]: 'x'.repeat(40) } }), reference)).toBe(
      true,
    );
    expect(isResolvable(runtimeWith({ secrets: {} }), reference)).toBe(false);
    expect(() =>
      isResolvable(runtimeWith({ secrets: { [VARIABLE]: 'short' } }), reference),
    ).not.toThrow();
    expect(isResolvable(runtimeWith({ secrets: { [VARIABLE]: 'short' } }), reference)).toBe(false);
  });

  test('the status DTO shows references by purpose, never the variable name', () => {
    const reference = credentialReference();
    const dto = toIntegrationStatusDto(
      integration('ACTIVE'),
      [
        Object.freeze({
          id: reference.webhookEndpointId ?? '',
          integrationId: reference.integrationId,
          url: 'https://hooks.acme-partner.com/in',
          retiredAt: null,
          createdAt: at,
        }),
      ],
      [reference],
    );
    expect(JSON.stringify(dto)).not.toContain(VARIABLE);
    expect(dto.endpoints.map((e) => e.url)).toEqual(['https://hooks.acme-partner.com/…']);
    expect(Object.keys(toReferenceDto(reference)).sort()).toEqual([
      'id',
      'purpose',
      'registered_at',
      'retired_at',
      'webhook_endpoint_id',
    ]);
    expect(Object.keys(dto).sort()).toEqual([
      'adapter_key',
      'created_at',
      'endpoints',
      'id',
      'last_test',
      'partner_id',
      'references',
      'state',
      'state_changed_at',
      'updated_at',
      'version',
    ]);
  });

  test('a summary carries the last test, and a page names the next cursor only when full', () => {
    const summary = toIntegrationSummaryDto({
      ...integration('TESTING'),
      lastTestOutcome: 'AMBIGUOUS',
      lastTestedAt: at,
    });
    expect(summary.last_test).toEqual({ outcome: 'AMBIGUOUS', tested_at: at.toISOString() });
    expect(toPage([{ id: 'a' }, { id: 'b' }], 2).next_after).toBe('b');
    expect(toPage([{ id: 'a' }], 2).next_after).toBeNull();
  });
});

describe('the errors, permissions and composition defaults', () => {
  test('the application errors are owned by FIX-ECO-002, unique, and the partner failures are retryable 503s', () => {
    const codes = INTEGRATION_APPLICATION_ERRORS.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const definition of INTEGRATION_APPLICATION_ERRORS) {
      expect(definition.code.startsWith('INTEGRATION_'), definition.code).toBe(true);
    }
    const byCode = new Map(INTEGRATION_APPLICATION_ERRORS.map((e) => [e.code, e]));
    for (const code of ['INTEGRATION_ADAPTER_NOT_COMPOSED', 'INTEGRATION_PARTNER_UNAVAILABLE']) {
      expect(byCode.get(code)).toMatchObject({ status: 503, retryable: true });
    }
  });

  test('nine platform permission keys, none resource-typed', () => {
    expect(ECOSYSTEM_PERMISSIONS.map((p) => p.permission.key).sort()).toEqual([
      'ecosystem.attention-item.read',
      'ecosystem.attention-item.resolve',
      'ecosystem.entitlement.change',
      'ecosystem.external-identifier.map',
      'ecosystem.integration.configure',
      'ecosystem.integration.read',
      'ecosystem.integration.state.change',
      'ecosystem.partner.create',
      'ecosystem.partner.read',
    ]);
    expect(ECOSYSTEM_PERMISSIONS.map((p) => p.resourceType)).toEqual(Array(9).fill(null));
  });

  test('FIX-ECO-004 D-1: the composition writes through the outbox and refuses to compose without one; the event map names only section 9 events', () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    expect(composeEcosystemApplication({ logger, outbox: NO_OUTBOX }).transitionSinkKind).toBe(
      'OUTBOX',
    );
    expect(() => composeEcosystemApplication({ logger })).toThrow(/needs the outbox/);
    expect(
      composeEcosystemApplication({ logger, transitions: PENDING_TRANSITION_SINK })
        .transitionSinkKind,
    ).toBe('PENDING');
    expect(new Set(Object.values(EVENT_OF_RECORD))).toEqual(
      new Set([
        'NO_EVENT',
        'PARTNER_CREATED',
        'INTEGRATION_CONFIGURED',
        'INTEGRATION_ACTIVATED',
        'INTEGRATION_DEGRADED',
        'INTEGRATION_DISABLED',
        'EXTERNAL_IDENTIFIER_MAPPED',
        'WEBHOOK_DELIVERY_FAILED',
        'EXTERNAL_CATALOG_SYNCED',
      ]),
    );
    expect(() =>
      composeEcosystemApplication({ logger, outbox: NO_OUTBOX }).inboundRecorder({
        partnerKey: 'Not A Label',
        adapterKey: 'scripted-partner',
      }),
    ).toThrow(TypeError);
  });

  test('a query without the composition database fails closed', async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    await expect(
      composeEcosystemApplication({ logger, outbox: NO_OUTBOX }).queries.listPartners({ limit: 1 }),
    ).rejects.toThrow('composition database');
  });
});
