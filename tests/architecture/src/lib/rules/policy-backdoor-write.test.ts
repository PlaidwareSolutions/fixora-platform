import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { policyBackdoorWriteRule, policyWrites } from './policy-backdoor-write.js';

/**
 * ARCH_POLICY_BACKDOOR_WRITE (FIX-RISK-001 D12, AC-11). Every target below is built from its parts
 * at run time, so this file holds no literal write to a policy table and the repository-wide run of
 * the rule passes over it without an exemption.
 */
const T = (table: string): string => ['risk', table].join('.');
const Q = (table: string): string => ['"risk"', `"${table}"`].join('.');

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return policyBackdoorWriteRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const MESSAGE = (table: string): string =>
  `writes the policy table risk.${table} outside domains/trust-risk/src/infrastructure/; no migration, seed or script creates or changes a policy definition, version, value or decision (ADR-0010 PE-21): they are written only by the Trust & Risk repositories through the lifecycle commands`;
const FOUND = (path: string, line: number, token: string, table: string): string =>
  `ARCH_POLICY_BACKDOOR_WRITE [${path}:${String(line)}] ${JSON.stringify(token)}: ${MESSAGE(table)}`;

const MIGRATION = 'platform/database/migrations/0099_risk-seed.sql';
const SCRIPT = 'scripts/seed-policy.mjs';
const REPOSITORY =
  'domains/trust-risk/src/infrastructure/repositories/policy-version.repository.ts';
const BUMP = `UPDATE ${T('policy_definitions')} SET activation_guard = activation_guard + 1`;

