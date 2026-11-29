import { NEVER_CANCELLED, isProviderFailure, providerOutcome } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { createKeyring } from './keyring.js';
import { isDelivered } from './outcomes.js';
import { answer, createScriptedPartner } from './scripted.js';
import type { OutboundTransport } from './transport/transport.js';

/** FIX-ECO-006 plan D-3: the scripted fake partner and its six answers. */
const NOW = new Date('2026-11-28T12:00:00Z');
const inboundKeyring = createKeyring([
  {
    secret: new SecretValue('eco006-scripted-inbound-0123456789abcdef'),
    activeFrom: new Date('2026-11-01T00:00:00Z'),
  },
]);
const context = { correlationId: 'c', cancellation: NEVER_CANCELLED };
const outboundKeyring = createKeyring([
  {
    secret: new SecretValue('eco006-scripted-outbound-0123456789abcde'),
    activeFrom: new Date('2026-11-01T00:00:00Z'),
  },
]);
const make = (extra: Partial<Parameters<typeof createScriptedPartner>[0]> = {}) =>
  createScriptedPartner({
    partner: 'acme',
    inboundKeyring,
    now: () => NOW,
    sleep: () => Promise.resolve(),
    environment: 'development',
    ...extra,
  });
const request = {
  endpointUrl: 'https://hooks.partner.co/x',
  deliveryId: 'd-1',
  body: new Uint8Array([123, 125]),
  keyring: undefined,
  deliverable: true,
};

describe('the scripted partner', () => {
  test('is refused at composition in Production, for any partner label (review R-2)', () => {
    expect(() => make({ environment: 'production' })).toThrow(/never composed in production/);
    expect(() => make({ partner: 'Acme' })).toThrow(TypeError);
  });

  test('is the scripted-partner adapter behind the PartnerPort', () => {
    const partner = make();
    expect(partner.adapterKey).toBe('scripted-partner');
    expect(typeof partner.inboundVerifier.verify).toBe('function');
  });

  test('deliver answers success, refusal, timeout, lost answer and a slow answer, in order', async () => {
    const partner = make();
    partner.script(
      'deliver',
      answer.success(202),
      answer.refusal(),
      answer.timeout(),
      answer.lostAnswer(),
      answer.slow(5, answer.success(200)),
    );
    const outcomes = [];
    for (let i = 0; i < 5; i += 1) outcomes.push(await partner.deliver(request, context));
    expect(outcomes).toEqual([
      { kind: 'ACKNOWLEDGED', status: 202 },
      { kind: 'REJECTED', reason: 'STATUS', status: 400 },
      { kind: 'AMBIGUOUS', reason: 'TIMEOUT' },
      { kind: 'AMBIGUOUS', reason: 'LOST_ANSWER' },
      { kind: 'ACKNOWLEDGED', status: 200 },
    ]);
    expect(outcomes.map(isDelivered)).toEqual([true, false, false, false, true]);
    expect(partner.calls.deliver).toBe(5);
  });

  test('a slow answer cut short by cancellation is ambiguous, never success', async () => {
    const partner = make();
    const cancellation = { aborted: false };
    partner.script('deliver', answer.slow(10, answer.success(200)));
    partner.script('testConnection', answer.slow(10, answer.success({ healthy: true })));
    const sleep = make({
      sleep: () => {
        cancellation.aborted = true;
        return Promise.resolve();
      },
    });
    sleep.script('deliver', answer.slow(10, answer.success(200)));
    expect(await sleep.deliver(request, { correlationId: 'c', cancellation })).toEqual({
      kind: 'AMBIGUOUS',
      reason: 'LOST_ANSWER',
    });
    sleep.script('testConnection', answer.slow(10, answer.success({ healthy: true })));
    const failure = await sleep
      .testConnection({ correlationId: 'c', cancellation })
      .catch((e: unknown) => e);
    expect(providerOutcome(failure)).toBe('unknown');
  });

  test('testConnection and fetchCatalogPage answer scripted values or provider failures; ambiguity is unknown', async () => {
    const partner = make();
    partner.script(
      'testConnection',
      answer.success({ healthy: true }),
      answer.refusal(),
      answer.timeout(),
      answer.lostAnswer(),
    );
    expect(await partner.testConnection(context)).toEqual({ healthy: true });
    const outcomes = await Promise.all(
      [1, 2, 3].map(() => partner.testConnection(context).catch((e: unknown) => e)),
    );
    expect(outcomes.every(isProviderFailure)).toBe(true);
    expect(outcomes.map(providerOutcome)).toEqual(['not-applied', 'unknown', 'unknown']);
    const page = { entries: [{ externalId: 'sku-1', sourceVersion: 'v3' }], nextCursor: null };
    partner.script('fetchCatalogPage', answer.success(page));
    expect(await partner.fetchCatalogPage({ cursor: null }, context)).toEqual(page);
  });

  test('an exhausted script throws at once', () => {
    const partner = make();
    expect(() => partner.deliver(request, context)).toThrow(/no scripted answer left for deliver/);
    expect(() => partner.testConnection(context)).toThrow(TypeError);
  });

  test('a callback is signed with the inbound secrets and is the same every time it is asked (a duplicate callback)', async () => {
    const partner = make();
    const event = { eventId: 'evt_42', type: 'catalog.updated', data: { ref: 'sku-1' } };
    const first = partner.callback(event);
    const second = partner.callback(event);
    expect(second).toEqual(first);
    const header = (name: string) => first.headers[name];
    expect(
      await partner.inboundVerifier.verify({ rawBody: first.rawBody, header }, context),
    ).toEqual({ eventId: 'evt_42', eventType: 'catalog.updated', payload: { ref: 'sku-1' } });
  });

  test('with a transport, deliver goes through it (the Staging mode, to the test receiver)', async () => {
    const seen: unknown[] = [];
    const transport: OutboundTransport = {
      send: (input) => {
        seen.push(input);
        return Promise.resolve({ kind: 'ACKNOWLEDGED', status: 202 });
      },
      checkEndpoint: () => Promise.resolve({ ok: true }),
    };
    const partner = make({ transport, outboundKeyring });
    expect(await partner.deliver(request, context)).toEqual({ kind: 'ACKNOWLEDGED', status: 202 });
    expect(seen).toEqual([{ ...request, keyring: outboundKeyring, context }]);
    // a caller's keyring equal to the inbound one is refused (separate secrets each way)
    expect(() => partner.deliver({ ...request, keyring: inboundKeyring }, context)).toThrow(
      /must differ/,
    );
    // the transport mode needs its own outbound keyring
    expect(() => make({ transport })).toThrow(/outboundKeyring/);
  });
});
