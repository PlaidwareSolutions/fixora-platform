import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  CREDENTIAL_PURPOSES,
  ENTITLEMENT_KEYS,
  EXTERNAL_SUBJECT_TYPES,
  INTEGRATION_STATES,
  OPERATION_AGGREGATES,
  WEBHOOK_DELIVERY_STATES,
  isEntitlementKey,
  isExternalSubjectType,
} from './vocabulary.js';

/**
 * FIX-ECO-001 decisions D-6, D-9 to D-11, D-14: the vocabularies equal their sources. The state
 * sets are parsed from Ecosystem specification section 5; the entitlement keys (and delivery event
 * types) from the section 9 event table and the manifest's `publishes`, so a domain event added
 * elsewhere, or another domain's event, can never join the list unnoticed (OD-W10-04 A).
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const spec = read('../../../../../docs/04-domains/13-ecosystem.md');
const manifest = read('../../../manifest.yaml');

const section = (heading: string): string => {
  const start = spec.indexOf(`\n# ${heading}`);
  const end = spec.indexOf('\n# ', start + 1);
  return spec.slice(start, end);
};
const states = section('5. State Machines');
const block = /```text\n([\s\S]*?)```/.exec(states)?.[1] ?? '';
const [integrationPart, deliveryPart] = block.split('WebhookDelivery:');
const tokens = (text: string | undefined): string[] => [
  ...new Set([...(text ?? '').matchAll(/\b[A-Z][A-Z_]{2,}\b/g)].map((m) => m[0])),
];

describe('FIX-ECO-001: the closed vocabularies', () => {
  test('the integration states are exactly those of specification section 5', () => {
    expect(integrationPart).toContain('Integration:');
    expect([...INTEGRATION_STATES].sort()).toEqual(tokens(integrationPart).sort());
  });

  test('the webhook delivery states are exactly those of specification section 5', () => {
    expect([...WEBHOOK_DELIVERY_STATES].sort()).toEqual(tokens(deliveryPart).sort());
  });

  test('the entitlement keys are the eight events of section 9 and of the manifest, and the test event (OD-W10-04 A; FIX-ECO-004 D-5)', () => {
    const table = [
      ...section('9. Published Canonical Events').matchAll(/^\| `([A-Z_]+)` \|/gm),
    ].map((m) => m[1]);
    const publishes = [
      ...(/^publishes:\n((?: {2}- [A-Z_]+\n)+)/m.exec(manifest)?.[1] ?? '').matchAll(
        /- ([A-Z_]+)/g,
      ),
    ].map((m) => m[1]);
    expect(table).toHaveLength(8);
    expect([...ENTITLEMENT_KEYS]).toEqual([...table, 'WEBHOOK_TEST']);
    expect([...ENTITLEMENT_KEYS]).toEqual([...publishes, 'WEBHOOK_TEST']);
  });

  test('no other domain event can be an entitlement key', () => {
    for (const foreign of [
      'WORK_COMPLETED',
      'SERVICE_REQUESTED',
      'PROPERTY_CREATED',
      'USER_DELETION_DUE',
    ]) {
      expect(isEntitlementKey(foreign), foreign).toBe(false);
    }
  });

  test('only Ecosystem records can be mapped by an external identifier (OD-W10-04 A; G-12)', () => {
    expect([...EXTERNAL_SUBJECT_TYPES]).toEqual(['PARTNER', 'PARTNER_ORGANIZATION']);
    for (const foreign of ['USER', 'HOUSEHOLD', 'PROPERTY', 'EQUIPMENT', 'WORK_ORDER']) {
      expect(isExternalSubjectType(foreign), foreign).toBe(false);
    }
  });

  test('the credential purposes and operation aggregates are the plan lists', () => {
    expect([...CREDENTIAL_PURPOSES]).toEqual(['OUTBOUND_SIGNING', 'INBOUND_VERIFICATION']);
    expect([...OPERATION_AGGREGATES]).toEqual([
      'Partner',
      'Integration',
      'WebhookDelivery',
      'PartnerEntitlement',
      'ExternalIdentifier',
      'ExternalCatalogReference',
      'SyncCheckpoint',
    ]);
  });
});