describe('ARCH_POLICY_BACKDOOR_WRITE', () => {
  test('the clean fixture passes', () => {
    expect(run()).toEqual([]);
  });

  test('a migration inserting a version is rejected, even when its owner is trust-risk', () => {
    expect(
      run({
        [MIGRATION]: [
          '-- owner: trust-risk',
          `INSERT INTO ${T('policy_versions')} (id) VALUES (gen_random_uuid());`,
          '',
        ].join('\n'),
      }),
    ).toEqual([FOUND(MIGRATION, 2, T('policy_versions'), 'policy_versions')]);
  });

  test('a DO block inserting a version is rejected: dollar-quoted bodies are read', () => {
    expect(
      run({
        [MIGRATION]: [
          '-- owner: trust-risk',
          'DO $$',
          'BEGIN',
          `  INSERT INTO ${T('policy_versions')} (id) VALUES (gen_random_uuid());`,
          'END',
          '$$;',
          '',
        ].join('\n'),
      }),
    ).toEqual([FOUND(MIGRATION, 4, T('policy_versions'), 'policy_versions')]);
  });

  test('a script updating a condition is rejected', () => {
    expect(
      run({
        [SCRIPT]: `await client.query('UPDATE ${T('policy_conditions')} SET value = $1');\n`,
      }),
    ).toEqual([FOUND(SCRIPT, 1, T('policy_conditions'), 'policy_conditions')]);
  });

  test('quoted, escaped-quoted and upper-case targets are rejected; quoted names are verbatim', () => {
    const upper = T('policy_decisions').toUpperCase();
    expect(
      run({
        [SCRIPT]: [
          `export const a = 'DELETE FROM ${Q('policy_decisions')} WHERE id = $1';`,
          `export const b = "INSERT INTO ${Q('policy_definitions').replaceAll('"', '\\"')} (name) VALUES ($1)";`,
          `export const c = 'delete from ${upper}';`,
          `export const d = 'DELETE FROM ${['"Risk"', '"policy_decisions"'].join('.')}';`,
          '',
        ].join('\n'),
      }),
    ).toEqual([
      FOUND(SCRIPT, 1, Q('policy_decisions'), 'policy_decisions'),
      FOUND(SCRIPT, 2, Q('policy_definitions'), 'policy_definitions'),
      FOUND(SCRIPT, 3, upper, 'policy_decisions'),
    ]);
  });

  test('every write form is rejected, TRUNCATE lists item by item, in a shell script too', () => {
    const path = 'scripts/reset.sh';
    expect(
      run({
        [path]: [
          `psql -c "UPDATE ONLY ${T('policy_versions')} SET state = 'ACTIVE'"`,
          `psql -c "TRUNCATE TABLE risk.retention_holds, ONLY ${T('policy_conditions')}, ${T('policy_decisions')} CASCADE"`,
          `psql -c "COPY ${T('policy_definitions')} FROM STDIN"`,
          `psql -c "MERGE INTO ${T('policy_versions')} AS v USING x ON true WHEN MATCHED THEN DO NOTHING"`,
          `psql -c "DELETE FROM ONLY ${T('policy_conditions')}"`,
          '',
        ].join('\n'),
      }),
    ).toEqual([
      FOUND(path, 1, T('policy_versions'), 'policy_versions'),
      FOUND(path, 2, T('policy_conditions'), 'policy_conditions'),
      FOUND(path, 2, T('policy_decisions'), 'policy_decisions'),
      FOUND(path, 3, T('policy_definitions'), 'policy_definitions'),
      FOUND(path, 4, T('policy_versions'), 'policy_versions'),
      FOUND(path, 5, T('policy_conditions'), 'policy_conditions'),
    ]);
  });

  test('the exact D7 activation-guard bump is allowed in a migration body', () => {
    expect(
      run({
        [MIGRATION]: [
          '-- owner: trust-risk',
          'CREATE FUNCTION risk.guard() RETURNS trigger LANGUAGE plpgsql AS $$',
          'BEGIN',
          `  ${BUMP}`,
          '  WHERE id = NEW.policy_definition_id;',
          `  ${BUMP.replace(' SET ', '\n    SET  ').replace(' + 1', '+1')};`,
          '  RETURN NEW;',
          'END;',
          '$$;',
          '',
        ].join('\n'),
      }),
    ).toEqual([]);
  });

  test('the bump with a second column, or another column first, is rejected', () => {
    expect(
      run({
        [MIGRATION]: [
          '-- owner: trust-risk',
          `${BUMP}, name = 'x' WHERE id = $1;`,
          `UPDATE ${T('policy_definitions')} SET name = 'x', activation_guard = activation_guard + 1;`,
          `UPDATE ${T('policy_versions')} SET activation_guard = activation_guard + 1;`,
          '',
        ].join('\n'),
      }),
    ).toEqual([
      FOUND(MIGRATION, 2, T('policy_definitions'), 'policy_definitions'),
      FOUND(MIGRATION, 3, T('policy_definitions'), 'policy_definitions'),
      FOUND(MIGRATION, 4, T('policy_versions'), 'policy_versions'),
    ]);
  });

  test('the Trust & Risk infrastructure may write; reads, holds, other schemas and prose pass', () => {
    expect(
      run({
        [REPOSITORY]: `export const sql = ['INSERT INTO ${T('policy_versions')} (id) VALUES ($1)', 'DELETE FROM ${T('policy_conditions')}'];\n`,
        [SCRIPT]: [
          `export const read = 'SELECT * FROM ${T('policy_versions')} JOIN ${T('policy_conditions')} USING (id)';`,
          "export const hold = 'INSERT INTO risk.retention_holds (id) VALUES ($1)';",
          "export const other = 'INSERT INTO identity.policy_versions (id) VALUES ($1)';",
          "export const prose = 'insert into the policy tables is forbidden; update risk. Then copy';",
          `export const trigger = 'CREATE TRIGGER t BEFORE INSERT OR UPDATE ON ${T('policy_versions')}';`,
          '',
        ].join('\n'),
      }),
    ).toEqual([]);
  });

  test('the root docs directory and ignored directories are not read', () => {
    const write = `INSERT INTO ${T('policy_versions')} (id) VALUES (1);\n`;
    expect(
      run({
        'docs/example.sql': write,
        'platform/database/node_modules/x/seed.sql': write,
        'platform/database/dist/seed.js': write,
        'notes.md': write,
      }),
    ).toEqual([]);
  });

  test('policyWrites reports the token as written and its line', () => {
    expect(policyWrites(`-- a\n\nupdate ${Q('policy_versions')} set state = 'RETIRED'`)).toEqual([
      { token: Q('policy_versions'), table: 'policy_versions', line: 3 },
    ]);
  });
});
