import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { createKeyring } from '../keyring.js';
import { countsAsAttempt, deliveryStateAfter, isDelivered } from '../outcomes.js';
import { OUTBOUND_DELIVERY_SETTINGS } from '../settings.js';
import { verifySignature } from '../signing.js';
import type { DestinationResolver } from './guard.js';
import { type PinnedRequest, type PinnedRequester, RequesterFailure } from './requester.js';
import { type SendInput, createOutboundTransport, createSystemTransport } from './transport.js';

/**
 * FIX-ECO-006 plan D-4 to D-9, D-15: one attempt of the transport over injected seams. Every request
 * the requester would make is captured, so "nothing was sent" is a count of zero.
 */
const SECRET = 'eco006-outbound-secret-0123456789abcdef';
const NOW = new Date('2026-11-28T12:00:00.000Z');
const keyring = createKeyring([
  { secret: new SecretValue(SECRET), activeFrom: new Date('2026-11-01T00:00:00Z') },
]);
const PUBLIC = '93.184.216.34';

function harness(
  answer: (request: PinnedRequest) => Promise<{ status: number; bodyExceeded: boolean }>,
  addresses: string[][] = [[PUBLIC]],
) {
  const lookups: string[] = [];
  const sent: PinnedRequest[] = [];
  let call = 0;
  const resolver: DestinationResolver = (hostname) => {
    lookups.push(hostname);
    const answerSet = addresses[Math.min(call, addresses.length - 1)] ?? [];
    call += 1;
    return Promise.resolve(
      answerSet.map((address) => ({
        address,
        family: address.includes(':') ? (6 as const) : (4 as const),
      })),
    );
  };
  const requester: PinnedRequester = (request) => {
    sent.push(request);
    return answer(request);
  };
  const transport = createOutboundTransport({ resolver, requester, now: () => NOW });
  return { transport, lookups, sent };
}

const ok = () => Promise.resolve({ status: 200, bodyExceeded: false });
const input = (overrides: Partial<SendInput> = {}): SendInput => ({
  endpointUrl: 'https://hooks.partner.co/fixora',
  deliveryId: '0a6f3c1e-6b2d-4f7a-9c1e-1b2c3d4e5f60',
  body: new TextEncoder().encode('{"type":"integration.test","data":{}}'),
  keyring,
  deliverable: true,
  context: NEVER_CANCELLED_CONTEXT,
  ...overrides,
});
const NEVER_CANCELLED_CONTEXT = { correlationId: 'corr-1', cancellation: NEVER_CANCELLED };

describe('building the transport', () => {
  test('refuses to build without a resolver and a requester (the seam is required under a test runner)', () => {
    expect(() => createOutboundTransport({} as never)).toThrow(TypeError);
    expect(() => createOutboundTransport({ resolver: () => Promise.resolve([]) } as never)).toThrow(
      TypeError,
    );
    expect(() => createSystemTransport()).toThrow(/refused under a test runner/);
  });

  test('has no TLS, proxy or agent option: any unknown option is refused', () => {
    const seams = { resolver: () => Promise.resolve([]), requester: ok };
    for (const extra of [
      { rejectUnauthorized: false },
      { proxy: 'http://p' },
      { agent: {} },
      { tls: {} },
      { followRedirects: true },
    ]) {
      expect(() => createOutboundTransport({ ...seams, ...extra }), Object.keys(extra)[0]).toThrow(
        TypeError,
      );
    }
  });
});

