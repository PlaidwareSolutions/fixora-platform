import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

import { APPROVED_SCHEMAS, SCHEMA_NAMES, isApprovedSchema } from './schemas.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** `owns.schema` of every domain manifest under domains/, keyed by directory. */
function manifestSchemas(): Map<string, string> {
  const domainsDir = join(repoRoot, 'domains');
  const result = new Map<string, string>();
  for (const dir of readdirSync(domainsDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    // Newlines normalised so a CRLF checkout matches the same pattern.
    const manifest = readFileSync(join(domainsDir, dir.name, 'manifest.yaml'), 'utf8').replaceAll(
      '\r\n',
      '\n',
    );
    const match = /^owns:\n(?:\s+#[^\n]*\n)*\s+schema:\s*([a-z_]+)\s*$/m.exec(manifest);
    if (match?.[1] === undefined) throw new Error(`no owns.schema in ${dir.name}/manifest.yaml`);
    result.set(dir.name, match[1]);
  }
  return result;
}

describe('the approved schema registry (Data Architecture section 3)', () => {
  test('holds exactly the fourteen approved schemas, in the specification order', () => {
    expect(SCHEMA_NAMES).toEqual([
      'identity',
      'home',
      'diagnosis',
      'supply',
      'fulfillment',
      'service',
      'commerce',
      'risk',
      'engagement',
      'growth',
      'operations',
      'intelligence',
      'ecosystem',
      'platform',
    ]);
    expect(APPROVED_SCHEMAS.map((schema) => schema.name)).toEqual([...SCHEMA_NAMES]);
    expect(new Set(SCHEMA_NAMES).size).toBe(14);
  });

  test('maps every schema to its owner and package, verbatim from the specification', () => {
    expect(APPROVED_SCHEMAS).toEqual([
      { name: 'identity', owner: 'Customer & Identity', package: 'customer-identity' },
      { name: 'home', owner: 'Home Intelligence', package: 'home-intelligence' },
      { name: 'diagnosis', owner: 'Diagnosis & AI', package: 'diagnosis-ai' },
      { name: 'supply', owner: 'Marketplace Supply', package: 'marketplace-supply' },
      { name: 'fulfillment', owner: 'Marketplace Fulfillment', package: 'marketplace-fulfillment' },
      { name: 'service', owner: 'Service Execution', package: 'service-execution' },
      { name: 'commerce', owner: 'Commerce', package: 'commerce' },
      { name: 'risk', owner: 'Trust & Risk', package: 'trust-risk' },
      { name: 'engagement', owner: 'Engagement', package: 'engagement' },
      { name: 'growth', owner: 'Growth & Demand Orchestration', package: 'growth' },
      { name: 'operations', owner: 'Operations', package: 'operations' },
      { name: 'intelligence', owner: 'Intelligence Platform', package: 'intelligence' },
      { name: 'ecosystem', owner: 'Ecosystem Platform', package: 'ecosystem' },
      { name: 'platform', owner: 'Shared platform infrastructure', package: 'platform/*' },
    ]);
  });

  test('agrees with the thirteen domain manifests plus platform, and nothing else', () => {
    const manifests = manifestSchemas();
    expect(manifests.size).toBe(13);
    const domainSchemas = APPROVED_SCHEMAS.filter((schema) => schema.name !== 'platform');
    expect(domainSchemas).toHaveLength(13);
    for (const schema of domainSchemas) {
      expect(manifests.get(schema.package)).toBe(schema.name);
    }
    expect(new Set(manifests.values())).toEqual(new Set(domainSchemas.map((s) => s.name)));
    // A fifteenth schema or a renamed one cannot slip in unnoticed.
    expect(['public', 'fixora', 'identity_v2', 'pg_catalog'].some(isApprovedSchema)).toBe(false);
  });

  test('is frozen and the guard accepts only approved names', () => {
    expect(Object.isFrozen(APPROVED_SCHEMAS)).toBe(true);
    expect(Object.isFrozen(SCHEMA_NAMES)).toBe(true);
    for (const schema of APPROVED_SCHEMAS) expect(Object.isFrozen(schema)).toBe(true);
    expect(isApprovedSchema('platform')).toBe(true);
    expect(isApprovedSchema('Platform')).toBe(false);
    expect(isApprovedSchema('')).toBe(false);
    expect(isApprovedSchema(undefined)).toBe(false);
    expect(isApprovedSchema(42)).toBe(false);
  });
});
