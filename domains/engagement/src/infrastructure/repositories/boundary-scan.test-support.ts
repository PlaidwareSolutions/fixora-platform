/**
 * The text scans behind `boundary.test.ts` (FIX-ENG-001 decision D-20, the FIX-FUL-001 D-11
 * scanner). Test-only. They read source text, so they can be probed with samples: the test feeds
 * each rule a violating sample and holds that it is reported.
 */

const OTHER_SCHEMAS =
  'identity|home|diagnosis|supply|fulfillment|service|risk|platform|commerce|growth|operations|intelligence|ecosystem|public|pg_catalog|information_schema';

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

/** Findings in one source file's literals: a foreign-schema name, a search_path change, a table outside engagement. */
export function boundaryFindings(source: string): string[] {
  const found: string[] = [];
  for (const literal of literalsOf(source)) {
    if (/search_path/i.test(literal)) found.push(`search_path: ${literal.slice(0, 60)}`);
    if (/\b(?:FROM|INTO|UPDATE|JOIN|SET|TRUNCATE)\b/.test(literal) || literal.includes('"')) {
      if (FOREIGN_REFERENCE.test(literal)) found.push(`foreign schema: ${literal.slice(0, 60)}`);
    }
    for (const match of literal.matchAll(TABLE_AFTER_KEYWORD)) {
      const name = (match[1] ?? '').replaceAll('"', '').replace(/\s+/g, '');
      if (!name.startsWith('engagement.')) found.push(`table outside engagement: ${name}`);
    }
  }
  return found;
}

/**
 * Import specifiers that are not an own module, node:crypto or an allowed platform package. FIX-ENG-002
 * (plan D-1, the FIX-SVC-002 D-22 pattern) adds the platform packages the application layer needs:
 * audit, auth (permission definitions), events (the system-actor registry) and observability.
 * FIX-ENG-004 (plan D-2, D-9 to D-13, the FIX-SVC-004 pattern) adds the event payload types, the
 * consumer marker (idempotency), the outbox, the retention contract, the scheduler's job contract and
 * the export storage port. No other domain's package is ever allowed: every other domain is reached
 * only through a port the composition root implements.
 */
export function importFindings(source: string): string[] {
  const allowed =
    /^@fixora\/(platform-database|platform-errors|shared-types|platform-audit|platform-auth|platform-events|platform-observability|event-types|platform-idempotency|platform-outbox|platform-retention|platform-scheduler|platform-storage)$/;
  return [...stripComments(source).matchAll(/from '([^']+)'/g)]
    .map((m) => m[1] ?? '')
    .filter((s) => !(s.startsWith('.') || s === 'node:crypto' || allowed.test(s)));
}
