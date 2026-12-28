/**
 * The text scans behind `boundary.test.ts` (FIX-FUL-001 decision D-11). Test-only. They read source
 * text, so they can be probed with samples: the test feeds each rule a violating sample and holds
 * that it is reported.
 */

const OTHER_SCHEMAS =
  'identity|home|diagnosis|supply|risk|platform|commerce|service|engagement|growth|operations|intelligence|ecosystem|public|pg_catalog|information_schema';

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

/** Findings in one source file's literals: a foreign-schema name, a search_path change, a table outside fulfillment. */
export function boundaryFindings(source: string): string[] {
  const found: string[] = [];
  for (const literal of literalsOf(source)) {
    if (/search_path/i.test(literal)) found.push(`search_path: ${literal.slice(0, 60)}`);
    if (/\b(?:FROM|INTO|UPDATE|JOIN|SET|TRUNCATE)\b/.test(literal) || literal.includes('"')) {
      if (FOREIGN_REFERENCE.test(literal)) found.push(`foreign schema: ${literal.slice(0, 60)}`);
    }
    for (const match of literal.matchAll(TABLE_AFTER_KEYWORD)) {
      const name = (match[1] ?? '').replaceAll('"', '').replace(/\s+/g, '');
      if (!name.startsWith('fulfillment.')) found.push(`table outside fulfillment: ${name}`);
    }
  }
  return found;
}

/** Import specifiers that are not an own module, node:crypto or an allowed platform package. */
export function importFindings(source: string, layer: 'inner' | 'application' = 'inner'): string[] {
  // the domain and the repositories stay narrow; the application layer (commands, queries, policy
  // definitions, the composition entry) may also use the platform packages commands need
  const allowed =
    layer === 'inner'
      ? /^@fixora\/(platform-database|platform-errors|shared-types)$/
      : /^@fixora\/(platform-database|platform-errors|shared-types|platform-audit|platform-auth|platform-events|platform-observability|platform-policy|platform-outbox|platform-idempotency|platform-scheduler|platform-retention|platform-storage|event-types)$/;
  return [...stripComments(source).matchAll(/from '([^']+)'/g)]
    .map((m) => m[1] ?? '')
    .filter((s) => !(s.startsWith('.') || s === 'node:crypto' || allowed.test(s)));
}

/**
 * Any mention of one of the gated writers (OD-W4-05, OD-W4-06) in code that is not its own
 * repository: a call, a destructuring or an alias. Defence in depth: the runtime refusal
 * (`captureDecided`, `LOCATION_CAPTURE_DECIDED`) is the primary guard.
 */
export function gatedCallFindings(source: string): string[] {
  const code = stripComments(source);
  return ['upsertLocation', 'appendEta'].filter((name) => new RegExp(`\\b${name}\\b`).test(code));
}

/** The test-only switch of the location repository, outside its own file. */
export function captureSwitchFindings(source: string): string[] {
  return stripComments(source).includes('captureDecided') ? ['captureDecided'] : [];
}
