/**
 * Fixture contract trees for the unit tests. Identities are visibly test-only (owner `fixture`,
 * `fixora.fixture.*`); the envelope and registry schemas are the repository's real files, so every
 * test exercises the real envelope v1 contract.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ContractFile, ContractTree } from '../check.js';
import { type FixtureEvent, createFixtureContractTree } from '../testing.js';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const CONTRACTS_ROOT = join(REPO_ROOT, 'contracts', 'events');

export const UUID_A = '11111111-1111-4111-8111-111111111111';
export const UUID_B = '22222222-2222-4222-8222-222222222222';
export const UUID_C = '33333333-3333-4333-8333-333333333333';

/** A closed payload with one required UUID and one optional date-time. */
export const FIXTURE_PAYLOAD_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['thing_id'],
  properties: {
    thing_id: { type: 'string', format: 'uuid' },
    noted_at: { type: 'string', format: 'date-time' },
  },
});

/** A valid `fixora.fixture.thing_happened` v1 envelope; `overrides` replaces top-level keys. */
export function fixtureEnvelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: UUID_A,
    event_type: 'fixora.fixture.thing_happened',
    event_version: 1,
    aggregate_type: 'Thing',
    aggregate_id: UUID_B,
    occurred_at: '2026-03-01T12:00:00Z',
    recorded_at: '2026-03-01T12:00:01.250+00:00',
    actor_type: 'fixture-actor',
    actor_id: UUID_C,
    market_id: UUID_A,
    correlation_id: UUID_B,
    causation_id: null,
    payload: { thing_id: UUID_C },
    metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_happened.v1' },
    ...overrides,
  };
}

/** One registered event (`THING_HAPPENED` v1) and one PENDING identity (`THING_PENDING`). */
export function fixtureEvents(): FixtureEvent[] {
  return [
    {
      owner: 'fixture',
      constant: 'THING_HAPPENED',
      payloadSchema: FIXTURE_PAYLOAD_SCHEMA,
      examples: [fixtureEnvelope()],
    },
    { owner: 'fixture', constant: 'THING_PENDING' },
  ];
}

export function fixtureTree(events: FixtureEvent[] = fixtureEvents()): Promise<ContractTree> {
  return createFixtureContractTree({ contractsRoot: CONTRACTS_ROOT, events });
}

/** Returns a copy of `tree` with `files` replaced by the result of `edit`. */
export function withFiles(
  tree: ContractTree,
  edit: (files: Map<string, ContractFile>) => void,
): ContractTree {
  const files = new Map(tree.files);
  edit(files);
  return { ...tree, files };
}

const FIXTURE_CATALOG = [
  'version: 1',
  'events:',
  '  - constant: THING_HAPPENED',
  '    event_type: fixora.fixture.thing_happened',
  '    owner: fixture',
  '    version: 1',
  '    classification: business_fact',
  '  - constant: THING_PENDING',
  '    event_type: fixora.fixture.thing_pending',
  '    owner: fixture',
  '    version: 1',
  '    classification: business_fact',
  '',
].join('\n');

const FIXTURE_REGISTRY = [
  'version: 1',
  'events:',
  '  - event_type: fixora.fixture.thing_happened',
  '    constant: THING_HAPPENED',
  '    owner: fixture',
  '    version: 1',
  '    schema_path: fixture/thing_happened.v1.schema.json',
  "    description: 'Fixture event (test only).'",
  '    pii_classification: INTERNAL',
  "    retention_class: 'unresolved:FD-14'",
  '',
].join('\n');

/**
 * Writes a complete on-disk repository fixture (catalog, `domains/fixture/manifest.yaml`, the real
 * envelope and registry schemas, a fixture registry, payload schema and examples) and returns its
 * root. Remove it with `removeRepositoryFixture`.
 */
export function makeRepositoryFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'fixora-events-'));
  const write = (relative: string, content: string): void => {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  write('docs/05-platform/canonical-event-registry.yaml', FIXTURE_CATALOG);
  write('domains/fixture/manifest.yaml', 'domain: fixture\n');
  mkdirSync(join(root, 'contracts', 'events'), { recursive: true });
  for (const file of ['envelope.v1.schema.json', 'registry.schema.json', 'README.md']) {
    cpSync(join(CONTRACTS_ROOT, file), join(root, 'contracts', 'events', file));
  }
  write('contracts/events/registry.yaml', FIXTURE_REGISTRY);
  write(
    'contracts/events/fixture/thing_happened.v1.schema.json',
    JSON.stringify({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'urn:fixora:events:fixora.fixture.thing_happened:v1',
      ...FIXTURE_PAYLOAD_SCHEMA,
    }),
  );
  write(
    'contracts/events/fixture/thing_happened.v1.examples.json',
    JSON.stringify({
      examples: [{ name: 'fixture', description: 'Fixture example.', event: fixtureEnvelope() }],
    }),
  );
  return root;
}

export function removeRepositoryFixture(root: string): void {
  rmSync(root, { recursive: true, force: true });
}
