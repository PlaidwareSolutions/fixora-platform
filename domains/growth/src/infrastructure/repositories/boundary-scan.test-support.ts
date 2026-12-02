/**
 * The text scans behind `boundary.test.ts` (FIX-GROW-001 decision D-20, the FIX-ECO-001 D-20
 * scanner). Test-only. They read source text, so they can be probed with samples: the test feeds
 * each rule a violating sample and holds that it is reported.
 */

const OTHER_SCHEMAS =
  'identity|home|diagnosis|supply|fulfillment|service|risk|platform|commerce|ecosystem|operations|intelligence|engagement|public|pg_catalog|information_schema';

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

/** Findings in one source file's literals: a foreign-schema name, a search_path change, a table outside growth. */
export function boundaryFindings(source: string): string[] {
  const found: string[] = [];
  for (const literal of literalsOf(source)) {
    if (/search_path/i.test(literal)) found.push(`search_path: ${literal.slice(0, 60)}`);
    if (/\b(?:FROM|INTO|UPDATE|JOIN|SET|TRUNCATE)\b/.test(literal) || literal.includes('"')) {
      if (FOREIGN_REFERENCE.test(literal)) found.push(`foreign schema: ${literal.slice(0, 60)}`);
    }
    for (const match of literal.matchAll(TABLE_AFTER_KEYWORD)) {
      const name = (match[1] ?? '').replaceAll('"', '').replace(/\s+/g, '');
      if (!name.startsWith('growth.')) found.push(`table outside growth: ${name}`);
    }
  }
  return found;
}

/**
 * The packages every source may import: the runtime dependencies of the package (FIX-GROW-002 adds
 * audit, auth, events and observability; FIX-GROW-004 the event types, idempotency, outbox, policy,
 * retention and scheduler).
 */
const ALLOWED =
  /^@fixora\/(event-types|platform-audit|platform-auth|platform-database|platform-errors|platform-events|platform-idempotency|platform-observability|platform-outbox|platform-policy|platform-retention|platform-scheduler|shared-types)$/;

/**
 * A static (`from '...'`), side-effect (`import '...'`) or dynamic (`import('...')`) import, with a
 * single-quoted, double-quoted or template-literal specifier (a template with a substitution is
 * not a fixed specifier and is not matched). The keyword may not follow a dot or an identifier
 * character, and only `import` takes a parenthesis, so `Array.from('x')` or `x.import('y')` is
 * never read as an import.
 */
const IMPORT_SPECIFIER = /(?<![\w$.])(?:from\s*|import\s*(?:\(\s*)?)(['"`])([^'"`\n$]+)\1/g;

/** Import specifiers of one source file that are not an own module, node:crypto or an allowed platform package. */
export function importFindings(source: string): string[] {
  return [...stripComments(source).matchAll(IMPORT_SPECIFIER)]
    .map((m) => m[2] ?? '')
    .filter((s) => !(s.startsWith('.') || s === 'node:crypto' || ALLOWED.test(s)));
}
