import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type MigrationFinding, finding } from './findings.js';

/**
 * Migration file discovery (FIX-DATA-002 approved decision S-5): `platform/database/migrations/`,
 * one flat directory, files named `NNNN_<slug>.sql` with a four-digit version and a lower-case
 * slug of letters, digits and hyphens; SQL only, up only. Dot-files are ignored (an editor's or
 * the operating system's, never a migration); every other entry must be a migration.
 */
export const MIGRATION_FILE_NAME = /^(\d{4})_([a-z0-9]+(?:-[a-z0-9]+)*)\.sql$/;

/** `<package>/migrations/`, resolved from this module wherever it is built or run from. */
export function defaultMigrationsDirectory(): string {
  return fileURLToPath(new URL('../../migrations/', import.meta.url));
}

/**
 * SHA-256 hex of the file content with `\r\n` normalised to `\n`, so a checkout's line-ending
 * setting cannot masquerade as an edit (S-5, S-9). This is the value the ledger records.
 */
export function checksumOf(content: string): string {
  return createHash('sha256').update(content.replaceAll('\r\n', '\n'), 'utf8').digest('hex');
}

export interface MigrationFile {
  /** The integer version of `NNNN`. */
  readonly version: number;
  /** The slug; the ledger's `name`. */
  readonly name: string;
  readonly fileName: string;
  readonly path: string;
  readonly content: string;
  readonly checksum: string;
}

export interface MigrationDirectory {
  readonly directory: string;
  /** Every well-formed, readable file, in file-name order (which is version order). */
  readonly files: readonly MigrationFile[];
  readonly findings: readonly MigrationFinding[];
}

/** Lists and reads the directory; every problem is a finding, never an exception. */
export async function readMigrationDirectory(directory: string): Promise<MigrationDirectory> {
  const findings: MigrationFinding[] = [];
  const files: MigrationFile[] = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    findings.push(
      finding('MIGRATION_DIRECTORY_UNREADABLE', null, 'the migrations directory cannot be listed'),
    );
    return Object.freeze({
      directory,
      files: Object.freeze(files),
      findings: Object.freeze(findings),
    });
  }
  for (const entry of [...entries].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    if (entry.name.startsWith('.')) continue;
    const match = MIGRATION_FILE_NAME.exec(entry.name);
    if (match?.[1] === undefined || match[2] === undefined) {
      findings.push(
        finding(
          'MIGRATION_FILE_NAME_INVALID',
          entry.name,
          'expected NNNN_<slug>.sql: four digits, an underscore, a lower-case slug of letters, digits and hyphens, and the .sql extension',
        ),
      );
      continue;
    }
    if (!entry.isFile()) {
      findings.push(finding('MIGRATION_FILE_UNREADABLE', entry.name, 'is not a regular file'));
      continue;
    }
    const path = join(directory, entry.name);
    let content: string;
    try {
      content = await readFile(path, 'utf8');
    } catch {
      findings.push(finding('MIGRATION_FILE_UNREADABLE', entry.name, 'cannot be read'));
      continue;
    }
    if (content.trim() === '') {
      findings.push(finding('MIGRATION_FILE_EMPTY', entry.name, 'the file is empty'));
      continue;
    }
    files.push(
      Object.freeze({
        version: Number(match[1]),
        name: match[2],
        fileName: entry.name,
        path,
        content,
        checksum: checksumOf(content),
      }),
    );
  }
  return Object.freeze({
    directory,
    files: Object.freeze(files),
    findings: Object.freeze(findings),
  });
}
