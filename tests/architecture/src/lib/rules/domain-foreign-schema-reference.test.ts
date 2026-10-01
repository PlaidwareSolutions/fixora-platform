import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import {
  domainForeignSchemaReferenceRule,
  foreignSchemaReferences,
  ownedSchemaOf,
} from './domain-foreign-schema-reference.js';

/**
 * The rule reads each domain's `owns.schema` from its manifest, as it does in the repository; the
 * base fixture carries no manifests, so these tests add the smallest block-style manifest that
 * states ownership for the three fixture domains.
 */
const manifest = (dir: string): string =>
  `domain: ${dir}\nversion: 1\nowns:\n  # the owning schema\n  schema: ${dir}\n  entities:\n    - Thing\npublishes: []\n`;
const MANIFESTS = {
  'domains/alpha/manifest.yaml': manifest('alpha'),
  'domains/beta/manifest.yaml': manifest('beta'),
  'domains/gamma/manifest.yaml': manifest('gamma'),
};

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture({ ...MANIFESTS, ...files });
  roots.push(root);
  return domainForeignSchemaReferenceRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const REPOSITORY = 'domains/alpha/src/infrastructure/repositories/probe-repository.ts';
const MESSAGE = (schema: string): string =>
  `domain @fixora/domain-alpha (schema "alpha") references the schema "${schema}" in SQL; a domain reads and writes only its own schema, reaches platform tables through the platform packages that take its transaction, and reaches another domain only through its public interface or canonical events`;

