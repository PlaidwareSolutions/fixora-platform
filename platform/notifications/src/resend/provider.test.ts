import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { RESEND_EMAILS_URL, createResendEmailProvider } from './provider.js';

const CONTEXT = Object.freeze({ correlationId: 'c-1', cancellation: NEVER_CANCELLED });

/**
 * FIX-ENG-006 plan D-3, D-6, D-13: the Resend sender over an injected `fetch` (no test reaches the
 * network; each test counts its calls). The answers are the documented shapes (`200 { id }`), built
 * here, not captured from the vendor.
 */
const KEY = 'NEEDLE-api-key-9d1';
const message = (to = 'delivered@resend.dev') =>
  Object.freeze({
    to,
    subject: 'You have an update in Fixora',
    text: 'You have an update in Fixora.',
    idempotencyKey: 'fixora-attempt-0f3c',
  });

function recorder(respond: () => Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  }) as unknown as typeof fetch;
  return { calls, fake };
}

const provider = (fake: typeof fetch, appEnv = 'staging', timeoutMs?: number) =>
  createResendEmailProvider({
    apiKey: new SecretValue(KEY),
    from: 'notices@send.fixora.example',
    appEnv,
    fetch: fake,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (isProviderFailure(error)) {
      // static labels only: nothing of the message, the key or the answer travels
      expect(JSON.stringify(error)).not.toMatch(/NEEDLE|resend\.dev|update in Fixora/);
      expect(error.cause).toBeUndefined();
      return error.code;
    }
    throw error;
  }
  return 'NOT REFUSED';
}

