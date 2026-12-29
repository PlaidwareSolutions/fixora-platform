import { NEVER_CANCELLED, isProviderFailure, providerOutcome } from '@fixora/platform-adapters';
import { ConfigError, SecretValue, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { createKeyring } from './keyring.js';
import { signDelivery } from './signing.js';
import {
  createStandInPartner,
  integrationScriptedPartnerSection,
  scriptedPartnerSwitchFrom,
} from './stand-in.js';
import type { PinnedRequest } from './transport/requester.js';
import { createOutboundTransport } from './transport/transport.js';

/** FIX-VS-012 plan section 7 (B-1 to B-4): the switch and the partner it composes. */
const SWITCH = 'INTEGRATION_SCRIPTED_PARTNER';
const SECRET = 'INTEGRATION_SECRET_TEST_RECEIVER';
const VALUE = 'vs012-receiver-secret-0123456789abcdef-0123';
const NOW = new Date('2026-12-28T12:00:00Z');

const load = (source: Record<string, string>) =>
  loadServerConfig({
    source: {
      APP_ENV: 'staging',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-api',
      SERVICE_VERSION: 'test',
      ...source,
    },
    sections: [integrationScriptedPartnerSection],
  }).config.integrationScriptedPartner;

const refusal = (run: () => unknown): ConfigError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error('expected a refusal');
};
const keysOf = (error: ConfigError) => error.findings.map((finding) => finding.key);

describe('the switch', () => {
  test('is off by default in every environment, with or without the secret', () => {
    for (const environment of ['development', 'staging', 'production'] as const) {
      for (const source of [{}, { [SWITCH]: '' }, { [SWITCH]: 'off' }, { [SECRET]: VALUE }]) {
        expect(
          scriptedPartnerSwitchFrom(load(source as Record<string, string>), environment),
        ).toEqual({ on: false });
      }
    }
  });

  test('an unknown value is refused and never read as off', () => {
    for (const value of ['on', 'true', 'OFF', 'Down', ' off', 'answering,down']) {
      expect(keysOf(refusal(() => load({ [SWITCH]: value, [SECRET]: VALUE }))), value).toEqual([
        SWITCH,
      ]);
    }
  });

  test('production refuses each value but off, naming the key and never the secret', () => {
    for (const value of ['answering', 'down']) {
      const config = load({ [SWITCH]: value, [SECRET]: VALUE });
      const error = refusal(() => scriptedPartnerSwitchFrom(config, 'production'));
      expect(keysOf(error)).toEqual([SWITCH]);
      expect(JSON.stringify(error.findings) + error.message).not.toContain(VALUE);
    }
  });

  test('switched on, a missing or short secret is refused by name only', () => {
    for (const value of ['answering', 'down']) {
      expect(
        keysOf(refusal(() => scriptedPartnerSwitchFrom(load({ [SWITCH]: value }), 'staging'))),
      ).toEqual([SECRET]);
      const short = refusal(() =>
        scriptedPartnerSwitchFrom(
          load({ [SWITCH]: value, [SECRET]: 'thirty-one-bytes-of-a-secret-31' }),
          'staging',
        ),
      );
      expect(keysOf(short)).toEqual([SECRET]);
      expect(JSON.stringify(short.findings) + short.message).not.toContain('thirty-one-bytes');
    }
  });

  test('switched on outside production it gives the mode and the keyring of that secret', () => {
    for (const environment of ['development', 'staging'] as const) {
      const decided = scriptedPartnerSwitchFrom(
        load({ [SWITCH]: 'down', [SECRET]: VALUE }),
        environment,
      );
      expect(decided).toMatchObject({ on: true, mode: 'down' });
      expect(
        decided.on && decided.receiverKeyring.validAt(NOW).map((secret) => secret.reveal()),
      ).toEqual([VALUE]);
    }
  });
});

describe('the partner', () => {
  const context = { correlationId: 'c', cancellation: NEVER_CANCELLED };
  const keyring = createKeyring([{ secret: new SecretValue(VALUE), activeFrom: new Date(0) }]);
  const request = {
    endpointUrl: 'https://receiver.partner-host.com/webhooks/integrations/fixora-test-receiver',
    deliveryId: 'd-1',
    body: new Uint8Array([123, 125]),
    keyring,
    deliverable: true,
  };
  const wired = (mode: 'answering' | 'down', status = 202) => {
    const sent: PinnedRequest[] = [];
    let lookups = 0;
    const partner = createStandInPartner({
      environment: 'staging',
      mode,
      transport: createOutboundTransport({
        now: () => NOW,
        resolver: () => {
          lookups += 1;
          return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
        },
        requester: (pinned) => {
          sent.push(pinned);
          return Promise.resolve({ status, bodyExceeded: false });
        },
      }),
    });
    return { partner, sent, lookups: () => lookups };
  };

  test('is never composed in production, in either mode', () => {
    for (const mode of ['answering', 'down'] as const) {
      expect(() => createStandInPartner({ environment: 'production', mode })).toThrow(
        /never composed in production/,
      );
    }
  });

  test('answering: a delivery is sent once, signed with the secret of its endpoint', async () => {
    const { partner, sent } = wired('answering');
    expect(partner.adapterKey).toBe('scripted-partner');
    expect(await partner.deliver(request, context)).toEqual({ kind: 'ACKNOWLEDGED', status: 202 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers).toMatchObject(
      signDelivery({ deliveryId: 'd-1', body: request.body, keyring, now: NOW }),
    );
    expect(await partner.testConnection(context)).toEqual({ healthy: true });
    expect(await partner.fetchCatalogPage({ cursor: null }, context)).toEqual({
      entries: [],
      nextCursor: null,
    });
  });

  test('answering: a refused answer stays refused; without a secret or to a private address nothing is sent', async () => {
    const refused = wired('answering', 401);
    expect(await refused.partner.deliver(request, context)).toMatchObject({ kind: 'REJECTED' });
    const { partner, sent } = wired('answering');
    expect(await partner.deliver({ ...request, keyring: undefined }, context)).toMatchObject({
      kind: 'REFUSED_BEFORE_SEND',
      reason: 'SECRET_UNAVAILABLE',
    });
    expect(
      await partner.deliver({ ...request, endpointUrl: 'https://10.0.0.1/x' }, context),
    ).toMatchObject({ kind: 'REFUSED_BEFORE_SEND', reason: 'DESTINATION_REFUSED' });
    expect(sent).toEqual([]);
  });

  test('down: nothing is looked up or sent, and every call ends as an unknown outcome', async () => {
    const { partner, sent, lookups } = wired('down');
    expect(await partner.deliver(request, context)).toEqual({
      kind: 'AMBIGUOUS',
      reason: 'TIMEOUT',
    });
    for (const call of [
      () => partner.testConnection(context),
      () => partner.fetchCatalogPage({ cursor: null }, context),
    ]) {
      const error: unknown = await call().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(isProviderFailure(error) && providerOutcome(error)).toBe('unknown');
    }
    expect([sent.length, lookups()]).toEqual([0, 0]);
  });

  test('without a transport a delivery is an error, never a success; its own callbacks are refused', async () => {
    const partner = createStandInPartner({ environment: 'staging', mode: 'answering' });
    await expect(partner.deliver(request, context)).rejects.toThrow(TypeError);
    const headers = signDelivery({
      deliveryId: 'd-1',
      body: request.body,
      keyring,
      now: new Date(),
    });
    await expect(
      Promise.resolve().then(() =>
        partner.inboundVerifier.verify(
          { rawBody: request.body, header: (name: string) => headers[name] },
          context,
        ),
      ),
    ).rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_INVALID' });
  });
});
