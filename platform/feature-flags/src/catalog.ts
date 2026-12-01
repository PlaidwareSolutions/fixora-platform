import { type FlagDefinition, isFlagDefinition } from './definition.js';

/**
 * The flags declared in code that a process knows (FIX-PLAT-010 D-5): only these may hold a stored
 * state, be proposed, approved or listed, and be read by the PostgreSQL source. A bootstrap builds
 * it once, before anything opens, from the declarations of the packages it composes; a key no
 * package declares has no state, whatever a table holds.
 */
export interface FlagCatalog {
  /** The declarations, ordered by key. */
  readonly flags: readonly FlagDefinition[];
  get(key: string): FlagDefinition | undefined;
  has(key: string): boolean;
}

/**
 * Builds the catalog. Every entry must be a `defineFlag` declaration and every key unique; a
 * mistake is a `TypeError` naming the rule broken, so a bootstrap refuses to start with it.
 */
export function createFlagCatalog(definitions: readonly FlagDefinition[]): FlagCatalog {
  if (!Array.isArray(definitions)) {
    throw new TypeError('createFlagCatalog: definitions must be an array');
  }
  const byKey = new Map<string, FlagDefinition>();
  for (const definition of definitions as readonly unknown[]) {
    if (!isFlagDefinition(definition)) {
      throw new TypeError('createFlagCatalog: every entry must be a defineFlag declaration');
    }
    if (byKey.has(definition.key)) {
      throw new TypeError(`createFlagCatalog: the flag ${definition.key} is declared twice`);
    }
    byKey.set(definition.key, definition);
  }
  const flags = Object.freeze(
    [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
  );
  return Object.freeze({
    flags,
    get: (key: string) => byKey.get(key),
    has: (key: string) => byKey.has(key),
  });
}
