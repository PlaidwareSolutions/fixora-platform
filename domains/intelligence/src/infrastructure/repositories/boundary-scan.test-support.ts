/**
 * The text scans behind `boundary.test.ts` (FIX-INT-001 decision D-19, the FIX-ECO-001 D-20
 * scanner). Test-only. They read source text, so they can be probed with samples: the test feeds
 * each rule a violating sample and holds that it is reported.
 */

const OTHER_SCHEMAS =
  'identity|home|diagnosis|supply|fulfillment|service|risk|platform|commerce|ecosystem|operations|growth|engagement|public|pg_catalog|information_schema';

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

/** Findings in one source file's literals: a foreign-schema name, a search_path change, a table outside intelligence. */
export function boundaryFindings(source: string): string[] {
  const found: string[] = [];
  for (const literal of literalsOf(source)) {
    if (/search_path/i.test(literal)) found.push(`search_path: ${literal.slice(0, 60)}`);
    if (/\b(?:FROM|INTO|UPDATE|JOIN|SET|TRUNCATE)\b/.test(literal) || literal.includes('"')) {
      if (FOREIGN_REFERENCE.test(literal)) found.push(`foreign schema: ${literal.slice(0, 60)}`);
    }
    for (const match of literal.matchAll(TABLE_AFTER_KEYWORD)) {
      const name = (match[1] ?? '').replaceAll('"', '').replace(/\s+/g, '');
      if (!name.startsWith('intelligence.')) found.push(`table outside intelligence: ${name}`);
    }
  }
  return found;
}

/** The packages every source may import: the runtime dependencies of the package. */
const ALLOWED = /^@fixora\/(platform-database|platform-errors|shared-types)$/;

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

/**
 * FIX-INT-002 (plan D-13): the application layer (`application/**` and the composition-root entry
 * `contracts/application.ts`) may also import the audit writer, permission definitions and
 * telemetry. Since FIX-INT-004 (plan D-15) it also imports the platform abstractions its consumers
 * and jobs run under: the event envelope types, the system-actor registry, the consumer marker, the
 * transactional outbox, the retention registry (the erasure re-sweep horizon) and the scheduler's
 * job contract. Still no other domain, queue client or transport; the domain rules and the
 * repositories keep the narrower list above (they write no audit row, no event and log nothing).
 */
const APPLICATION_ALLOWED =
  /^@fixora\/(platform-audit|platform-auth|platform-observability|event-types|platform-events|platform-idempotency|platform-outbox|platform-retention|platform-scheduler)$/;

export const isApplicationSource = (name: string): boolean =>
  name.startsWith('application/') || name === 'contracts/application.ts';

/** `importFindings` for a source at `name` (relative to `src/`), with the application allowance. */
export function importFindingsFor(name: string, source: string): string[] {
  const findings = importFindings(source);
  return isApplicationSource(name)
    ? findings.filter((s) => !APPLICATION_ALLOWED.test(s))
    : findings;
}