describe('ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE', () => {
  test('the clean fixture passes once ownership is known', () => {
    expect(run()).toEqual([]);
  });

  test("a repository naming another domain's schema or the platform schema in SQL is rejected, by line, with the qualified name", () => {
    expect(
      run({
        [REPOSITORY]: [
          "export const a = 'INSERT INTO beta.things (id) VALUES ($1)';",
          'export const b = `UPDATE "gamma"."things" SET state = $1 WHERE id = $2`;',
          "export const c = 'SELECT id FROM platform.outbox_events WHERE published_at IS NULL';",
          "export const d = 'DELETE FROM alpha.things WHERE id = $1'; // own schema",
          '',
        ].join('\n'),
      }),
    ).toEqual([
      `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE [${REPOSITORY}:1] "beta.things": ${MESSAGE('beta')}`,
      `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE [${REPOSITORY}:2] "\\"gamma\\".\\"things\\"": ${MESSAGE('gamma')}`,
      `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE [${REPOSITORY}:3] "platform.outbox_events": ${MESSAGE('platform')}`,
    ]);
  });

  test("a domain's own schema passes in every target form", () => {
    expect(
      run({
        [REPOSITORY]:
          "export const sql = ['INSERT INTO alpha.things (id) VALUES ($1)', 'SELECT t.id FROM alpha.things t JOIN alpha.others o ON o.id = t.id', 'UPDATE ONLY alpha.things SET x = 1', 'LOCK TABLE alpha.things', 'TRUNCATE alpha.things', 'DELETE FROM \"alpha\".\"things\"'];\n",
      }),
    ).toEqual([]);
  });

  test('module specifiers and ordinary prose are not matched', () => {
    expect(
      run({
        'domains/alpha/src/domain/entities/beta.ts': 'export const beta = 1;\n',
        [REPOSITORY]: [
          "import { beta } from '../../domain/entities/beta.js';",
          "export const mod = import('../../domain/entities/beta.js');",
          "export const prose = ['see beta.ts for details', 'Welcome home. Please update beta. Thanks', 'lock gamma. then continue', 'from beta .things', beta];",
          '',
        ].join('\n'),
      }),
    ).toEqual([]);
  });

  test('the static spans of a template expression are checked; interpolated parts are not (a documented limit)', () => {
    expect(
      run({
        [REPOSITORY]: [
          'const schema = "beta";',
          'const id = 1;',
          'export const dynamic = `SELECT * FROM ${schema}.things WHERE id = ${id}`;',
          'export const literal = `SELECT * FROM beta.things WHERE id = ${id}`;',
          'export const tail = `SELECT ${id} AS id FROM "beta".things`;',
          '',
        ].join('\n'),
      }),
    ).toEqual([
      `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE [${REPOSITORY}:4] "beta.things": ${MESSAGE('beta')}`,
      `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE [${REPOSITORY}:5] "\\"beta\\".things": ${MESSAGE('beta')}`,
    ]);
  });

  test('bare names fold to lower case as PostgreSQL does; quoted names are taken verbatim', () => {
    expect(
      run({
        [REPOSITORY]:
          "export const sql = ['SELECT 1 FROM BETA.Things', 'SELECT 1 FROM \"Beta\".things'];\n",
      }),
    ).toEqual([
      `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE [${REPOSITORY}:1] "BETA.Things": ${MESSAGE('beta')}`,
    ]);
  });

  test('a domain whose ownership cannot be read fails closed with ARCH_SCAN_FAILED', () => {
    const missing = makeFixture({
      ...MANIFESTS,
      'domains/alpha/manifest.yaml': 'domain: alpha\nversion: 1\n',
    });
    roots.push(missing);
    expect(domainForeignSchemaReferenceRule(scanWorkspace(missing)).map(formatViolation)).toEqual([
      'ARCH_SCAN_FAILED [domains/alpha/manifest.yaml]: the owning schema of @fixora/domain-alpha could not be read from owns.schema of its manifest, so the foreign-schema rule cannot determine ownership',
    ]);
    const absent = makeFixture({ ...MANIFESTS, 'domains/beta/manifest.yaml': '' });
    roots.push(absent);
    expect(domainForeignSchemaReferenceRule(scanWorkspace(absent)).map(formatViolation)).toEqual([
      'ARCH_SCAN_FAILED [domains/beta/manifest.yaml]: the owning schema of @fixora/domain-beta could not be read from owns.schema of its manifest, so the foreign-schema rule cannot determine ownership',
    ]);
  });

  test("applications, platform and shared packages are not this rule's concern", () => {
    expect(
      run({
        'apps/api/src/sql.ts': "export const sql = 'UPDATE alpha.things SET x = 1';\n",
        'platform/database/src/probe.ts':
          "export const sql = 'INSERT INTO beta.things (id) VALUES ($1)';\n",
        'packages/shared/src/sql.ts': "export const sql = 'SELECT 1 FROM gamma.things';\n",
      }),
    ).toEqual([]);
  });

  test('ownedSchemaOf reads a block-style manifest and refuses an ambiguous or missing one', () => {
    expect(ownedSchemaOf(manifest('commerce'))).toBe('commerce');
    expect(ownedSchemaOf('owns:\n  schema: a\n  schema: b\n')).toBeNull();
    expect(ownedSchemaOf('owns:\n  entities:\n    - X\npublishes: []\n')).toBeNull();
    expect(ownedSchemaOf('domain: x\n')).toBeNull();
    expect(ownedSchemaOf('owns:\n  schema: Not-Valid\n')).toBeNull();
  });

  test('foreignSchemaReferences recognises every target keyword and ignores unapproved schemas', () => {
    const approved = new Set(['alpha', 'beta', 'platform']);
    const refs = (text: string) =>
      foreignSchemaReferences(text, approved, 'alpha').map((r) => r.token);
    expect(
      refs(
        'INSERT INTO beta.a; UPDATE beta.b; DELETE FROM beta.c; SELECT 1 FROM x JOIN beta.d; LOCK TABLE beta.e; TRUNCATE beta.f; SELECT * FROM ONLY beta.g',
      ),
    ).toEqual(['beta.a', 'beta.b', 'beta.c', 'beta.d', 'beta.e', 'beta.f', 'beta.g']);
    expect(refs('SELECT 1 FROM public.things JOIN other.things')).toEqual([]);
    expect(refs('SELECT 1 FROM alpha.things')).toEqual([]);
    expect(refs("SELECT nextval('beta.seq')")).toEqual([]); // a documented limit
  });
});
