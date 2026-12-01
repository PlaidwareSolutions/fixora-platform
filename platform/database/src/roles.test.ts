import { describe, expect, test } from 'vitest';

import { LEDGER_BOOTSTRAP_SQL } from './migrations/ledger.js';
import {
  APPLICATION_SEQUENCE_PRIVILEGES,
  APPLICATION_TABLE_PRIVILEGES,
  leastPrivilegeStatements,
} from './roles.js';

const NAMES = { database: 'railway', migrator: 'fixora_migrator', app: 'fixora_app' } as const;

describe('FIX-DEP-008 D-2: the two Production logins', () => {
  test('the statement list, pinned', () => {
    const statements = leastPrivilegeStatements(NAMES);
    expect(statements[0]).toMatch(
      /^DO \$\$ BEGIN IF EXISTS \(SELECT 1 FROM pg_catalog\.pg_namespace WHERE nspname IN \('identity', .*'platform'\)\) THEN RAISE EXCEPTION 'an approved schema already exists/,
    );
    expect(statements.slice(1)).toEqual([
      'CREATE ROLE "fixora_migrator" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
      'CREATE ROLE "fixora_app" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
      'REVOKE ALL ON DATABASE "railway" FROM PUBLIC',
      'GRANT CONNECT, CREATE ON DATABASE "railway" TO "fixora_migrator"',
      'GRANT CONNECT ON DATABASE "railway" TO "fixora_app"',
      'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
      'ALTER DEFAULT PRIVILEGES FOR ROLE "fixora_migrator" GRANT USAGE ON SCHEMAS TO "fixora_app"',
      'ALTER DEFAULT PRIVILEGES FOR ROLE "fixora_migrator" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "fixora_app"',
      'ALTER DEFAULT PRIVILEGES FOR ROLE "fixora_migrator" GRANT USAGE, SELECT ON SEQUENCES TO "fixora_app"',
      'SET ROLE "fixora_migrator"',
      ...LEDGER_BOOTSTRAP_SQL,
      'RESET ROLE',
      'REVOKE INSERT, UPDATE, DELETE ON "platform"."schema_versions" FROM "fixora_app"',
    ]);
    expect(Object.isFrozen(leastPrivilegeStatements(NAMES))).toBe(true);
  });

  test('the application login never gets ownership, CREATE, TRUNCATE, TRIGGER or a password', () => {
    expect(APPLICATION_TABLE_PRIVILEGES).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    expect(APPLICATION_SEQUENCE_PRIVILEGES).toEqual(['USAGE', 'SELECT']);
    const statements = leastPrivilegeStatements(NAMES);
    expect(statements.join('\n')).not.toMatch(/PASSWORD|OWNER TO|ALL PRIVILEGES/i);
    const grantsToApp = statements.filter(
      (s) => s.includes('GRANT') && s.endsWith('TO "fixora_app"'),
    );
    expect(grantsToApp).toHaveLength(4);
    for (const grant of grantsToApp) {
      expect(grant).not.toMatch(/\b(CREATE|TRUNCATE|TRIGGER|TEMPORARY|TEMP|REFERENCES)\b/);
    }
  });

  test('names must be plain lower-case identifiers, and the two logins two roles', () => {
    for (const names of [
      { ...NAMES, migrator: 'Fixora' },
      { ...NAMES, app: 'app"; DROP TABLE x; --' },
      { ...NAMES, database: '' },
      { ...NAMES, app: NAMES.migrator },
    ]) {
      expect(() => leastPrivilegeStatements(names)).toThrow(TypeError);
    }
    expect(() => leastPrivilegeStatements(null as never)).toThrow(TypeError);
  });
});