describe('FIX-ENG-006: the Resend sender', () => {
  test('one POST with the bearer key, the idempotency key and a text body; the id is the receipt', async () => {
    const { calls, fake } = recorder(() =>
      Promise.resolve(new Response(JSON.stringify({ id: 'em_49a3' }), { status: 200 })),
    );
    await expect(provider(fake).send(message(), CONTEXT)).resolves.toEqual({
      providerMessageId: 'em_49a3',
    });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(RESEND_EMAILS_URL);
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    expect(headers['idempotency-key']).toBe('fixora-attempt-0f3c');
    expect(call?.init.redirect).toBe('error');
    expect(JSON.parse(call?.init.body as string)).toEqual({
      from: 'notices@send.fixora.example',
      to: ['delivered@resend.dev'],
      subject: 'You have an update in Fixora',
      text: 'You have an update in Fixora.',
    });
  });

  test('outside production a real recipient is refused before any call (plan D-13)', async () => {
    const { calls, fake } = recorder(() => Promise.resolve(new Response('{}')));
    for (const env of ['development', 'staging']) {
      expect(await codeOf(provider(fake, env).send(message('person@example.com'), CONTEXT))).toBe(
        'PROVIDER_REJECTED',
      );
      // exact comparison: a capitalised simulator address is not one
      expect(await codeOf(provider(fake, env).send(message('Delivered@resend.dev'), CONTEXT))).toBe(
        'PROVIDER_REJECTED',
      );
    }
    expect(calls).toHaveLength(0);
    const ok = recorder(() => Promise.resolve(new Response(JSON.stringify({ id: 'em_1' }))));
    await expect(
      provider(ok.fake, 'production').send(message('person@example.com'), CONTEXT),
    ).resolves.toEqual({ providerMessageId: 'em_1' });
  });

  test.each([
    [429, 'PROVIDER_UNAVAILABLE'],
    [400, 'PROVIDER_REJECTED'],
    [401, 'PROVIDER_REJECTED'],
    // review m-2: the first request under the key may still deliver
    [409, 'PROVIDER_OUTCOME_UNKNOWN'],
    [422, 'PROVIDER_REJECTED'],
    [500, 'PROVIDER_OUTCOME_UNKNOWN'],
    [503, 'PROVIDER_OUTCOME_UNKNOWN'],
    [302, 'PROVIDER_OUTCOME_UNKNOWN'],
  ])('status %i is %s', async (status, code) => {
    const { fake } = recorder(() => Promise.resolve(new Response('{"name":"x"}', { status })));
    expect(await codeOf(provider(fake).send(message(), CONTEXT))).toBe(code);
  });

  test('a timeout, a lost connection and an unreadable 200 are never a send (plan D-6)', async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      })) as unknown as typeof fetch;
    expect(await codeOf(provider(hanging, 'staging', 20).send(message(), CONTEXT))).toBe(
      'PROVIDER_OUTCOME_UNKNOWN',
    );
    const lost = recorder(() => Promise.reject(new TypeError('socket hang up')));
    expect(await codeOf(provider(lost.fake).send(message(), CONTEXT))).toBe(
      'PROVIDER_OUTCOME_UNKNOWN',
    );
    for (const body of ['not json', '{}', '{"id":""}', '{"id":"a b"}']) {
      const { fake } = recorder(() => Promise.resolve(new Response(body, { status: 200 })));
      expect(await codeOf(provider(fake).send(message(), CONTEXT))).toBe(
        'PROVIDER_INVALID_RESPONSE',
      );
    }
  });

  test('a malformed message is a TypeError that quotes nothing', async () => {
    const { calls, fake } = recorder(() => Promise.resolve(new Response('{}')));
    for (const bad of [
      { ...message(), subject: 'line\nbreak' },
      { ...message(), text: ' ' },
      { ...message(), idempotencyKey: '' },
    ]) {
      await expect(provider(fake).send(bad, CONTEXT)).rejects.toThrow(
        'resend email provider: the message is malformed',
      );
    }
    expect(calls).toHaveLength(0);
  });

  test('FIX-ENG-007 H-7: a marketing message goes from the marketing sender with the one-click headers', async () => {
    const { calls, fake } = recorder(() =>
      Promise.resolve(new Response(JSON.stringify({ id: 'em_77b1' }), { status: 200 })),
    );
    const url =
      'https://api.fixora.example/api/v1/engagement/unsubscribe/one-click?token=v1.a1.x.y';
    const marketing = createResendEmailProvider({
      apiKey: new SecretValue(KEY),
      from: 'notices@send.fixora.example',
      marketingFrom: 'news@offers.fixora.example',
      appEnv: 'staging',
      fetch: fake,
    });
    await marketing.send({ ...message(), stream: 'MARKETING', listUnsubscribe: { url } }, CONTEXT);
    await marketing.send(message(), CONTEXT);
    const bodies = calls.map((c) => JSON.parse(c.init.body as string) as Record<string, unknown>);
    expect(bodies[0]).toMatchObject({
      from: 'news@offers.fixora.example',
      headers: {
        'List-Unsubscribe': `<${url}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
    // a service message is unchanged: the service sender and no header
    expect(bodies[1]).toEqual({
      from: 'notices@send.fixora.example',
      to: ['delivered@resend.dev'],
      subject: message().subject,
      text: message().text,
    });
  });

  test('FIX-ENG-007 B22: no marketing message without its endpoint, and none on the service stream', async () => {
    const { calls, fake } = recorder(() =>
      Promise.resolve(new Response(JSON.stringify({ id: 'em_1' }), { status: 200 })),
    );
    const url = 'https://api.fixora.example/u?token=t';
    const withStream = createResendEmailProvider({
      apiKey: new SecretValue(KEY),
      from: 'notices@send.fixora.example',
      marketingFrom: 'news@offers.fixora.example',
      appEnv: 'staging',
      fetch: fake,
    });
    for (const bad of [
      { ...message(), stream: 'MARKETING' },
      {
        ...message(),
        stream: 'MARKETING',
        listUnsubscribe: { url: 'http://api.fixora.example/u' },
      },
      { ...message(), stream: 'MARKETING', listUnsubscribe: { url: `${url}>,<https://x.example` } },
      { ...message(), stream: 'MARKETING', listUnsubscribe: { url: `${url}\r\nBcc: a@b.example` } },
      { ...message(), stream: 'MARKETING', listUnsubscribe: {} },
      { ...message(), stream: 'PROMO', listUnsubscribe: { url } },
      { ...message(), listUnsubscribe: { url: 'mailto:stop@fixora.example' } },
    ]) {
      await expect(withStream.send(bad as never, CONTEXT)).rejects.toBeInstanceOf(TypeError);
    }
    // no marketing sender composed: refused before any call, never sent from the service sender
    expect(
      await codeOf(
        provider(fake).send(
          { ...message(), stream: 'MARKETING', listUnsubscribe: { url } },
          CONTEXT,
        ),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(calls).toHaveLength(0);
  });
});
