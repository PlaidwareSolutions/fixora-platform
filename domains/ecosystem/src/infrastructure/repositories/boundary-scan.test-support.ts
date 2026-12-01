/**
 * The text scans behind `boundary.test.ts` (FIX-ECO-001 decision D-20, the FIX-FUL-001 D-11
 * scanner). Test-only. They read source text, so they can be probed with samples: the test feeds
 * each rule a violating sample and holds that it is reported.
 */

const OTHER_SCHEMAS =
  'identity|home|diagnosis|supply|fulfillment|service|risk|platform|commerce|growth|operations|intelligence|engagement|public|pg_catalog|information_schema';

/** Source without block and line comments (the quotes of a comment never start a literal). */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** The text of every string and template literal. */
export function literalsOf(source: string): string[] {
  return [...stripComments(source).matchAll(/`([^`]*)`|'([^'\n]*)'|"([^"\n]*)"/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? '',
  );
}

const FOREIGN_REFERENCE = new RegExp(
  `(?<![A-Za-z0-9_$."])"?(?:${OTHER_SCHEMAS})"?\\s*\\.\\s*"?[A-Za-z_]`,
  'i',
);
const TABLE_AFTER_KEYWORD =
  /\b(?:FROM|INTO|UPDATE|JOIN)\s+("?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)/g;

/** Findings in one source file's literals: a foreign-schema name, a search_path change, a table outside ecosystem. */
export function boundaryFindings(source: string): string[] {
  const found: string[] = [];
  for (const literal of literalsOf(source)) {
    if (/search_path/i.test(literal)) found.push(`search_path: ${literal.slice(0, 60)}`);
    if (/\b(?:FROM|INTO|UPDATE|JOIN|SET|TRUNCATE)\b/.test(literal) || literal.includes('"')) {
      if (FOREIGN_REFERENCE.test(literal)) found.push(`foreign schema: ${literal.slice(0, 60)}`);
    }
    for (const match of literal.matchAll(TABLE_AFTER_KEYWORD)) {
      const name = (match[1] ?? '').replaceAll('"', '').replace(/\s+/g, '');
      if (!name.startsWith('ecosystem.')) found.push(`table outside ecosystem: ${name}`);
    }
  }
  return found;
}

/** The packages every source may import. */
const ALLOWED_EVERYWHERE = /^@fixora\/(platform-database|platform-errors|shared-types)$/;
/**
 * The packages only the application layer and its composition entry may import: since G-ECO-DEL-1
 * (reporting half) the held report uses the event envelope type, the audit writer, the system-actor
 * registry, the consumer marker and the retention registry. The domain model, the repositories and
 * the public contract stay on the three packages above; no other domain and no vendor package is
 * ever allowed. FIX-ECO-002 adds the command layer's packages: the provider failure vocabulary,
 * the actor of a staff request, the FIX-ECO-006 partner port and endpoint check, and the logger
 * and counter types. FIX-ECO-004 adds the transactional outbox (the event writer) and the scheduler's
 * job types (the integration lane).
 */
const ALLOWED_IN_APPLICATION =
  /^@fixora\/(event-types|platform-adapters|platform-audit|platform-auth|platform-events|platform-idempotency|platform-integrations|platform-observability|platform-outbox|platform-retention|platform-scheduler)$/;

/** Whether `file` (relative to `src/`) is the application layer or its composition entry. */
const isApplicationSource = (file: string): boolean =>
  file.replaceAll('\\', '/').startsWith('application/') ||
  file.replaceAll('\\', '/') === 'contracts/application.ts';

/**
 * A static (`from '...'`), side-effect (`import '...'`) or dynamic (`import('...')`) import, with a
 * single-quoted, double-quoted or template-literal specifier (a template with a substitution is
 * not a fixed specifier and is not matched). The keyword may not follow a dot or an identifier
 * character, and only `import` takes a parenthesis, so `Array.from('x')` or `x.import('y')` is
 * never read as an import.
 */
const IMPORT_SPECIFIER = /(?<![\w$.])(?:from\s*|import\s*(?:\(\s*)?)(['"`])([^'"`\n$]+)\1/g;

/**
 * Import specifiers of one source file (`file` relative to `src/`) that are not an own module,
 * node:crypto or a platform package allowed for that file.
 */
export function importFindings(source: string, file = ''): string[] {
  const application = isApplicationSource(file);
  return [...stripComments(source).matchAll(IMPORT_SPECIFIER)]
    .map((m) => m[2] ?? '')
    .filter(
      (s) =>
        !(
          s.startsWith('.') ||
          s === 'node:crypto' ||
          ALLOWED_EVERYWHERE.test(s) ||
          (application && ALLOWED_IN_APPLICATION.test(s))
        ),
    );
}
