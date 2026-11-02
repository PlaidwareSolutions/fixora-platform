/**
 * AC-12 (FIX-ID-001, decision D12): the system-actor registry of ADR-0012 at
 * `contracts/schemas/system-actors.json` satisfies its schema and the rules the schema cannot
 * express, and the `SYSTEM_ACTORS` mirror equals it. Runs under `pnpm test` and `pnpm test:contract`.
 * The check against `origin/main` that no entry was removed is not here: Turbo caches this suite and
 * does not hash git refs, so it runs uncached in `scripts/contracts/system-actors-history.test.mjs`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

import { SYSTEM_ACTORS, type SystemActorRegistry, removedEntries } from './actors.js';
import { createSchemaCompiler } from './schema.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const schemasRoot = join(repositoryRoot, 'contracts', 'schemas');
const read = (file: string): unknown => JSON.parse(readFileSync(join(schemasRoot, file), 'utf8'));

const registry = read('system-actors.json');
const validateShape = createSchemaCompiler().compile(read('system-actors.schema.json') as object);

/**
 * Every finding of a registry document: its schema issues (pointer and keyword), then the rules of
 * ADR-0012 the schema cannot express. Empty when the document is a valid registry.
 */
function registryFindings(document: unknown): string[] {
  const issues = validateShape(document);
  if (issues.length > 0) return issues.map((issue) => `shape ${issue.keyword} at ${issue.path}`);
  if (!isRecord(document) || !Array.isArray(document.entries)) return ['shape'];
  const { version } = document as unknown as SystemActorRegistry;
  const entries = (document as unknown as SystemActorRegistry).entries;
  const findings: string[] = [];
  const duplicates = (values: readonly string[]) =>
    values.filter((value, index) => values.indexOf(value) !== index);
  for (const key of duplicates(entries.map((entry) => entry.key))) {
    findings.push(`duplicate key ${key}`);
  }
  for (const id of duplicates(entries.map((entry) => entry.actor_id))) {
    findings.push(`duplicate actor_id ${id}`);
  }
  const anonymous = entries.filter((entry) => entry.kind === 'anonymous');
  if (anonymous.length !== 1) findings.push(`${String(anonymous.length)} anonymous entries`);
  for (const entry of entries) {
    if (entry.since > version) findings.push(`${entry.key} since ${String(entry.since)}`);
  }
  return findings;
}

const real = registry as SystemActorRegistry;
const [anonymous] = real.entries;
if (anonymous === undefined) throw new Error('the registry has no entry');
const JOB = {
  key: 'fixture-job',
  actor_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0d1',
  kind: 'job',
  owner: 'FIX-ID-001',
  since: 1,
  description: 'A fixture job of the registry contract test.',
};
const withEntries = (...entries: readonly unknown[]): unknown => ({ version: 1, entries });

describe('the system-actor registry (ADR-0012)', () => {
  test('the real registry is valid and holds exactly one anonymous entry, owned by FIX-ID-001', () => {
    expect(registryFindings(registry)).toEqual([]);
    expect(real.entries.filter((entry) => entry.kind === 'anonymous')).toEqual([
      expect.objectContaining({ key: 'anonymous', owner: 'FIX-ID-001', since: 1 }),
    ]);
  });

  test('FIX-DATA-007 appended retention-expiry, a job, in version 2; anonymous is unchanged', () => {
    expect(real.version).toBeGreaterThanOrEqual(2);
    expect(real.entries.map((entry) => entry.key).slice(0, 2)).toEqual([
      'anonymous',
      'retention-expiry',
    ]);
    expect(real.entries[1]).toEqual(
      expect.objectContaining({
        key: 'retention-expiry',
        actor_id: 'c4be69ce-95d0-43c4-a059-98de6da62645',
        kind: 'job',
        owner: 'FIX-DATA-007',
        since: 2,
      }),
    );
  });

  test('the SYSTEM_ACTORS mirror equals the file', () => {
    expect(JSON.parse(JSON.stringify(SYSTEM_ACTORS))).toEqual(registry);
  });

  test('refuses duplicate keys or ids, an unknown kind, a missing owner and a second anonymous entry', () => {
    const cases: [string, unknown, string][] = [
      [
        'a duplicate key',
        withEntries(anonymous, { ...JOB, key: 'anonymous' }),
        'duplicate key anonymous',
      ],
      [
        'a duplicate actor_id',
        withEntries(anonymous, { ...JOB, actor_id: anonymous.actor_id }),
        `duplicate actor_id ${anonymous.actor_id}`,
      ],
      ['an unknown kind', withEntries(anonymous, { ...JOB, kind: 'operator' }), 'shape enum'],
      [
        'a missing owner',
        withEntries(
          anonymous,
          Object.fromEntries(Object.entries(JOB).filter(([k]) => k !== 'owner')),
        ),
        'shape required',
      ],
      ['a blank owner', withEntries(anonymous, { ...JOB, owner: '' }), 'shape pattern'],
      [
        'a second anonymous entry',
        withEntries(anonymous, { ...JOB, kind: 'anonymous' }),
        '2 anonymous entries',
      ],
      ['no anonymous entry', withEntries(JOB), '0 anonymous entries'],
      [
        'an upper-case key',
        withEntries(anonymous, { ...JOB, key: 'Fixture-Job' }),
        'shape pattern',
      ],
      ['a non-uuid actor_id', withEntries(anonymous, { ...JOB, actor_id: 'job-1' }), 'shape'],
      ['an extra property', withEntries(anonymous, { ...JOB, role: 'admin' }), 'shape'],
      [
        'a since above version',
        withEntries(anonymous, { ...JOB, since: 2 }),
        'fixture-job since 2',
      ],
    ];
    for (const [name, document, expected] of cases) {
      const findings = registryFindings(document);
      expect(findings.length, name).toBeGreaterThan(0);
      expect(findings.join('; '), name).toContain(expected);
    }
    expect(registryFindings(withEntries(anonymous, JOB))).toEqual([]);
  });

  test('refuses a removed entry between versions (removedEntries)', () => {
    const next = real.version + 1;
    const appended = { version: next, entries: [...real.entries, { ...JOB, since: next }] };
    expect(registryFindings(appended)).toEqual([]);
    expect(removedEntries(real, appended as SystemActorRegistry)).toEqual([]);
    expect(
      removedEntries(appended as SystemActorRegistry, {
        version: next + 1,
        entries: real.entries,
      }),
    ).toEqual([{ ...JOB, since: next }]);
  });
});
