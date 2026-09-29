import {
  type ErrorDefinition,
  ErrorDefinitionError,
  type TaxonomyFinding,
  definitionFindings,
} from './definition.js';

/** The definitions one process knows, composed once by its bootstrap; frozen, lookup by code. */
export interface ErrorCatalog {
  readonly definitions: readonly ErrorDefinition[];
  readonly codes: readonly string[];
  has(code: string): boolean;
  get(code: string): ErrorDefinition | undefined;
}

/**
 * Composes definitions from many packages into one catalog (approved decision S-11). There is no
 * module-level registry: uniqueness is checked where the definitions meet, the way configuration
 * sections are checked when a deployable composes them. Two distinct definitions with the same
 * code are rejected (`TAXONOMY_DUPLICATE_CODE`); the same definition object listed twice is kept
 * once. Every entry is re-validated, so a hand-built object cannot bypass `defineError`.
 */
export function createErrorCatalog(definitions: readonly ErrorDefinition[]): ErrorCatalog {
  const findings: TaxonomyFinding[] = [];
  const byCode = new Map<string, ErrorDefinition>();
  for (const definition of definitions) {
    const invalid = definitionFindings(definition);
    if (invalid.length > 0) {
      findings.push(...invalid);
      continue;
    }
    const existing = byCode.get(definition.code);
    if (existing === undefined) {
      byCode.set(definition.code, definition);
    } else if (existing !== definition) {
      findings.push({
        code: 'TAXONOMY_DUPLICATE_CODE',
        errorCode: definition.code,
        message: `code is already defined in this catalog by ${existing.owner}`,
        owner: definition.owner,
      });
    }
  }
  if (findings.length > 0) throw new ErrorDefinitionError(findings);
  const catalog: ErrorCatalog = {
    definitions: Object.freeze([...byCode.values()]),
    codes: Object.freeze([...byCode.keys()]),
    has: (code) => byCode.has(code),
    get: (code) => byCode.get(code),
  };
  return Object.freeze(catalog);
}
