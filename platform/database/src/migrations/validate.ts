import { type MigrationFile, defaultMigrationsDirectory, readMigrationDirectory } from './files.js';
import { type MigrationFinding, finding, formatVersion } from './findings.js';
import { ownershipFindings } from './ownership.js';
import { scanMigrationSql } from './sql-scan.js';

/**
 * The static validation behind `pnpm db:validate` (FIX-DATA-002 approved decisions S-10, S-15):
 * repository-only, deterministic, no database and no environment variable. It proves what a
 * lexical scan can prove: file names, unique and contiguous versions from 0001, readable
 * non-empty files, checksums, approved `CREATE SCHEMA` targets, no `public` target, the closed
 * forbidden and destructive statement sets, conservative schema qualification of the recognised
 * SQL forms and, since FIX-ID-001 (D2), the owner rule: each file declares its owner, and names no
 * approved schema but that owner's. Anything it cannot classify is a finding, never a pass.
 */
export interface MigrationSet {
  readonly directory: string;
  readonly migrations: readonly MigrationFile[];
  readonly findings: readonly MigrationFinding[];
  readonly ok: boolean;
}

function versionFindings(files: readonly MigrationFile[]): MigrationFinding[] {
  const findings: MigrationFinding[] = [];
  const byVersion = new Map<number, MigrationFile[]>();
  for (const file of files) {
    const group = byVersion.get(file.version) ?? [];
    group.push(file);
    byVersion.set(file.version, group);
  }
  for (const [version, group] of byVersion) {
    if (group.length < 2) continue;
    const [first, ...others] = group;
    if (first === undefined) continue;
    for (const file of others) {
      findings.push(
        finding(
          'MIGRATION_VERSION_DUPLICATE',
          file.fileName,
          `version ${formatVersion(version)} is also carried by ${first.fileName}; renumber before merging`,
        ),
      );
    }
  }
  const versions = [...byVersion.keys()].sort((a, b) => a - b);
  for (const [i, version] of versions.entries()) {
    const expected = i + 1;
    if (version === expected) continue;
    const file = byVersion.get(version)?.[0];
    if (file === undefined) continue;
    findings.push(
      finding(
        'MIGRATION_VERSION_GAP',
        file.fileName,
        version === 0
          ? 'versions start at 0001'
          : `expected version ${formatVersion(expected)} next but found ${formatVersion(version)}; versions are contiguous`,
      ),
    );
    break;
  }
  return findings;
}

export async function validateMigrationSet(
  directory: string = defaultMigrationsDirectory(),
): Promise<MigrationSet> {
  const listing = await readMigrationDirectory(directory);
  const findings: MigrationFinding[] = [...listing.findings, ...versionFindings(listing.files)];
  for (const file of listing.files) {
    findings.push(
      ...scanMigrationSql(file.content, file.fileName),
      ...ownershipFindings(file.content, file.fileName),
    );
  }
  return Object.freeze({
    directory,
    migrations: listing.files,
    findings: Object.freeze(findings),
    ok: findings.length === 0,
  });
}
