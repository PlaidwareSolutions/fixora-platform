import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

import type { CatalogEntry } from './catalog.js';
import { checkRegistry, examplesPathFor, expectedSchemaPath } from './registry.js';
import { compileSchema, createSchemaEvaluator } from './schema.js';
import { CONTRACTS_ROOT } from './test-support/fixtures.js';

const registrySchema = JSON.parse(
  readFileSync(join(CONTRACTS_ROOT, 'registry.schema.json'), 'utf8'),
) as Record<string, unknown>;
const compiled = compileSchema(createSchemaEvaluator(), registrySchema);
if (!compiled.ok) throw new Error(compiled.reason);
const validateShape = compiled.validate;

const CATALOG: CatalogEntry[] = [
  {
    constant: 'CONSENT_GRANTED',
    event_type: 'fixora.customer_identity.consent_granted',
    owner: 'customer-identity',
    version: 1,
    classification: 'business_fact',
  },
  {
    constant: 'CONSENT_WITHDRAWN',
    event_type: 'fixora.customer_identity.consent_withdrawn',
    owner: 'customer-identity',
    version: 1,
    classification: 'business_fact',
  },
];

const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  event_type: 'fixora.customer_identity.consent_granted',
  constant: 'CONSENT_GRANTED',
  owner: 'customer-identity',
  version: 1,
  schema_path: 'customer-identity/consent_granted.v1.schema.json',
  description: 'A consent became GRANTED.',
  pii_classification: 'CONFIDENTIAL',
  retention_class: 'unresolved:FD-14',
  ...overrides,
});

const check = (events: unknown[]) =>
  checkRegistry({ version: 1, events }, validateShape, CATALOG, 'registry.yaml');
const codes = (events: unknown[]): string[] => check(events).findings.map((item) => item.code);

describe('contracts registry (level 2)', () => {
  test('a registry that is a strict subset of the catalog passes', () => {
    const result = check([entry()]);
    expect(result.findings).toEqual([]);
    expect(result.entries).toEqual([entry()]);
    expect(check([]).findings).toEqual([]);
  });

  test.each([
    [
      'a missing field',
      (() => {
        const value = entry();
        delete value.description;
        return value;
      })(),
    ],
    ['an empty description', entry({ description: '   ' })],
    ['an unknown classification', entry({ pii_classification: 'SECRET' })],
    ['a retention other than the FD-14 placeholder', entry({ retention_class: 'P7Y' })],
    ['a malformed schema_path', entry({ schema_path: '../outside.json' })],
    ['an absolute schema_path', entry({ schema_path: '/etc/consent_granted.v1.schema.json' })],
    ['a version below 1', entry({ version: 0 })],
    ['an extra field', entry({ status: 'REGISTERED' })],
  ])('EVT_REGISTRY_INVALID: %s fails registry.schema.json', (_label, value) => {
    const result = check([value]);
    expect(result.findings.length).toBeGreaterThan(0);
    expect(new Set(result.findings.map((item) => item.code))).toEqual(
      new Set(['EVT_REGISTRY_INVALID']),
    );
    expect(result.findings[0]?.message).toMatch(/registry\.schema\.json/);
    expect(result.entries).toEqual([]);
  });

  test('EVT_REGISTRY_INVALID: a schema_path not derived from owner, constant and version', () => {
    expect(
      check([entry({ schema_path: 'customer-identity/consent_granted.v2.schema.json' })]).findings,
    ).toEqual([
      {
        code: 'EVT_REGISTRY_INVALID',
        path: 'registry.yaml#/events/0',
        message: '"schema_path" must be "customer-identity/consent_granted.v1.schema.json"',
      },
    ]);
  });

  test('EVT_REGISTRY_INVALID: a duplicate entry', () => {
    expect(codes([entry(), entry()])).toEqual(['EVT_REGISTRY_INVALID', 'EVT_REGISTRY_INVALID']);
  });

  test('EVT_REGISTRY_NOT_IN_CATALOG: owner, event_type or version differing from the catalog', () => {
    expect(
      codes([
        entry({
          owner: 'service-execution',
          event_type: 'fixora.service_execution.consent_granted',
          schema_path: 'service-execution/consent_granted.v1.schema.json',
        }),
      ]),
    ).toEqual(['EVT_REGISTRY_NOT_IN_CATALOG']);
    expect(
      codes([
        entry({ version: 2, schema_path: 'customer-identity/consent_granted.v2.schema.json' }),
      ]),
    ).toEqual(['EVT_REGISTRY_NOT_IN_CATALOG']);
    expect(
      codes([
        entry({
          constant: 'CONSENT_RENEWED',
          event_type: 'fixora.customer_identity.consent_renewed',
          schema_path: 'customer-identity/consent_renewed.v1.schema.json',
        }),
      ]),
    ).toEqual(['EVT_REGISTRY_NOT_IN_CATALOG']);
  });

  test('EVT_REGISTRY_INVALID: an event_type that is not the owner-derived name', () => {
    expect(codes([entry({ event_type: 'fixora.identity.consent_granted' })])).toEqual([
      'EVT_REGISTRY_INVALID',
      'EVT_REGISTRY_NOT_IN_CATALOG',
    ]);
  });

  test('schema and examples paths', () => {
    expect(expectedSchemaPath('customer-identity', 'CONSENT_GRANTED', 1)).toBe(
      'customer-identity/consent_granted.v1.schema.json',
    );
    expect(examplesPathFor('customer-identity/consent_granted.v1.schema.json')).toBe(
      'customer-identity/consent_granted.v1.examples.json',
    );
  });
});
