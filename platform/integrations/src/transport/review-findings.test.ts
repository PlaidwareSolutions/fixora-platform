import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { createKeyring } from '../keyring.js';
import { deliveryStateAfter } from '../outcomes.js';
import { OUTBOUND_DELIVERY_SETTINGS } from '../settings.js';
import { createScriptedPartner } from '../scripted.js';
import { createOutboundTransport } from './transport.js';

/** Independent review of FIX-ECO-006 (PR #504): the findings R-1 to R-3, each failing on the reviewed head. */
const keyring = createKeyring([
  {
    secret: new SecretValue('review-outbound-secret-0123456789abcdef'),
    activeFrom: new Date('2026-11-01T00:00:00Z'),
  },
]);
const input = {
  endpointUrl: 'https://hooks.partner.co/fixora',
  deliveryId: 'd-1',
  body: new TextEncoder().encode('{}'),
  keyring,
  deliverable: true,
  context: { correlationId: 'c', cancellation: NEVER_CANCELLED },
};

describe('review R-1: a transient DNS failure is retryable (plan D-8 lists DNS failure as NOT_DELIVERED)', () => {
  test('a resolver that fails once does not end the delivery FAILED_FINAL', async () => {
    const transport = createOutboundTransport({
      resolver: () => Promise.reject(new Error('EAI_AGAIN')),
      requester: () => Promise.resolve({ status: 200, bodyExceeded: false }),
    });
    const outcome = await transport.send(input);
    expect(deliveryStateAfter(outcome, 1, OUTBOUND_DELIVERY_SETTINGS)).toBe('RETRYING');
  });
});

describe('review R-2: the scripted partner refuses Production at composition (plan D-14, requirement)', () => {
  test('createScriptedPartner takes the environment and refuses production', () => {
    const inbound = createKeyring([
      {
        secret: new SecretValue('review-inbound-secret-0123456789abcdefg'),
        activeFrom: new Date('2026-11-01T00:00:00Z'),
      },
    ]);
    expect(() =>
      createScriptedPartner({
        partner: 'acme',
        inboundKeyring: inbound,
        now: () => new Date(),
        environment: 'production',
      } as never),
    ).toThrow(/production/);
  });
});

describe('review R-3: separate secrets each way are enforced where both are composed', () => {
  test('a scripted partner whose inbound keyring is the transport keyring is refused', () => {
    const transport = createOutboundTransport({
      resolver: () => Promise.resolve([]),
      requester: () => Promise.resolve({ status: 200, bodyExceeded: false }),
    });
    expect(() =>
      createScriptedPartner({
        partner: 'acme',
        inboundKeyring: keyring,
        now: () => new Date(),
        transport,
        outboundKeyring: keyring,
        environment: 'development',
      } as never),
    ).toThrow(/differ/);
  });
});
