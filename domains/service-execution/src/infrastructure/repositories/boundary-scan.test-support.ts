/**
 * The text scans behind `boundary.test.ts` (FIX-SVC-001 decision D-21, the FIX-FUL-001 D-11
 * scanner). Test-only. They read source text, so they can be probed with samples: the test feeds
 * each rule a violating sample and holds that it is reported.
 */

const OTHER_SCHEMAS =
  'identity|home|diagnosis|supply|fulfillment|risk|platform|commerce|engagement|growth|operations|intelligence|ecosystem|public|pg_catalog|information_schema';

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

/** Findings in one source file's literals: a foreign-schema name, a search_path change, a table outside service. */
export function boundaryFindings(source: string): string[] {
  const found: string[] = [];
  for (const literal of literalsOf(source)) {
    if (/search_path/i.test(literal)) found.push(`search_path: ${literal.slice(0, 60)}`);
    if (/\b(?:FROM|INTO|UPDATE|JOIN|SET|TRUNCATE)\b/.test(literal) || literal.includes('"')) {
      if (FOREIGN_REFERENCE.test(literal)) found.push(`foreign schema: ${literal.slice(0, 60)}`);
    }
    for (const match of literal.matchAll(TABLE_AFTER_KEYWORD)) {
      const name = (match[1] ?? '').replaceAll('"', '').replace(/\s+/g, '');
      if (!name.startsWith('service.')) found.push(`table outside service: ${name}`);
    }
  }
  return found;
}

/**
 * Import specifiers that are not an own module, node:crypto or an allowed platform package. FIX-SVC-002
 * (plan D-22) adds what the application layer needs: the audit row, the permission declaration, the
 * command counter and the object store; never another domain and never a vendor SDK. FIX-SVC-004 adds
 * the event plumbing: the event types, the system-actor registry, the consumer declaration, the outbox
 * and the retention operation contract (the FIX-FUL-004 9.1 list). FIX-SVC-006 adds `@fixora/money`
 * (ADR-0018 M-14: the shared, domain-free money value; never Commerce).
 */
export function importFindings(source: string): string[] {
  const allowed =
    /^@fixora\/(event-types|money|platform-audit|platform-auth|platform-database|platform-errors|platform-events|platform-idempotency|platform-observability|platform-outbox|platform-policy|platform-retention|platform-storage|shared-types)$/;
  return [...stripComments(source).matchAll(/from '([^']+)'/g)]
    .map((m) => m[1] ?? '')
    .filter((s) => !(s.startsWith('.') || s === 'node:crypto' || allowed.test(s)));
}
