/**
 * FIX-EVT-001 AC-01, on the real tree (`pnpm test:contract`, run in CI on every pull request): the
 * repository's documentation catalog, contracts registry, envelope v1 schema and every registered
 * payload schema and canonical example. Negatives are derived from the real canonical examples, so
 * they prove the production contracts reject violations, not only fixtures. PENDING identities are
 * cataloged, not validated business contracts, and are not claimed here.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, test } from 'vitest';

import { deriveEventType } from '../catalog.js';
import { eventContractPaths, loadEventContracts } from '../load.js';
import { examplesPathFor } from '../registry.js';
import { type EventContracts, type EventValidator, createEventValidator } from '../validate.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const contractsRoot = join(repoRoot, 'contracts', 'events');

let contracts: EventContracts;
let validator: EventValidator;
beforeAll(async () => {
  contracts = await loadEventContracts(eventContractPaths(repoRoot));
  validator = createEventValidator(contracts);
});

interface Example {
  readonly name: string;
  readonly event: Record<string, unknown>;
}

function examplesOf(schemaPath: string): Example[] {
  const document = JSON.parse(
    readFileSync(join(contractsRoot, examplesPathFor(schemaPath)), 'utf8'),
  ) as { examples: Example[] };
  return document.examples;
}

/** The Catalog section 11 table rows: constant, owner, version. */
function catalogTableRows(): string[] {
  const text = readFileSync(join(repoRoot, 'docs/05-platform/canonical-event-catalog.md'), 'utf8');
  const section = text.split('# 11. Initial Canonical Event Catalog')[1]?.split('\n# 12.')[0] ?? '';
  return [
    ...section.matchAll(/^\| `([A-Z0-9_]+)` \| `([a-z-]+)` \| v(\d+) \| Business fact \|$/gm),
  ].map((match) => `${match[1] ?? ''} ${match[2] ?? ''} v${match[3] ?? ''}`);
}

const codesOf = (candidate: unknown): string[] => {
  const result = validator.validateEvent(candidate);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
};

describe('level 1: the documentation catalog', () => {
  test('loads with 161 identities equal to the Catalog section 11 table, row for row', () => {
    expect(contracts.summary.cataloged).toBe(161);
    const rows = catalogTableRows();
    expect(rows).toHaveLength(161);
    expect(
      contracts.catalog.map(
        (entry) => `${entry.constant} ${entry.owner} v${String(entry.version)}`,
      ),
    ).toEqual(rows);
  });

  test('every identifier is owner-derived (D3 / D-3): nothing is renamed', () => {
    for (const entry of contracts.catalog) {
      expect(entry.event_type).toBe(deriveEventType(entry.owner, entry.constant));
    }
  });

  test('the thirteen owner segments', () => {
    expect([...new Set(contracts.catalog.map((entry) => entry.event_type.split('.')[1]))]).toEqual([
      'customer_identity',
      'home_intelligence',
      'diagnosis_ai',
      'marketplace_supply',
      'marketplace_fulfillment',
      'service_execution',
      'commerce',
      'trust_risk',
      'engagement',
      'growth',
      'operations',
      'intelligence',
      'ecosystem',
    ]);
  });
});

describe('level 2: the contracts registry', () => {
  test('is a valid subset of the catalog: CONSENT_GRANTED v1 registered, the rest PENDING', () => {
    expect(contracts.summary).toEqual({ cataloged: 161, registered: 1, pending: 160 });
    expect(contracts.registered).toHaveLength(1);
    const [entry] = contracts.registered;
    expect(Object.keys(entry ?? {}).sort()).toEqual(
      [
        'event_type',
        'constant',
        'owner',
        'version',
        'schema_path',
        'description',
        'pii_classification',
        'retention_class',
      ].sort(),
    );
    expect(entry).toMatchObject({
      event_type: 'fixora.customer_identity.consent_granted',
      constant: 'CONSENT_GRANTED',
      owner: 'customer-identity',
      version: 1,
      schema_path: 'customer-identity/consent_granted.v1.schema.json',
      pii_classification: 'CONFIDENTIAL',
      retention_class: 'unresolved:FD-14',
    });
    expect(entry?.description).toMatch(/GRANTED/);
    const catalogKeys = new Set(
      contracts.catalog.map(
        (entry) => `${entry.constant}|${entry.event_type}|${entry.owner}|${String(entry.version)}`,
      ),
    );
    for (const entry of contracts.registered) {
      expect(
        catalogKeys.has(
          `${entry.constant}|${entry.event_type}|${entry.owner}|${String(entry.version)}`,
        ),
      ).toBe(true);
    }
    expect(contracts.statusOf('fixora.customer_identity.consent_withdrawn', 1)).toBe('PENDING');
  });

  test('every canonical example of every registered event validates (positive AC-01 evidence)', () => {
    let count = 0;
    for (const entry of contracts.registered) {
      const examples = examplesOf(entry.schema_path);
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples) {
        const result = validator.validateEvent(example.event);
        expect(result.ok, example.name).toBe(true);
        if (result.ok) {
          expect(result.event.event_type).toBe(entry.event_type);
          expect(result.event.event_version).toBe(entry.version);
        }
        count += 1;
      }
    }
    expect(count).toBeGreaterThanOrEqual(2);
  });
});

