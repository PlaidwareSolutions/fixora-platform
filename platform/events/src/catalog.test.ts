import { describe, expect, test } from 'vitest';

import { EVENT_TYPE_PATTERN, checkCatalog, deriveEventType } from './catalog.js';

const DOMAINS = new Set(['customer-identity', 'service-execution', 'fixture']);

const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  constant: 'CONSENT_GRANTED',
  event_type: 'fixora.customer_identity.consent_granted',
  owner: 'customer-identity',
  version: 1,
  classification: 'business_fact',
  ...overrides,
});

const check = (events: unknown[], top: Record<string, unknown> = {}) =>
  checkCatalog({ version: 1, events, ...top }, DOMAINS, 'catalog.yaml');

const messages = (events: unknown[]): string[] =>
  check(events).findings.map((finding) => `${finding.code} ${finding.path}: ${finding.message}`);

describe('naming rule (founder decision D3 / D-3)', () => {
  test('the event type is the owner directory with - replaced by _ and the constant in lower case', () => {
    expect(deriveEventType('customer-identity', 'CONSENT_GRANTED')).toBe(
      'fixora.customer_identity.consent_granted',
    );
    expect(deriveEventType('service-execution', 'WORK_COMPLETED')).toBe(
      'fixora.service_execution.work_completed',
    );
    expect(deriveEventType('commerce', 'PAYMENT_CAPTURED')).toBe(
      'fixora.commerce.payment_captured',
    );
  });

  test('the derived name passes and is accepted with its owner', () => {
    expect(check([entry()]).findings).toEqual([]);
    expect(
      check([
        entry({
          constant: 'WORK_COMPLETED',
          event_type: 'fixora.service_execution.work_completed',
          owner: 'service-execution',
        }),
      ]).findings,
    ).toEqual([]);
  });

  test.each([
    [
      'prose short segment (service)',
      'service-execution',
      'WORK_COMPLETED',
      'fixora.service.work_completed',
    ],
    [
      'prose short segment (identity)',
      'customer-identity',
      'CONSENT_GRANTED',
      'fixora.identity.consent_granted',
    ],
    [
      'version suffix',
      'customer-identity',
      'CONSENT_GRANTED',
      'fixora.customer_identity.consent_granted.v1',
    ],
    ['dotted roadmap scheme', 'fixture', 'EQUIPMENT_REPLACED', 'fixora.home.equipment.replaced'],
    [
      'mismatched fact segment',
      'customer-identity',
      'CONSENT_GRANTED',
      'fixora.customer_identity.consent_given',
    ],
  ])('%s is rejected', (_label, owner, constant, eventType) => {
    const found = check([entry({ owner, constant, event_type: eventType })]).findings;
    expect(found.map((finding) => finding.code)).toEqual(['EVT_CATALOG_INVALID']);
    expect(found[0]?.path).toBe('catalog.yaml#/events/0');
    expect(found[0]?.message).toMatch(/event_type/);
  });

  test('the grammar has exactly three dot-separated lower-case snake segments', () => {
    expect(EVENT_TYPE_PATTERN.test('fixora.customer_identity.consent_granted')).toBe(true);
    for (const bad of [
      'fixora.Customer.consent',
      'fixora.customer-identity.consent_granted',
      'fixora.customer_identity',
      'other.customer_identity.consent_granted',
      'fixora.customer_identity.consent__granted',
      'fixora.customer_identity.consent_granted.',
    ]) {
      expect(EVENT_TYPE_PATTERN.test(bad), bad).toBe(false);
    }
  });
});

describe('EVT_CATALOG_INVALID (level 1 rules)', () => {
  test('a missing or extra key is rejected', () => {
    const missing = entry();
    delete missing.classification;
    expect(messages([missing])).toEqual([
      'EVT_CATALOG_INVALID catalog.yaml#/events/0: missing key "classification"',
      'EVT_CATALOG_INVALID catalog.yaml#/events/0: "classification" must be "business_fact"',
    ]);
    expect(messages([entry({ schema_path: 'x' })])).toEqual([
      'EVT_CATALOG_INVALID catalog.yaml#/events/0: unexpected key "schema_path"',
    ]);
  });

  test('a bad constant, unknown owner, version 0 and wrong classification are rejected', () => {
    expect(messages([entry({ constant: 'consent_granted' })])[0]).toMatch(/upper-case snake/);
    expect(
      messages([entry({ owner: 'identity', event_type: 'fixora.identity.consent_granted' })])[0],
    ).toMatch(/domain directory/);
    expect(messages([entry({ version: 0 })])[0]).toMatch(/integer of at least 1/);
    expect(messages([entry({ version: 1.5 })])[0]).toMatch(/integer of at least 1/);
    expect(messages([entry({ classification: 'derived' })])[0]).toMatch(/business_fact/);
  });

  test('a duplicate identity is rejected; the same constant at another version is not', () => {
    expect(messages([entry(), entry()])).toEqual([
      'EVT_CATALOG_INVALID catalog.yaml#/events/1: duplicate identity: constant CONSENT_GRANTED v1',
      'EVT_CATALOG_INVALID catalog.yaml#/events/1: duplicate identity: event_type fixora.customer_identity.consent_granted v1',
    ]);
    const result = check([entry(), entry({ version: 2 })]);
    expect(result.findings).toEqual([]);
    expect(result.entries).toHaveLength(2);
  });

  test('the document must be version 1 with a non-empty events list and no other key', () => {
    expect(checkCatalog([], DOMAINS, 'c').findings.map((finding) => finding.message)).toEqual([
      'the catalog must be a map with "version" and "events"',
    ]);
    expect(check([]).findings.map((finding) => finding.message)).toEqual([
      'top-level "events" must be a non-empty list',
    ]);
    expect(
      check([entry()], { version: 2, extra: true }).findings.map((finding) => finding.message),
    ).toEqual(['unexpected top-level key "extra"', 'top-level "version" must be 1']);
    expect(check(['not a map']).findings.map((finding) => finding.message)).toEqual([
      'an entry must be a map',
    ]);
  });

  test('valid entries are returned frozen', () => {
    const [first] = check([entry()]).entries;
    expect(first).toEqual(entry());
    expect(Object.isFrozen(first)).toBe(true);
  });
});
