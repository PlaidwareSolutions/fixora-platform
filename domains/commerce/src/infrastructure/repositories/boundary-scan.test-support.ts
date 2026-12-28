/**
 * The text scans behind `boundary.test.ts` (FIX-COM-001 decision D-21, the FIX-FUL-001 D-11
 * scanner). Test-only. They read source text, so they can be probed with samples: the test feeds
 * each rule a violating sample and holds that it is reported.
 */

const OTHER_SCHEMAS =
  'identity|home|diagnosis|supply|fulfillment|risk|platform|service|engagement|growth|operations|intelligence|ecosystem|public|pg_catalog|information_schema';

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

/** Findings in one source file's literals: a foreign-schema name, a search_path change, a table outside commerce. */
export function boundaryFindings(source: string): string[] {
  const found: string[] = [];
  for (const literal of literalsOf(source)) {
    if (/search_path/i.test(literal)) found.push(`search_path: ${literal.slice(0, 60)}`);
    if (/\b(?:FROM|INTO|UPDATE|JOIN|SET|TRUNCATE)\b/.test(literal) || literal.includes('"')) {
      if (FOREIGN_REFERENCE.test(literal)) found.push(`foreign schema: ${literal.slice(0, 60)}`);
    }
    for (const match of literal.matchAll(TABLE_AFTER_KEYWORD)) {
      const name = (match[1] ?? '').replaceAll('"', '').replace(/\s+/g, '');
      if (!name.startsWith('commerce.')) found.push(`table outside commerce: ${name}`);
    }
  }
  return found;
}

/**
 * Import specifiers that are not an own module, node:crypto, @fixora/money or an allowed platform
 * package. FIX-COM-006 (plan D-8) adds `@fixora/platform-payments`, the root entry only: the rules
 * recognise the provider facts it mints; its `/testing` entry stays test-only. FIX-COM-002 (plan
 * section 3) adds the platform abstractions its application layer composes: audit, auth
 * (permission definitions), observability, policy (declared policies) and adapters (the call
 * context); still no other domain, no vendor and no `/testing` entry.
 */
export function importFindings(source: string): string[] {
  const allowed =
    /^@fixora\/(money|platform-adapters|platform-audit|platform-auth|platform-database|platform-errors|platform-idempotency|platform-observability|platform-payments|platform-payments\/facts|platform-policy|platform-retention|shared-types)$/;
  return [...stripComments(source).matchAll(/from '([^']+)'/g)]
    .map((m) => m[1] ?? '')
    .filter((s) => !(s.startsWith('.') || s === 'node:crypto' || allowed.test(s)));
}
