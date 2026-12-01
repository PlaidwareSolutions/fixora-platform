import { LEDGER_BOOTSTRAP_SQL, LEDGER_SCHEMA, LEDGER_TABLE } from './migrations/ledger.js';
import { quoteIdentifier } from './provision.js';
import { SCHEMA_NAMES } from './schemas.js';

/**
 * The two Production database logins (FIX-DEP-008 decision D-2; OD-W11-23 A; finding M8): a
 * migration login that owns every approved schema and everything the migrations create in it, used
 * only by the release pre-deploy step (`db:migrate` with `DATABASE_MIGRATION_URL`), and an
 * application login with no ownership and no `CREATE`, holding exactly the table and sequence
 * privileges the running services use. Because the application login owns nothing it cannot run
 * DDL, `TRUNCATE`, or `ALTER TABLE ... DISABLE TRIGGER` on an append-only table.
 *
 * These are statements for the owner to run once, as the database's administrator, before the
 * first Production release: the role and grant statements are forbidden in migration files (the
 * SQL scanner), so they are not a migration. The tool prints them and never connects; no password
 * appears in them (each is set afterwards with `\password <role>`). Grants on what the migration
 * login creates later are default privileges `FOR ROLE <migrator>`, so a new schema, table or
 * sequence is reachable by the application login with no hand grant.
 *
 * Two exceptions to that default (FIX-DEP-008 review, finding 1 and 3): the migration ledger
 * `platform.schema_versions` is created here, as the migration login, and the application login
 * keeps only `SELECT` on it (the gate reads it; nothing running may write it); and the statements
 * refuse to run on a database where an approved schema already exists, since objects someone else
 * owns would get neither the ownership nor the default privileges. Run them in one transaction
 * (`psql -v ON_ERROR_STOP=1 --single-transaction`), so a refusal leaves nothing behind.
 */
export interface LeastPrivilegeNames {
  /** The database the two logins connect to. */
  readonly database: string;
  /** The migration login: owns the schemas; used only by the pre-deploy step. */
  readonly migrator: string;
  /** The application login: the `DATABASE_URL` of every running service. */
  readonly app: string;
}

/** The table privileges of the application login: no `TRUNCATE`, `REFERENCES` or `TRIGGER`. */
export const APPLICATION_TABLE_PRIVILEGES = Object.freeze([
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
] as const);

/**
 * The sequence privileges of the application login: `nextval` and `currval` for identity and serial
 * columns; no `UPDATE`, so no `setval` (review finding 2).
 */
export const APPLICATION_SEQUENCE_PRIVILEGES = Object.freeze(['USAGE', 'SELECT'] as const);

/** The statements, in order; each is one SQL statement without its terminating semicolon. */
export function leastPrivilegeStatements(names: LeastPrivilegeNames): readonly string[] {
  const candidate: unknown = names;
  if (typeof candidate !== 'object' || candidate === null) {
    throw new TypeError('leastPrivilegeStatements needs the database, migrator and app names');
  }
  const database = quoteIdentifier(names.database);
  const migrator = quoteIdentifier(names.migrator);
  const app = quoteIdentifier(names.app);
  if (names.migrator === names.app) {
    throw new TypeError('the migration login and the application login must be two roles');
  }
  const login = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  const tables = APPLICATION_TABLE_PRIVILEGES.join(', ');
  const sequences = APPLICATION_SEQUENCE_PRIVILEGES.join(', ');
  const approved = SCHEMA_NAMES.map((name) => `'${name}'`).join(', ');
  const ledger = `${quoteIdentifier(LEDGER_SCHEMA)}.${quoteIdentifier(LEDGER_TABLE)}`;
  return Object.freeze([
    'DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname IN (' +
      approved +
      ")) THEN RAISE EXCEPTION 'an approved schema already exists: set up the two logins on an empty database (FIX-DEP-008 D-2)'; END IF; END $$",
    `CREATE ROLE ${migrator} ${login}`,
    `CREATE ROLE ${app} ${login}`,
    // nobody connects or makes temporary tables by default; each login gets exactly what it needs
    `REVOKE ALL ON DATABASE ${database} FROM PUBLIC`,
    `GRANT CONNECT, CREATE ON DATABASE ${database} TO ${migrator}`,
    `GRANT CONNECT ON DATABASE ${database} TO ${app}`,
    'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} GRANT USAGE ON SCHEMAS TO ${app}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} GRANT ${tables} ON TABLES TO ${app}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} GRANT ${sequences} ON SEQUENCES TO ${app}`,
    // the migration ledger, created now as the migration login (the runner's bootstrap is then a
    // no-op), readable but never writable by the application login
    `SET ROLE ${migrator}`,
    ...LEDGER_BOOTSTRAP_SQL,
    'RESET ROLE',
    `REVOKE INSERT, UPDATE, DELETE ON ${ledger} FROM ${app}`,
  ]);
}
