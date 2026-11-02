/**
 * Stable codes of the findings `db:validate` and `db:migrate` report (FIX-DATA-002). The static
 * ones come from the repository alone; the drift ones need the ledger. A finding carries a file
 * name, a version or a statement index and a message: never SQL text, a connection string or
 * driver text, so it is safe in `AppError.details` and in a log line.
 */
export const MIGRATION_FINDING_CODES = Object.freeze([
  /** The migrations directory cannot be listed. */
  'MIGRATION_DIRECTORY_UNREADABLE',
  /** An entry does not match `NNNN_<slug>.sql`. */
  'MIGRATION_FILE_NAME_INVALID',
  /** A migration file cannot be read or is not a regular file. */
  'MIGRATION_FILE_UNREADABLE',
  /** A migration file holds no statement. */
  'MIGRATION_FILE_EMPTY',
  /** Two files carry the same version. */
  'MIGRATION_VERSION_DUPLICATE',
  /** Versions are not contiguous from 0001. */
  'MIGRATION_VERSION_GAP',
  /** A string, comment, dollar quote or quoted identifier is not terminated. */
  'MIGRATION_SQL_UNTERMINATED',
  /** A statement DATA-002 refuses: transaction control, non-transactional or session-changing SQL. */
  'MIGRATION_STATEMENT_FORBIDDEN',
  /** A statement that can destroy data; DATA-002 fails closed with no override (finding M7). */
  'MIGRATION_STATEMENT_DESTRUCTIVE',
  /** A statement the conservative scanner does not recognise and therefore cannot certify. */
  'MIGRATION_STATEMENT_UNCLASSIFIED',
  /** A schema outside the fourteen approved schemas is created or targeted. */
  'MIGRATION_SCHEMA_UNAPPROVED',
  /** `public` is a migration target. */
  'MIGRATION_TARGET_PUBLIC',
  /** A recognised target is not schema-qualified. */
  'MIGRATION_TARGET_UNQUALIFIED',
  /** No `-- owner: <owner>` line among the file's leading comments (FIX-ID-001 D2). */
  'MIGRATION_OWNER_MISSING',
  /** The declared owner is neither `platform` nor an approved domain package, or more than one is declared. */
  'MIGRATION_OWNER_UNKNOWN',
  /** A recognised target lies outside the owner's schema, or a domain owner creates or describes a schema. */
  'MIGRATION_TARGET_FOREIGN_SCHEMA',
  /** A statement names an approved schema other than the owner's. */
  'MIGRATION_FOREIGN_SCHEMA_REFERENCE',
  /** An applied migration's file no longer matches the checksum the ledger recorded. */
  'MIGRATION_CHECKSUM_MISMATCH',
  /** The ledger records a version within the repository's range that no file carries. */
  'MIGRATION_APPLIED_UNKNOWN',
  /** The ledger records a version above the repository's highest version. */
  'MIGRATION_DATABASE_AHEAD',
  /** A file below the ledger's highest version has no ledger row. */
  'MIGRATION_LEDGER_GAP',
] as const);

export type MigrationFindingCode = (typeof MIGRATION_FINDING_CODES)[number];

export interface MigrationFinding {
  readonly code: MigrationFindingCode;
  /** The migration file name, or `null` for a finding about the set or the directory. */
  readonly file: string | null;
  /** The 1-based statement index within the file, when the finding concerns one statement. */
  readonly statement?: number;
  /** What is wrong and what was expected. Never SQL text. */
  readonly message: string;
}

export function finding(
  code: MigrationFindingCode,
  file: string | null,
  message: string,
  statement?: number,
): MigrationFinding {
  return Object.freeze(
    statement === undefined ? { code, file, message } : { code, file, statement, message },
  );
}

/** `CODE [file:statement]: message`. */
export function formatMigrationFinding(item: MigrationFinding): string {
  const where =
    item.file === null
      ? ''
      : item.statement === undefined
        ? ` [${item.file}]`
        : ` [${item.file}:${String(item.statement)}]`;
  return `${item.code}${where}: ${item.message}`;
}

/** The JSON shape of a finding, as `AppError.details` and log fields carry it. */
export interface MigrationFindingJson {
  readonly [key: string]: string | number | null;
  readonly code: string;
  readonly file: string | null;
  readonly statement?: number;
  readonly message: string;
}

/** The finding as `AppError.details` and log fields carry it. */
export function findingToJson(item: MigrationFinding): MigrationFindingJson {
  return item.statement === undefined
    ? { code: item.code, file: item.file, message: item.message }
    : { code: item.code, file: item.file, statement: item.statement, message: item.message };
}

/** `0001` style, the form file names and messages use. */
export function formatVersion(version: number): string {
  return String(version).padStart(4, '0');
}
