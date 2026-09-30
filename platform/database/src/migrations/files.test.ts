import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  MIGRATION_FILE_NAME,
  checksumOf,
  defaultMigrationsDirectory,
  readMigrationDirectory,
} from './files.js';

const created: string[] = [];
async function scratch(files: Readonly<Record<string, string>> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fixora-data002-files-'));
  created.push(dir);
  for (const [name, content] of Object.entries(files))
    await writeFile(join(dir, name), content, 'utf8');
  return dir;
}
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('the migration file name (S-5)', () => {
  test.each(['0001_a.sql', '0001_approved-schema-baseline.sql', '9999_a1-b2-c3.sql'])(
    '"%s" is valid',
    (name) => {
      expect(MIGRATION_FILE_NAME.test(name)).toBe(true);
    },
  );

  test.each([
    '001_a.sql',
    '00001_a.sql',
    '0001_A.sql',
    '0001_a_b.sql',
    '0001-a.sql',
    '0001_a.SQL',
    '0001_a.ts',
    '0001_-a.sql',
    '0001_a-.sql',
    '0001_.sql',
    '0001.sql',
    'a_0001.sql',
    '0001_a.sql.bak',
  ])('"%s" is rejected', (name) => {
    expect(MIGRATION_FILE_NAME.test(name)).toBe(false);
  });
});

describe('checksumOf (S-5, S-9)', () => {
  test('is SHA-256 hex of the content with CRLF normalised to LF', () => {
    const content = 'CREATE TABLE platform.t (a int);\n';
    expect(checksumOf(content)).toBe(createHash('sha256').update(content, 'utf8').digest('hex'));
    expect(checksumOf(content)).toMatch(/^[0-9a-f]{64}$/);
    expect(checksumOf('a\r\nb\r\n')).toBe(checksumOf('a\nb\n'));
    expect(checksumOf('a\nb\n')).not.toBe(checksumOf('a\nb'));
  });
});

describe('defaultMigrationsDirectory', () => {
  test("is the package's own migrations directory and exists", () => {
    const directory = defaultMigrationsDirectory();
    expect(directory.endsWith(`${sep}platform${sep}database${sep}migrations${sep}`)).toBe(true);
    expect(existsSync(directory)).toBe(true);
  });
});

describe('readMigrationDirectory', () => {
  test('reads well-formed files in name order with version, slug and checksum', async () => {
    const dir = await scratch({
      '0002_two.sql': 'CREATE TABLE platform.two (a int);\n',
      '0001_one-thing.sql': 'CREATE TABLE platform.one (a int);\n',
      '.DS_Store': 'ignored',
    });
    const listing = await readMigrationDirectory(dir);
    expect(listing.findings).toEqual([]);
    expect(listing.files.map((file) => [file.version, file.name, file.fileName])).toEqual([
      [1, 'one-thing', '0001_one-thing.sql'],
      [2, 'two', '0002_two.sql'],
    ]);
    expect(listing.files[0]?.path).toBe(join(dir, '0001_one-thing.sql'));
    expect(listing.files[0]?.checksum).toBe(checksumOf('CREATE TABLE platform.one (a int);\n'));
    expect(Object.isFrozen(listing)).toBe(true);
    expect(Object.isFrozen(listing.files)).toBe(true);
    expect(Object.isFrozen(listing.files[0])).toBe(true);
  });

  test('reports a misnamed entry, a non-file, an empty file, and keeps the good ones', async () => {
    const dir = await scratch({
      '0001_one.sql': 'CREATE TABLE platform.one (a int);',
      'README.md': 'not a migration',
      '0003_empty.sql': '   \n',
    });
    await mkdir(join(dir, '0002_dir.sql'));
    const listing = await readMigrationDirectory(dir);
    expect(listing.files.map((file) => file.fileName)).toEqual(['0001_one.sql']);
    expect(listing.findings).toEqual([
      expect.objectContaining({ code: 'MIGRATION_FILE_UNREADABLE', file: '0002_dir.sql' }),
      expect.objectContaining({ code: 'MIGRATION_FILE_EMPTY', file: '0003_empty.sql' }),
      expect.objectContaining({ code: 'MIGRATION_FILE_NAME_INVALID', file: 'README.md' }),
    ]);
  });

  test('an unreadable directory is a finding, not an exception', async () => {
    const listing = await readMigrationDirectory(join(tmpdir(), 'fixora-data002-does-not-exist'));
    expect(listing.files).toEqual([]);
    expect(listing.findings).toEqual([
      expect.objectContaining({ code: 'MIGRATION_DIRECTORY_UNREADABLE', file: null }),
    ]);
  });
});
