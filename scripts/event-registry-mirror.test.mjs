/**
 * FIX-EVT-001, decision D3: `contracts/events/registry.json` mirrors the identities of
 * `docs/05-platform/canonical-event-registry.yaml` (constant, event type, owner, version,
 * classification), adding only a registration status and, for registered events, the payload
 * schema and examples paths. Any drift between the two fails here, so the human-maintained catalog
 * and the machine-readable registry cannot disagree on `main`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { parseYamlSubset } from './manifest-yaml.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const yaml = parseYamlSubset(
  readFileSync(join(repoRoot, 'docs/05-platform/canonical-event-registry.yaml'), 'utf8'),
);
const json = JSON.parse(readFileSync(join(repoRoot, 'contracts/events/registry.json'), 'utf8'));

const identity = (entry) => ({
  constant: entry.constant,
  event_type: entry.event_type,
  owner: entry.owner,
  version: Number(entry.version),
  classification: entry.classification,
});

describe('the machine-readable event registry mirrors the catalog', () => {
  test('same identities, same order', () => {
    assert.equal(json.version, 1);
    assert.deepEqual(json.envelope, { version: 1, schema: 'envelope.v1.schema.json' });
    assert.equal(json.events.length, yaml.events.length);
    assert.deepEqual(json.events.map(identity), yaml.events.map(identity));
  });

  test('every entry carries a status and only registered entries name their contract files and metadata', () => {
    // FIX-HOME-004 D9: a registered entry also records pii_classification and retention_class
    // (Canonical Event Catalog section 24); a pending entry has no payload to classify
    const registeredOnly = ['payload_schema', 'examples', 'pii_classification', 'retention_class'];
    for (const entry of json.events) {
      assert.ok(['pending', 'registered'].includes(entry.status), `${entry.constant}: status`);
      const named = registeredOnly.filter((key) => key in entry);
      if (entry.status === 'registered') assert.deepEqual(named, registeredOnly);
      else assert.deepEqual(named, []);
      assert.deepEqual(
        Object.keys(entry).sort(),
        [
          'classification',
          'constant',
          'event_type',
          ...(entry.status === 'registered' ? registeredOnly : []),
          'owner',
          'status',
          'version',
        ].sort(),
      );
    }
  });

  test('every owner is one of the domain directories', () => {
    for (const entry of json.events) {
      assert.ok(
        existsSync(join(repoRoot, 'domains', entry.owner, 'manifest.yaml')),
        `${entry.constant}: owner ${entry.owner} is not a domain directory`,
      );
    }
  });
});
