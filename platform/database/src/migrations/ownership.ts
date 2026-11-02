import { APPROVED_SCHEMAS, type SchemaName, isApprovedSchema } from '../schemas.js';
import { type MigrationFinding, finding } from './findings.js';
import { nameParts, recognisedTarget, statementsOf } from './sql-scan.js';

/**
 * The owner rule of `db:validate` (FIX-ID-001 decisions D1, D2 and D17). Every migration of every
 * schema lives in the one directory under one ledger, so ownership is declared in the file: a
 * leading comment `-- owner: <owner>`, where the owner is `platform` or the package of an approved
 * domain schema (`APPROVED_SCHEMAS[].package`, for example `customer-identity`). The owner's schema
 * is then the only one the file may name: every recognised target must be in it (`CREATE SCHEMA`
 * and `COMMENT ON SCHEMA` belong to the `platform` baseline alone), and a qualified name anywhere
 * else in a statement whose first part is another approved schema is refused, whether it follows
 * `REFERENCES`, `EXECUTE FUNCTION`, `FROM`, `JOIN`, `USING` or stands in a type position. This is
 * the boundary `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` gives domain code, and stricter: a migration
 * names nothing outside its owner's schema (Data Architecture section 10). The rule is lexical, as
 * the scanner is: dollar-quoted bodies stay masked, so SQL inside a function or trigger body, and
 * SQL built there at run time, is checked by human review only.
 */
export const PLATFORM_OWNER = 'platform';

/** Owner label to schema: `platform`, then each approved domain package. */
export const MIGRATION_OWNERS: ReadonlyMap<string, SchemaName> = new Map(
  APPROVED_SCHEMAS.map((schema) => [
    schema.name === 'platform' ? PLATFORM_OWNER : schema.package,
    schema.name,
  ]),
);

const OWNER_LINE = /^--\s*owner:\s*(.*?)\s*$/;
const MAX_QUOTED_OWNER = 64;

/** The owners declared by `-- owner: <owner>` lines among the file's leading comments, in order. */
export function declaredOwners(source: string): readonly string[] {
  const owners: string[] = [];
  for (const line of source.replaceAll('\r\n', '\n').split('\n')) {
    const text = line.trim();
    if (text === '') continue;
    if (!text.startsWith('--')) break;
    const match = OWNER_LINE.exec(text);
    if (match?.[1] !== undefined) owners.push(match[1]);
  }
  return owners;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
/** A qualified name that does not continue another name: its first part is read as a schema. */
const QUALIFIED = new RegExp(String.raw`(?<![A-Za-z0-9_$".])${IDENT}\s*\.\s*${IDENT}`, 'g');

/** The approved schemas, other than `own`, that the first part of a qualified name in `statement` names. */
function foreignSchemas(statement: string, own: SchemaName): readonly SchemaName[] {
  const found = new Set<SchemaName>();
  for (const match of statement.matchAll(QUALIFIED)) {
    const schema = nameParts(match[0])[0];
    if (isApprovedSchema(schema) && schema !== own) found.add(schema);
  }
  return [...found];
}

/** Every owner-rule finding of one migration file. */
export function ownershipFindings(source: string, file: string): readonly MigrationFinding[] {
  const owners = declaredOwners(source);
  if (owners.length === 0) {
    return [
      finding(
        'MIGRATION_OWNER_MISSING',
        file,
        'the leading comments declare no "-- owner: <owner>" line; the owner is platform or an approved domain package such as customer-identity',
      ),
    ];
  }
  if (owners.length > 1) {
    return [
      finding(
        'MIGRATION_OWNER_UNKNOWN',
        file,
        'the leading comments declare more than one owner; a migration has exactly one',
      ),
    ];
  }
  const owner = owners[0] ?? '';
  const own = MIGRATION_OWNERS.get(owner);
  if (own === undefined) {
    return [
      finding(
        'MIGRATION_OWNER_UNKNOWN',
        file,
        `owner ${JSON.stringify(owner.slice(0, MAX_QUOTED_OWNER))} is neither platform nor an approved domain package`,
      ),
    ];
  }
  // an unterminated file is the scanner's finding; nothing here can be read reliably
  const statements = statementsOf(source) ?? [];
  const findings: MigrationFinding[] = [];
  statements.forEach((statement, i) => {
    const index = i + 1;
    const target = recognisedTarget(statement);
    let reported: string | undefined;
    if (target?.kind === 'schema' && owner !== PLATFORM_OWNER) {
      findings.push(
        finding(
          'MIGRATION_TARGET_FOREIGN_SCHEMA',
          file,
          `CREATE SCHEMA and COMMENT ON SCHEMA belong to the platform baseline; owner "${owner}" may not create or describe a schema`,
          index,
        ),
      );
    } else if (target?.kind === 'object' && target.parts.length > 1) {
      const schema = target.parts[0];
      if (isApprovedSchema(schema) && schema !== own) {
        reported = schema;
        findings.push(
          finding(
            'MIGRATION_TARGET_FOREIGN_SCHEMA',
            file,
            `the target is in schema "${schema}", not "${own}", the schema of owner "${owner}"`,
            index,
          ),
        );
      }
    }
    for (const schema of foreignSchemas(statement, own)) {
      if (schema === reported) continue;
      findings.push(
        finding(
          'MIGRATION_FOREIGN_SCHEMA_REFERENCE',
          file,
          `names schema "${schema}" outside "${own}", the schema of owner "${owner}"; a migration names only its owner's schema`,
          index,
        ),
      );
    }
  });
  return findings;
}
