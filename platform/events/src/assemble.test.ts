import { describe, expect, test } from 'vitest';

import { isContractPath } from './assemble.js';
import { EventContractsError } from './errors.js';
import { CONSENT_PAYLOAD_SCHEMA, consentGrantedEnvelope } from './test-support/fixtures.js';
import { createFixtureEventContracts } from './testing.js';

const findingCodes = (build: () => unknown): string[] => {
  try {
    build();
  } catch (error) {
    if (error instanceof EventContractsError) return error.findings.map((finding) => finding.code);
    throw error;
  }
  return [];
};

describe('assembling contracts', () => {
  test('a registered event needs a compilable payload schema and at least one valid example', () => {
    const contracts = createFixtureEventContracts({
      events: [
        {
          constant: 'CONSENT_GRANTED',
          owner: 'customer-identity',
          payloadSchema: CONSENT_PAYLOAD_SCHEMA,
          examples: [consentGrantedEnvelope()],
        },
        { constant: 'PAYMENT_CAPTURED', owner: 'commerce' },
      ],
    });
    expect(contracts.registeredCount).toBe(1);
    expect(contracts.byType.get('fixora.commerce.payment_captured')?.versions.size).toBe(0);
    expect(contracts.byType.get('fixora.commerce.payment_captured')?.identity.owner).toBe(
      'commerce',
    );
    expect(Object.isFrozen(contracts)).toBe(true);
  });

  test('an invalid example fails the whole tree with EVT_EXAMPLE_INVALID naming the issue, not the value', () => {
    const bad = consentGrantedEnvelope({ event_id: 'secret-token-do-not-leak' });
    let message = '';
    const codes = findingCodes(() => {
      try {
        createFixtureEventContracts({
          events: [
            {
              constant: 'CONSENT_GRANTED',
              owner: 'customer-identity',
              payloadSchema: CONSENT_PAYLOAD_SCHEMA,
              examples: [consentGrantedEnvelope(), bad],
            },
          ],
        });
      } catch (error) {
        message = error instanceof Error ? error.message : '';
        throw error;
      }
    });
    expect(codes).toEqual(['EVT_EXAMPLE_INVALID']);
    expect(message).toContain('#/1');
    expect(message).toContain('EVENT_ENVELOPE_INVALID at /event_id');
    expect(message).not.toContain('secret-token-do-not-leak');
  });

  test('an empty examples file, a broken schema and a duplicate are all reported together', () => {
    const codes = findingCodes(() =>
      createFixtureEventContracts({
        events: [
          {
            constant: 'CONSENT_GRANTED',
            owner: 'customer-identity',
            payloadSchema: CONSENT_PAYLOAD_SCHEMA,
            examples: [],
          },
          { constant: 'CONSENT_GRANTED', owner: 'customer-identity' },
          {
            constant: 'WORK_COMPLETED',
            owner: 'service-execution',
            payloadSchema: { type: 'object', bogusKeyword: 1 },
            examples: [consentGrantedEnvelope()],
          },
        ],
      }),
    );
    expect(codes.sort()).toEqual([
      'EVT_EXAMPLES_INVALID',
      'EVT_REGISTRY_DUPLICATE',
      'EVT_REGISTRY_DUPLICATE',
      'EVT_SCHEMA_INVALID',
    ]);
  });

  test('an example that belongs to another event or version is refused, even if it is a valid event', () => {
    const foreign = consentGrantedEnvelope({
      event_type: 'fixora.customer_identity.user_registered',
      metadata: {
        producer: 'customer-identity',
        schema: 'fixora.customer_identity.user_registered.v1',
      },
    });
    const codes = findingCodes(() =>
      createFixtureEventContracts({
        events: [
          {
            constant: 'CONSENT_GRANTED',
            owner: 'customer-identity',
            payloadSchema: CONSENT_PAYLOAD_SCHEMA,
            examples: [consentGrantedEnvelope(), foreign],
          },
          {
            constant: 'USER_REGISTERED',
            owner: 'customer-identity',
            payloadSchema: CONSENT_PAYLOAD_SCHEMA,
            examples: [foreign],
          },
        ],
      }),
    );
    expect(codes).toEqual(['EVT_EXAMPLE_INVALID']);
  });

  test('a registry that fails its own schema is reported with the pointer', () => {
    const codes = findingCodes(() =>
      createFixtureEventContracts({
        events: [{ constant: 'lower_case', owner: 'customer-identity' }],
      }),
    );
    expect(codes).toEqual(['EVT_REGISTRY_SHAPE']);
  });

  test('an unregistered event type is pending; the fixture cannot register without a schema', () => {
    const contracts = createFixtureEventContracts({
      events: [{ constant: 'USER_REGISTERED', owner: 'customer-identity' }],
    });
    expect(contracts.registeredCount).toBe(0);
    expect(contracts.byType.size).toBe(1);
  });
});

describe('isContractPath', () => {
  test('accepts plain relative JSON files inside the directory and nothing else', () => {
    expect(isContractPath('envelope.v1.schema.json')).toBe(true);
    expect(isContractPath('customer-identity/consent_granted.v1.schema.json')).toBe(true);
    for (const bad of [
      '../secrets.json',
      'customer-identity/../x.json',
      '/etc/passwd.json',
      'a/b.yaml',
      'A.json',
      'a/.hidden.json',
      '',
    ]) {
      expect(isContractPath(bad)).toBe(false);
    }
  });
});
