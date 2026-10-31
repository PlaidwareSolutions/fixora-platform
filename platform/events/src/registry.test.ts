import { describe, expect, test } from 'vitest';

import { EVENT_TYPE_PATTERN, expectedEventType, readRegistry } from './registry.js';

const entry = (constant: string, owner: string, extra: Record<string, unknown> = {}) => ({
  constant,
  event_type: expectedEventType(owner, constant),
  owner,
  version: 1,
  classification: 'business_fact',
  status: 'pending',
  ...extra,
});

const document = (events: unknown[]) => ({
  version: 1,
  envelope: { version: 1, schema: 'envelope.v1.schema.json' },
  events,
});

describe('the naming rule', () => {
  test('derives the type from the owner directory and the constant', () => {
    expect(expectedEventType('customer-identity', 'CONSENT_GRANTED')).toBe(
      'fixora.customer_identity.consent_granted',
    );
    expect(expectedEventType('commerce', 'PAYMENT_CAPTURED')).toBe(
      'fixora.commerce.payment_captured',
    );
    expect(EVENT_TYPE_PATTERN.test('fixora.marketplace_fulfillment.technician_assigned')).toBe(
      true,
    );
    for (const bad of [
      'fixora.identity.consent_granted.v1',
      'fixora.Identity.consent_granted',
      'identity.consent_granted',
      'fixora.customer-identity.consent_granted',
      'fixora.customer_identity.',
    ]) {
      expect(EVENT_TYPE_PATTERN.test(bad)).toBe(false);
    }
  });
});

describe('readRegistry', () => {
  test('reads a valid document into frozen entries', () => {
    const { document: read, findings } = readRegistry(
      document([
        entry('CONSENT_GRANTED', 'customer-identity', {
          status: 'registered',
          payload_schema: 'customer-identity/consent_granted.v1.schema.json',
          examples: 'customer-identity/consent_granted.v1.examples.json',
        }),
        entry('PAYMENT_CAPTURED', 'commerce'),
      ]),
    );
    expect(findings).toEqual([]);
    expect(read?.events).toHaveLength(2);
    expect(read?.events[0]).toEqual({
      constant: 'CONSENT_GRANTED',
      eventType: 'fixora.customer_identity.consent_granted',
      owner: 'customer-identity',
      version: 1,
      classification: 'business_fact',
      status: 'registered',
      payloadSchema: 'customer-identity/consent_granted.v1.schema.json',
      examples: 'customer-identity/consent_granted.v1.examples.json',
    });
    expect(read?.events[1]?.status).toBe('pending');
    expect('payloadSchema' in (read?.events[1] ?? {})).toBe(false);
    expect(Object.isFrozen(read)).toBe(true);
    expect(Object.isFrozen(read?.events[0])).toBe(true);
  });

  test('a second version of an event is a new entry, not a duplicate', () => {
    const { document: read, findings } = readRegistry(
      document([
        entry('CONSENT_GRANTED', 'customer-identity'),
        entry('CONSENT_GRANTED', 'customer-identity', { version: 2 }),
      ]),
    );
    expect(findings).toEqual([]);
    expect(read?.events.map((event) => event.version)).toEqual([1, 2]);
  });

  test('reports duplicates and a type that breaks the naming rule, as findings not exceptions', () => {
    const { findings } = readRegistry(
      document([
        entry('CONSENT_GRANTED', 'customer-identity'),
        entry('CONSENT_GRANTED', 'customer-identity'),
        {
          ...entry('WORK_COMPLETED', 'service-execution'),
          event_type: 'fixora.service.work_completed',
        },
      ]),
    );
    expect(findings.map((finding) => finding.code)).toEqual([
      'EVT_REGISTRY_DUPLICATE',
      'EVT_REGISTRY_DUPLICATE',
      'EVT_REGISTRY_NAMING',
    ]);
    expect(findings[0]?.message).toContain('version 1');
    expect(findings[2]?.message).toContain('fixora.service_execution.work_completed');
  });

  test('a registered entry must name its files by the <owner>/<fact>.v<n> convention', () => {
    const { findings } = readRegistry(
      document([
        entry('CONSENT_GRANTED', 'customer-identity', {
          status: 'registered',
          payload_schema: 'customer-identity/wrong_name.v9.schema.json',
          examples: 'customer-identity/consent_granted.v1.examples.json',
        }),
      ]),
    );
    expect(findings.map((finding) => finding.code)).toEqual(['EVT_REGISTRY_NAMING']);
    expect(findings[0]?.message).toBe(
      'payload_schema of a registered entry must be customer-identity/consent_granted.v1.schema.json',
    );
  });

  test('a value that is not a registry is one finding and no document', () => {
    for (const value of [null, 'registry', [], { events: 'none' }]) {
      const result = readRegistry(value);
      expect(result.document).toBeUndefined();
      expect(result.findings.map((finding) => finding.code)).toEqual(['EVT_REGISTRY_SHAPE']);
    }
  });
});
