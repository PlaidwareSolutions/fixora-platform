import { isApprovedSchema } from '../schemas.js';
import { type MigrationFinding, finding } from './findings.js';

/**
 * The conservative lexical scanner behind `db:validate` (FIX-DATA-002 approved decisions S-8,
 * S-14 and S-15). It is not a PostgreSQL parser and claims no semantic understanding: it masks
 * comments and literals so that keywords inside them cannot cause false positives, splits the
 * file into statements, and then applies closed rule sets to the leading keywords of each
 * statement. A statement that matches no recognised form is reported as unclassified rather than
 * certified as safe. Human review of every migration remains required; if unsupported SQL reaches
 * PostgreSQL, the per-migration transaction rollback and `DATABASE_MIGRATION_FAILED` are the
 * safety boundary. Runtime cross-domain table-write enforcement is FIX-DATA-003's.
 */

export type Unterminated = 'string' | 'comment' | 'dollar-quote' | 'identifier';

export interface MaskedSql {
  /** The source with comments blanked, string literals reduced to `''` and dollar quotes to `$$`. */
  readonly masked: string;
  readonly unterminated?: Unterminated;
}

const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
const DOLLAR_TAG = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

/** Blanks comments (nested block comments included) and literals; quoted identifiers are kept. */
export function maskSql(source: string): MaskedSql {
  let out = '';
  let i = 0;
  const n = source.length;
  const previous = (): string => out.slice(-1);
  const previousIsIdentifier = (): boolean => IDENTIFIER_CHAR.test(previous());

  while (i < n) {
    const c = source.charAt(i);
    const next = source.charAt(i + 1);

    if (c === '-' && next === '-') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? n : end;
      out += ' ';
      continue;
    }
    if (c === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth > 0) return { masked: out, unterminated: 'comment' };
      out += ' ';
      continue;
    }
    if (c === "'") {
      // E'...' allows backslash escapes; every string doubles a quote to escape it.
      const escapes = /[eE]/.test(previous()) && !IDENTIFIER_CHAR.test(out[out.length - 2] ?? '');
      i += 1;
      let closed = false;
      while (i < n) {
        const s = source.charAt(i);
        if (escapes && s === '\\') {
          i += 2;
          continue;
        }
        if (s === "'") {
          if (source[i + 1] === "'") {
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) return { masked: out, unterminated: 'string' };
      out += "''";
      continue;
    }
    if (c === '$' && !previousIsIdentifier()) {
      const tag = DOLLAR_TAG.exec(source.slice(i, i + 64));
      if (tag) {
        const delimiter = tag[0];
        const end = source.indexOf(delimiter, i + delimiter.length);
        if (end === -1) return { masked: out, unterminated: 'dollar-quote' };
        i = end + delimiter.length;
        out += '$$';
        continue;
      }
    }
    if (c === '"') {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (source[j] === '"') {
          if (source[j + 1] === '"') {
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        j += 1;
      }
      if (!closed) return { masked: out, unterminated: 'identifier' };
      out += source.slice(i, j);
      i = j;
      continue;
    }
    out += c;
    i += 1;
  }
  return { masked: out };
}

/** Splits masked SQL on `;` outside quoted identifiers; statements are whitespace-collapsed. */
export function splitStatements(masked: string): readonly string[] {
  const statements: string[] = [];
  let current = '';
  let quoted = false;
  for (const c of masked) {
    if (c === '"') quoted = !quoted;
    if (c === ';' && !quoted) {
      statements.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  statements.push(current);
  return statements.map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '');
}

/** The statements of a migration file as the scanner sees them; `null` when the SQL is unterminated. */
export function statementsOf(source: string): readonly string[] | null {
  const { masked, unterminated } = maskSql(source);
  return unterminated === undefined ? splitStatements(masked) : null;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const NAME = `(${IDENT}(?:\\.${IDENT}){0,2})`;
/** Nothing that could continue a name follows. */
const END = String.raw`(?![A-Za-z0-9_$".])`;
const IF_NOT_EXISTS = String.raw`(?:IF\s+NOT\s+EXISTS\s+)?`;
const IF_EXISTS = String.raw`(?:IF\s+EXISTS\s+)?`;
const re = (pattern: string): RegExp => new RegExp(pattern, 'i');

/** Statements DATA-002 refuses outright (S-8): the reason is part of the message. */
const FORBIDDEN: readonly (readonly [RegExp, string])[] = [
  [
    re(
      String.raw`^(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE\s+TRANSACTION)\b`,
    ),
    'transaction control belongs to the runner: each migration already runs in its own transaction',
  ],
  [re(String.raw`^VACUUM\b`), 'VACUUM cannot run inside a transaction block'],
  [
    re(String.raw`^(?:CREATE|DROP|ALTER)\s+DATABASE\b`),
    'database-level statements are not migrations',
  ],
  [
    re(String.raw`^(?:CREATE|DROP|ALTER)\s+TABLESPACE\b`),
    'tablespace statements are not migrations',
  ],
  [re(String.raw`^ALTER\s+SYSTEM\b`), 'ALTER SYSTEM changes server configuration, not the schema'],
  [re(String.raw`^REINDEX\b`), 'REINDEX is an operational action, not a migration'],
  [
    re(String.raw`\bCONCURRENTLY\b`),
    'CONCURRENTLY cannot run inside a transaction block; non-transactional migrations are not supported (finding M6)',
  ],
  [re(String.raw`^COPY\b`), 'COPY is not supported through the migration runner'],
  [
    re(
      String.raw`^(?:SET|RESET)\s+(?:LOCAL\s+|SESSION\s+)?(?:search_path|ROLE|SESSION\s+AUTHORIZATION)\b`,
    ),
    'search_path, ROLE and SESSION AUTHORIZATION must not change inside a migration',
  ],
];

const DESTRUCTIVE_DROP = re(String.raw`^DROP\s+(?:TABLE|SCHEMA|TYPE|DOMAIN|SEQUENCE)\b`);
const DESTRUCTIVE_TRUNCATE = re(String.raw`^TRUNCATE\b`);
const DESTRUCTIVE_DELETE = re(String.raw`^DELETE\b`);
const ALTER_TABLE = re(String.raw`^ALTER\s+TABLE\s+${IF_EXISTS}(?:ONLY\s+)?${NAME}${END}`);
const ALTER_TABLE_DROP = re(
  String.raw`\bDROP\s+(?!CONSTRAINT\b|DEFAULT\b|NOT\b|IDENTITY\b|EXPRESSION\b)(?:COLUMN\s+)?${IDENT}`,
);
const SET_SCHEMA = re(String.raw`\bSET\s+SCHEMA\b`);

export type TargetKind = 'schema' | 'object';

interface RecognisedForm {
  readonly pattern: RegExp;
  /** Which capture group carries the target, and whether it names a schema or an object. */
  readonly target: TargetKind | null;
}

/** The simple recognised SQL forms (S-15); the first capture group is the target where one exists. */
const RECOGNISED: readonly RecognisedForm[] = [
  { pattern: re(String.raw`^CREATE\s+SCHEMA\s+${IF_NOT_EXISTS}(${IDENT})$`), target: 'schema' },
  {
    pattern: re(String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+${IF_NOT_EXISTS}${NAME}${END}`),
    target: 'object',
  },
  { pattern: ALTER_TABLE, target: 'object' },
  {
    pattern: re(
      String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+${IF_NOT_EXISTS}(?:${IDENT}\s+)?ON\s+(?:ONLY\s+)?${NAME}${END}`,
    ),
    target: 'object',
  },
  { pattern: re(String.raw`^DROP\s+INDEX\s+${IF_EXISTS}${NAME}${END}`), target: 'object' },
  { pattern: re(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+${NAME}${END}`), target: 'object' },
  {
    pattern: re(String.raw`^CREATE\s+MATERIALIZED\s+VIEW\s+${IF_NOT_EXISTS}${NAME}${END}`),
    target: 'object',
  },
  {
    pattern: re(String.raw`^DROP\s+(?:MATERIALIZED\s+)?VIEW\s+${IF_EXISTS}${NAME}${END}`),
    target: 'object',
  },
  { pattern: re(String.raw`^CREATE\s+SEQUENCE\s+${IF_NOT_EXISTS}${NAME}${END}`), target: 'object' },
  { pattern: re(String.raw`^ALTER\s+SEQUENCE\s+${IF_EXISTS}${NAME}${END}`), target: 'object' },
  { pattern: re(String.raw`^CREATE\s+TYPE\s+${NAME}${END}`), target: 'object' },
  { pattern: re(String.raw`^ALTER\s+TYPE\s+${NAME}${END}`), target: 'object' },
  {
    pattern: re(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+${NAME}${END}`),
    target: 'object',
  },
  {
    pattern: re(String.raw`^DROP\s+(?:FUNCTION|PROCEDURE)\s+${IF_EXISTS}${NAME}${END}`),
    target: 'object',
  },
  {
    pattern: re(
      String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+${IDENT}\s+.*?\bON\s+${NAME}${END}`,
    ),
    target: 'object',
  },
  {
    pattern: re(String.raw`^DROP\s+TRIGGER\s+${IF_EXISTS}${IDENT}\s+ON\s+${NAME}${END}`),
    target: 'object',
  },
  {
    pattern: re(String.raw`^(?:CREATE|ALTER)\s+POLICY\s+${IDENT}\s+ON\s+${NAME}${END}`),
    target: 'object',
  },
  {
    pattern: re(String.raw`^DROP\s+POLICY\s+${IF_EXISTS}${IDENT}\s+ON\s+${NAME}${END}`),
    target: 'object',
  },
  { pattern: re(String.raw`^COMMENT\s+ON\s+SCHEMA\s+(${IDENT})\s+IS\b`), target: 'schema' },
  {
    pattern: re(
      String.raw`^COMMENT\s+ON\s+(?:TABLE|COLUMN|INDEX|VIEW|MATERIALIZED\s+VIEW|SEQUENCE|TYPE|FUNCTION|PROCEDURE|TRIGGER\s+${IDENT}\s+ON|POLICY\s+${IDENT}\s+ON)\s+${NAME}${END}`,
    ),
    target: 'object',
  },
  /**
   * The one extension a migration may create: `btree_gist`, so an exclusion constraint can mix `=`
   * with a range overlap (FIX-FUL-002 Part B, lead ruling 8; the technician calendar guard). It is
   * trusted from PostgreSQL 13, so it needs no superuser. Any other extension stays unclassified:
   * an extension is database-wide and outside the owner model (FIX-RISK-001 D7), so each one is a
   * named, reviewed exception, never a general form.
   */
  {
    pattern: re(String.raw`^CREATE\s+EXTENSION\s+IF\s+NOT\s+EXISTS\s+btree_gist$`),
    target: null,
  },
  { pattern: re(String.raw`^INSERT\s+INTO\s+${NAME}${END}`), target: 'object' },
  { pattern: re(String.raw`^UPDATE\s+(?:ONLY\s+)?${NAME}${END}`), target: 'object' },
  {
    pattern: re(String.raw`^SET\s+(?:LOCAL\s+|SESSION\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*(?:=|TO\b)`),
    target: null,
  },
];

const NAME_PART = /"((?:[^"]|"")+)"|([A-Za-z_][A-Za-z0-9_$]*)/g;

/** The parts of a possibly qualified name: quoted parts verbatim, bare parts folded to lower case. */
export function nameParts(raw: string): readonly string[] {
  const parts: string[] = [];
  for (const match of raw.matchAll(NAME_PART)) {
    if (match[1] !== undefined) parts.push(match[1].replaceAll('""', '"'));
    else if (match[2] !== undefined) parts.push(match[2].toLowerCase());
  }
  return parts;
}

function targetFinding(
  file: string,
  index: number,
  raw: string,
  kind: TargetKind,
): MigrationFinding | null {
  const parts = nameParts(raw);
  const schema = parts[0];
  if (schema === undefined)
    return finding('MIGRATION_TARGET_UNQUALIFIED', file, 'target name could not be read', index);
  if (kind === 'schema') {
    return isApprovedSchema(schema)
      ? null
      : finding(
          'MIGRATION_SCHEMA_UNAPPROVED',
          file,
          `schema "${schema}" is not one of the fourteen approved schemas`,
          index,
        );
  }
  if (parts.length === 1) {
    return finding(
      'MIGRATION_TARGET_UNQUALIFIED',
      file,
      `target "${schema}" must be qualified with its approved schema; an unqualified name would land in public`,
      index,
    );
  }
  if (schema === 'public') {
    return finding(
      'MIGRATION_TARGET_PUBLIC',
      file,
      'the public schema is never a migration target',
      index,
    );
  }
  if (!isApprovedSchema(schema)) {
    return finding(
      'MIGRATION_SCHEMA_UNAPPROVED',
      file,
      `schema "${schema}" is not one of the fourteen approved schemas`,
      index,
    );
  }
  return null;
}

/** The target of a statement in a recognised form, as name parts; `null` when it names none. */
export interface StatementTarget {
  readonly kind: TargetKind;
  readonly parts: readonly string[];
}

/**
 * The target of the first recognised form `statement` matches, for the owner rule of `db:validate`
 * (FIX-ID-001 D2); `null` for an unrecognised statement or a form without a target. The
 * qualification and approval of the target are `classifyStatement`'s findings, not this function's.
 */
export function recognisedTarget(statement: string): StatementTarget | null {
  for (const form of RECOGNISED) {
    const match = form.pattern.exec(statement);
    if (!match) continue;
    const raw = match[1];
    if (form.target === null || raw === undefined) return null;
    return Object.freeze({ kind: form.target, parts: nameParts(raw) });
  }
  return null;
}

const leading = (statement: string): string =>
  statement.split(' ').slice(0, 3).join(' ').toUpperCase();

/** Applies the rule sets to one whitespace-collapsed statement. */
export function classifyStatement(
  statement: string,
  file: string,
  index: number,
): MigrationFinding | null {
  for (const [pattern, reason] of FORBIDDEN) {
    if (pattern.test(statement)) {
      return finding(
        'MIGRATION_STATEMENT_FORBIDDEN',
        file,
        `"${leading(statement)}": ${reason}`,
        index,
      );
    }
  }
  if (
    DESTRUCTIVE_DROP.test(statement) ||
    DESTRUCTIVE_TRUNCATE.test(statement) ||
    DESTRUCTIVE_DELETE.test(statement)
  ) {
    return finding(
      'MIGRATION_STATEMENT_DESTRUCTIVE',
      file,
      `"${leading(statement)}" can destroy data; DATA-002 fails closed on destructive statements (finding M7)`,
      index,
    );
  }
  if (ALTER_TABLE.test(statement)) {
    if (ALTER_TABLE_DROP.test(statement)) {
      return finding(
        'MIGRATION_STATEMENT_DESTRUCTIVE',
        file,
        '"ALTER TABLE ... DROP" removes a column and its data; DATA-002 fails closed on destructive statements (finding M7)',
        index,
      );
    }
    if (SET_SCHEMA.test(statement)) {
      return finding(
        'MIGRATION_STATEMENT_UNCLASSIFIED',
        file,
        '"ALTER TABLE ... SET SCHEMA" moves an object between schemas and is not certified by the scanner',
        index,
      );
    }
  }
  for (const form of RECOGNISED) {
    const match = form.pattern.exec(statement);
    if (!match) continue;
    if (form.target === null) return null;
    const raw = match[1];
    if (raw === undefined)
      return finding('MIGRATION_TARGET_UNQUALIFIED', file, 'target name could not be read', index);
    return targetFinding(file, index, raw, form.target);
  }
  return finding(
    'MIGRATION_STATEMENT_UNCLASSIFIED',
    file,
    `"${leading(statement)}" is not a SQL form the conservative scanner recognises, so it cannot be certified; see the package README for the recognised forms`,
    index,
  );
}

/** Every finding of one migration file's SQL. */
export function scanMigrationSql(source: string, file: string): readonly MigrationFinding[] {
  const findings: MigrationFinding[] = [];
  if (/^\s*\\/m.test(source)) {
    findings.push(
      finding(
        'MIGRATION_STATEMENT_FORBIDDEN',
        file,
        'a psql meta-command (a line starting with "\\") is not SQL',
      ),
    );
    return findings;
  }
  const { masked, unterminated } = maskSql(source);
  if (unterminated !== undefined) {
    findings.push(
      finding(
        'MIGRATION_SQL_UNTERMINATED',
        file,
        `an unterminated ${unterminated} prevents the file from being scanned`,
      ),
    );
    return findings;
  }
  const statements = splitStatements(masked);
  if (statements.length === 0) {
    findings.push(finding('MIGRATION_FILE_EMPTY', file, 'the file holds no SQL statement'));
    return findings;
  }
  statements.forEach((statement, i) => {
    const item = classifyStatement(statement, file, i + 1);
    if (item !== null) findings.push(item);
  });
  return findings;
}
