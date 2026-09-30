import { describe, expect, test } from 'vitest';

import { provisioningStatements, quoteIdentifier } from './provision.js';
import { SCHEMA_NAMES } from './schemas.js';

describe('the schema baseline statements', () => {
  test('are exactly one CREATE SCHEMA IF NOT EXISTS per approved schema, in order, and nothing else', () => {
    const statements = provisioningStatements();
    expect(statements).toHaveLength(14);
    expect(statements).toEqual(SCHEMA_NAMES.map((name) => `CREATE SCHEMA IF NOT EXISTS "${name}"`));
    for (const statement of statements) {
      expect(statement).toMatch(/^CREATE SCHEMA IF NOT EXISTS "[a-z]+"$/);
      expect(statement).not.toMatch(
        /TABLE|INDEX|EXTENSION|ROLE|GRANT|TRIGGER|FUNCTION|POLICY|AUTHORIZATION/i,
      );
    }
    expect(Object.isFrozen(statements)).toBe(true);
  });

  test('quotes plain identifiers and refuses anything else', () => {
    expect(quoteIdentifier('platform')).toBe('"platform"');
    for (const bad of ['Platform', 'plat form', 'x"; DROP SCHEMA "y', '1abc', '', 'a-b']) {
      expect(() => quoteIdentifier(bad)).toThrow(TypeError);
    }
  });
});