describe('real-tree negatives derived from the CONSENT_GRANTED v1 canonical examples', () => {
  const base = (): Record<string, unknown> =>
    structuredClone(examplesOf('customer-identity/consent_granted.v1.schema.json')[1]?.event ?? {});
  const withPayload = (edit: (payload: Record<string, unknown>) => void) => {
    const event = base();
    edit(event.payload as Record<string, unknown>);
    return event;
  };

  test('the base example is valid', () => {
    expect(codesOf(base())).toEqual([]);
  });

  test('nested actor is EVENT_ENVELOPE_INVALID', () => {
    const event = base();
    event.actor = { type: event.actor_type, id: event.actor_id };
    delete event.actor_type;
    delete event.actor_id;
    expect(new Set(codesOf(event))).toEqual(new Set(['EVENT_ENVELOPE_INVALID']));
  });

  test('a non-UUID correlation_id is EVENT_ENVELOPE_INVALID', () => {
    expect(codesOf({ ...base(), correlation_id: 'req-7f3a' })).toEqual(['EVENT_ENVELOPE_INVALID']);
  });

  test('status WITHDRAWN is EVENT_PAYLOAD_INVALID', () => {
    expect(codesOf(withPayload((payload) => (payload.status = 'WITHDRAWN')))).toEqual([
      'EVENT_PAYLOAD_INVALID',
    ]);
  });

  test('a missing effective_at is EVENT_PAYLOAD_INVALID', () => {
    expect(codesOf(withPayload((payload) => delete payload.effective_at))).toEqual([
      'EVENT_PAYLOAD_INVALID',
    ]);
  });

  test('an undeclared payload key is EVENT_PAYLOAD_INVALID', () => {
    expect(codesOf(withPayload((payload) => (payload.email = 'person@example.invalid')))).toEqual([
      'EVENT_PAYLOAD_INVALID',
    ]);
  });

  test('event_version 2 is EVENT_VERSION_UNSUPPORTED, never read as v1', () => {
    const event = base();
    event.event_version = 2;
    event.metadata = {
      producer: 'customer-identity',
      schema: 'fixora.customer_identity.consent_granted.v2',
    };
    expect(codesOf(event)).toEqual(['EVENT_VERSION_UNSUPPORTED']);
  });

  test('a cataloged but PENDING type (CONSENT_WITHDRAWN) is EVENT_TYPE_PENDING', () => {
    const event = base();
    event.event_type = 'fixora.customer_identity.consent_withdrawn';
    event.metadata = {
      producer: 'customer-identity',
      schema: 'fixora.customer_identity.consent_withdrawn.v1',
    };
    expect(codesOf(event)).toEqual(['EVENT_TYPE_PENDING']);
  });

  test('the prose short name fixora.identity.consent_granted is EVENT_TYPE_UNREGISTERED', () => {
    expect(codesOf({ ...base(), event_type: 'fixora.identity.consent_granted' })).toEqual([
      'EVENT_TYPE_UNREGISTERED',
    ]);
  });

  test('metadata.producer service-execution is EVENT_METADATA_MISMATCH', () => {
    const event = base();
    event.metadata = {
      producer: 'service-execution',
      schema: 'fixora.customer_identity.consent_granted.v1',
    };
    expect(codesOf(event)).toEqual(['EVENT_METADATA_MISMATCH']);
  });
});