describe('one attempt', () => {
  test('a 2xx is ACKNOWLEDGED; the request is signed over timestamp, delivery id and body, to the pinned address', async () => {
    const { transport, sent } = harness(ok);
    const outcome = await transport.send(input());
    expect(outcome).toEqual({ kind: 'ACKNOWLEDGED', status: 200 });
    expect(isDelivered(outcome)).toBe(true);
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.target).toEqual({
      hostname: 'hooks.partner.co',
      address: PUBLIC,
      family: 4,
      port: 443,
      path: '/fixora',
    });
    const headers = request?.headers ?? {};
    expect(headers['fixora-webhook-id']).toBe(input().deliveryId);
    expect(
      verifySignature({ header: (name) => headers[name], body: input().body, keyring, now: NOW }),
    ).toBe(input().deliveryId);
  });

  test('http, a port other than 443 and a refused name end REFUSED_BEFORE_SEND, nothing sent, no attempt counted, FAILED_FINAL from PENDING', async () => {
    for (const [url, refusal] of [
      ['http://hooks.partner.co/fixora', 'SCHEME'],
      ['https://hooks.partner.co:8443/fixora', 'PORT'],
      ['https://fixora-api.railway.internal/x', 'HOST_NAME'],
      ['https://169.254.169.254/latest', 'ADDRESS'],
    ] as const) {
      const { transport, sent, lookups } = harness(ok);
      const outcome = await transport.send(input({ endpointUrl: url }));
      expect(outcome, url).toEqual({
        kind: 'REFUSED_BEFORE_SEND',
        reason: 'DESTINATION_REFUSED',
        refusal,
      });
      expect(sent, url).toHaveLength(0);
      expect(lookups, url).toHaveLength(0);
      expect(countsAsAttempt(outcome)).toBe(false);
      expect(deliveryStateAfter(outcome, 0, OUTBOUND_DELIVERY_SETTINGS)).toBe('FAILED_FINAL');
    }
  });

  test('a name that resolves to a refused address is refused before any byte', async () => {
    for (const address of [
      '10.0.0.7',
      '127.0.0.1',
      '::1',
      '::ffff:192.168.0.1',
      'fd00::1',
      '100.64.0.1',
    ]) {
      const { transport, sent } = harness(ok, [[address]]);
      expect(await transport.send(input()), address).toEqual({
        kind: 'REFUSED_BEFORE_SEND',
        reason: 'DESTINATION_REFUSED',
        refusal: 'ADDRESS',
      });
      expect(sent).toHaveLength(0);
    }
  });

  test('DNS rebinding: resolved once per send, connected to the checked address only; the next send checks again', async () => {
    const { transport, sent, lookups } = harness(ok, [[PUBLIC], ['127.0.0.1']]);
    expect(await transport.send(input())).toEqual({ kind: 'ACKNOWLEDGED', status: 200 });
    expect(lookups).toEqual(['hooks.partner.co']);
    expect(sent[0]?.target.address).toBe(PUBLIC);
    // the name now answers a refused address: the guard at send refuses it
    expect(await transport.send(input())).toMatchObject({
      kind: 'REFUSED_BEFORE_SEND',
      refusal: 'ADDRESS',
    });
    expect(lookups).toHaveLength(2);
    expect(sent).toHaveLength(1);
  });

  test('the guard runs at registration and again at send', async () => {
    const { transport, sent } = harness(ok, [[PUBLIC], ['10.9.9.9']]);
    expect(await transport.checkEndpoint('https://hooks.partner.co/fixora')).toEqual({ ok: true });
    expect(await transport.send(input())).toMatchObject({
      kind: 'REFUSED_BEFORE_SEND',
      refusal: 'ADDRESS',
    });
    expect(sent).toHaveLength(0);
  });

  test('a redirect is never followed: REJECTED after one request', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const { transport, sent } = harness(() => Promise.resolve({ status, bodyExceeded: false }));
      expect(await transport.send(input())).toEqual({
        kind: 'REJECTED',
        reason: 'REDIRECT',
        status,
      });
      expect(sent).toHaveLength(1);
    }
  });

  test('a 2xx whose body passes the cap is AMBIGUOUS, never acknowledged; the cap is the named setting', async () => {
    const { transport, sent } = harness(() => Promise.resolve({ status: 200, bodyExceeded: true }));
    const outcome = await transport.send(input());
    expect(outcome).toEqual({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' });
    expect(isDelivered(outcome)).toBe(false);
    expect(sent[0]?.maxResponseBytes).toBe(OUTBOUND_DELIVERY_SETTINGS.maxResponseBytes);
    expect(sent[0]?.timeoutMs).toBe(OUTBOUND_DELIVERY_SETTINGS.timeoutMs);
  });

  test('a timeout and a lost answer are AMBIGUOUS, never delivered, and RETRYING while attempts remain', async () => {
    const cases: [() => Promise<never>, string][] = [
      [() => Promise.reject(new RequesterFailure('timeout')), 'TIMEOUT'],
      [() => Promise.reject(new RequesterFailure('sent')), 'LOST_ANSWER'],
      [() => Promise.reject(new Error('socket hang up')), 'LOST_ANSWER'],
    ];
    for (const [answer, reason] of cases) {
      const { transport } = harness(answer);
      const outcome = await transport.send(input());
      expect(outcome).toEqual({ kind: 'AMBIGUOUS', reason });
      expect(isDelivered(outcome)).toBe(false);
      expect(deliveryStateAfter(outcome, 1, OUTBOUND_DELIVERY_SETTINGS)).toBe('RETRYING');
      expect(deliveryStateAfter(outcome, 6, OUTBOUND_DELIVERY_SETTINGS)).toBe('FAILED_FINAL');
    }
  });

  test('a requester that never answers is cut off by the transport deadline as a TIMEOUT', async () => {
    const lookups: string[] = [];
    const transport = createOutboundTransport({
      resolver: (h) => {
        lookups.push(h);
        return Promise.resolve([{ address: PUBLIC, family: 4 }]);
      },
      requester: () => new Promise(() => undefined),
      settings: { ...OUTBOUND_DELIVERY_SETTINGS, timeoutMs: 30 },
      now: () => NOW,
    });
    expect(await transport.send(input())).toEqual({ kind: 'AMBIGUOUS', reason: 'TIMEOUT' });
  });

  test('a connect failure is NOT_DELIVERED and retryable; 408, 429 and 5xx too; another 4xx is REJECTED', async () => {
    const { transport } = harness(() => Promise.reject(new RequesterFailure('connect')));
    expect(await transport.send(input())).toEqual({
      kind: 'NOT_DELIVERED',
      reason: 'CONNECT_FAILED',
    });
    for (const status of [408, 429, 500, 502, 503]) {
      const h = harness(() => Promise.resolve({ status, bodyExceeded: false }));
      expect(await h.transport.send(input())).toEqual({
        kind: 'NOT_DELIVERED',
        reason: 'RETRYABLE_STATUS',
        status,
      });
    }
    for (const status of [400, 401, 404, 410]) {
      const h = harness(() => Promise.resolve({ status, bodyExceeded: false }));
      expect(await h.transport.send(input())).toEqual({
        kind: 'REJECTED',
        reason: 'STATUS',
        status,
      });
    }
  });

  test('a disabled integration is refused before any lookup or byte and is not an attempt', async () => {
    const { transport, sent, lookups } = harness(ok);
    const outcome = await transport.send(input({ deliverable: false }));
    expect(outcome).toEqual({ kind: 'REFUSED_BEFORE_SEND', reason: 'NOT_DELIVERABLE' });
    expect(countsAsAttempt(outcome)).toBe(false);
    expect(deliveryStateAfter(outcome, 0, OUTBOUND_DELIVERY_SETTINGS)).toBe('FAILED_FINAL');
    expect([sent.length, lookups.length]).toEqual([0, 0]);
  });

  test('a missing signing secret is refused before any lookup or byte', async () => {
    const { transport, sent, lookups } = harness(ok);
    expect(await transport.send(input({ keyring: undefined }))).toEqual({
      kind: 'REFUSED_BEFORE_SEND',
      reason: 'SECRET_UNAVAILABLE',
    });
    expect([sent.length, lookups.length]).toEqual([0, 0]);
  });

  test('a body over the request cap, a bad delivery id or a cancelled context is refused before any lookup', async () => {
    const { transport, sent, lookups } = harness(ok);
    await expect(
      transport.send(
        input({ body: new Uint8Array(OUTBOUND_DELIVERY_SETTINGS.maxRequestBytes + 1) }),
      ),
    ).rejects.toThrow(TypeError);
    await expect(transport.send(input({ deliveryId: 'a.b' }))).rejects.toThrow(TypeError);
    await expect(
      transport.send(input({ context: { correlationId: 'c', cancellation: { aborted: true } } })),
    ).rejects.toThrow(/cancelled before dispatch/);
    expect([sent.length, lookups.length]).toEqual([0, 0]);
  });

  test('no outcome or error carries the secret, the URL, the host or the address', async () => {
    const texts: string[] = [];
    for (const answer of [
      ok,
      () => Promise.reject(new RequesterFailure('sent')),
      () => Promise.reject(new Error(`boom ${SECRET}`)),
    ]) {
      const { transport } = harness(answer);
      texts.push(JSON.stringify(await transport.send(input())));
    }
    const { transport } = harness(ok, [['10.0.0.1']]);
    texts.push(JSON.stringify(await transport.send(input())));
    texts.push(
      await transport.send(input({ deliveryId: 'x.y' })).then(
        (outcome) => JSON.stringify(outcome),
        (e: unknown) => (e as Error).message,
      ),
    );
    for (const text of texts)
      expect(text).not.toMatch(new RegExp(`${SECRET}|hooks\\.partner|93\\.184|10\\.0\\.0\\.1`));
  });
});
