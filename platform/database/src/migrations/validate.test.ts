import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { formatMigrationFinding } from './findings.js';
import { validateMigrationSet } from './validate.js';

const created: string[] = [];
async function scratch(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fixora-data002-validate-'));
  created.push(dir);
  for (const [name, content] of Object.entries(files))
    await writeFile(join(dir, name), content, 'utf8');
  return dir;
}
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

const ok = (n: number) => `CREATE TABLE platform.t${String(n)} (id integer);\n`;

describe('validateMigrationSet (S-10, S-15)', () => {
  test('a contiguous, well-formed set passes with no finding', async () => {
    const set = await validateMigrationSet(
      await scratch({ '0001_a.sql': ok(1), '0002_b.sql': ok(2), '0003_c.sql': ok(3) }),
    );
    expect(set.ok).toBe(true);
    expect(set.findings).toEqual([]);
    expect(set.migrations.map((m) => m.version)).toEqual([1, 2, 3]);
    expect(Object.isFrozen(set)).toBe(true);
  });

  test('two files with one version are a duplicate; renumbering is demanded', async () => {
    const set = await validateMigrationSet(
      await scratch({ '0001_a.sql': ok(1), '0002_b.sql': ok(2), '0002_c.sql': ok(3) }),
    );
    expect(set.ok).toBe(false);
    expect(set.findings).toMatchObject([
      { code: 'MIGRATION_VERSION_DUPLICATE', file: '0002_c.sql' },
    ]);
    expect(set.findings[0]?.message).toContain('0002_b.sql');
  });

  test('a gap, a set not starting at 0001, and a 0000 version are reported once', async () => {
    const gap = await validateMigrationSet(
      await scratch({ '0001_a.sql': ok(1), '0003_c.sql': ok(3), '0005_e.sql': ok(5) }),
    );
    expect(gap.findings).toMatchObject([{ code: 'MIGRATION_VERSION_GAP', file: '0003_c.sql' }]);
    expect(gap.findings[0]?.message).toContain('expected version 0002 next');
    const late = await validateMigrationSet(await scratch({ '0002_b.sql': ok(2) }));
    expect(late.findings).toMatchObject([{ code: 'MIGRATION_VERSION_GAP', file: '0002_b.sql' }]);
    expect(late.findings[0]?.message).toContain('expected version 0001 next');
    const zero = await validateMigrationSet(
      await scratch({ '0000_z.sql': ok(0), '0001_a.sql': ok(1) }),
    );
    expect(zero.findings).toMatchObject([
      { code: 'MIGRATION_VERSION_GAP', file: '0000_z.sql', message: 'versions start at 0001' },
    ]);
  });

  test('SQL findings carry the file name and statement index alongside set findings', async () => {
    const set = await validateMigrationSet(
      await scratch({
        '0001_a.sql': 'CREATE TABLE t (a int);\nDROP TABLE platform.t;\n',
        '0002_b.sql': ok(2),
        'notes.txt': 'x',
      }),
    );
    expect(set.ok).toBe(false);
    expect(set.findings.map(formatMigrationFinding)).toEqual([
      expect.stringMatching(/^MIGRATION_FILE_NAME_INVALID \[notes\.txt\]: /),
      expect.stringMatching(/^MIGRATION_TARGET_UNQUALIFIED \[0001_a\.sql:1\]: /),
      expect.stringMatching(/^MIGRATION_STATEMENT_DESTRUCTIVE \[0001_a\.sql:2\]: /),
    ]);
  });

  test('an empty directory is a valid, empty set', async () => {
    const set = await validateMigrationSet(await scratch({}));
    expect(set.ok).toBe(true);
    expect(set.migrations).toEqual([]);
  });
});
