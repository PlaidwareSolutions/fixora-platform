import { describe, expect, test } from 'vitest';

import {
  classifyStatement,
  maskSql,
  nameParts,
  scanMigrationSql,
  splitStatements,
  statementsOf,
} from './sql-scan.js';

const FILE = '0007_probe.sql';
const classify = (statement: string) => classifyStatement(statement, FILE, 1);
const code = (statement: string) => classify(statement)?.code ?? null;

describe('maskSql: comments and literals cannot cause false positives', () => {
  test('blanks line comments, nested block comments and keeps everything else', () => {
    expect(maskSql('-- DROP TABLE platform.t\nCREATE TABLE platform.t (a int)').masked).toBe(
      ' \nCREATE TABLE platform.t (a int)',
    );
    expect(maskSql('/* outer /* inner DELETE */ still comment */ SELECT 1').masked).toBe(
      '  SELECT 1',
    );
    expect(maskSql('/* never closed').unterminated).toBe('comment');
  });

  test('reduces string literals, escaped and dollar-quoted strings to placeholders', () => {
    expect(maskSql("INSERT INTO platform.t VALUES ('it''s; DELETE FROM x')").masked).toBe(
      "INSERT INTO platform.t VALUES ('')",
    );
    expect(maskSql("SELECT E'a\\'b; DROP SCHEMA x'").masked).toBe("SELECT E''");
    expect(
      maskSql(
        'CREATE FUNCTION platform.f() RETURNS void AS $body$ BEGIN DELETE FROM platform.t; END $body$ LANGUAGE plpgsql',
      ).masked,
    ).toBe('CREATE FUNCTION platform.f() RETURNS void AS $$ LANGUAGE plpgsql');
    expect(maskSql('DO $$ BEGIN NULL; END $$').masked).toBe('DO $$');
    expect(maskSql("SELECT 'open").unterminated).toBe('string');
    expect(maskSql('SELECT $tag$ open').unterminated).toBe('dollar-quote');
  });

  test('keeps quoted identifiers, parameters and identifiers containing a dollar sign', () => {
    expect(maskSql('CREATE TABLE platform."Weird;Name" (a int)').masked).toBe(
      'CREATE TABLE platform."Weird;Name" (a int)',
    );
    expect(maskSql('INSERT INTO platform.t VALUES ($1, $2)').masked).toBe(
      'INSERT INTO platform.t VALUES ($1, $2)',
    );
    expect(maskSql('SELECT a$b$c FROM platform.t').masked).toBe('SELECT a$b$c FROM platform.t');
    expect(maskSql('CREATE TABLE platform."unclosed (a int)').unterminated).toBe('identifier');
  });
});

describe('splitStatements and statementsOf', () => {
  test('splits on semicolons outside quoted identifiers, collapses whitespace and drops empties', () => {
    expect(
      splitStatements(
        '  CREATE TABLE\n  platform.a (x int) ;\n\n CREATE TABLE platform."b;c" (y int);;',
      ),
    ).toEqual(['CREATE TABLE platform.a (x int)', 'CREATE TABLE platform."b;c" (y int)']);
    expect(statementsOf('-- only a comment\n')).toEqual([]);
    expect(statementsOf("SELECT 'open")).toBeNull();
  });
});

describe('nameParts', () => {
  test('folds bare parts to lower case and keeps quoted parts verbatim', () => {
    expect(nameParts('Platform.T')).toEqual(['platform', 't']);
    expect(nameParts('"Platform"."T"')).toEqual(['Platform', 'T']);
    expect(nameParts('"a""b".c')).toEqual(['a"b', 'c']);
    expect(nameParts('platform.t.c')).toEqual(['platform', 't', 'c']);
  });
});

describe('classifyStatement: the forbidden set (S-8)', () => {
  test.each([
    'BEGIN',
    'START TRANSACTION',
    'COMMIT',
    'END',
    'ROLLBACK',
    'ABORT',
    'SAVEPOINT s',
    'RELEASE SAVEPOINT s',
    "PREPARE TRANSACTION ''",
    'VACUUM platform.t',
    'CREATE DATABASE fixora',
    'DROP DATABASE fixora',
    'ALTER DATABASE fixora SET x TO 1',
    "CREATE TABLESPACE ts LOCATION ''",
    "ALTER SYSTEM SET work_mem = ''",
    'REINDEX TABLE platform.t',
    'CREATE INDEX CONCURRENTLY ix ON platform.t (a)',
    'DROP INDEX CONCURRENTLY platform.ix',
    'COPY platform.t FROM stdin',
    'SET search_path TO platform',
    'SET LOCAL search_path = platform',
    'SET ROLE admin',
    'SET SESSION AUTHORIZATION admin',
    'RESET search_path',
  ])('"%s" is MIGRATION_STATEMENT_FORBIDDEN', (statement) => {
    expect(code(statement)).toBe('MIGRATION_STATEMENT_FORBIDDEN');
  });
});

describe('classifyStatement: the destructive set (S-14, finding M7)', () => {
  test.each([
    'DROP TABLE platform.t',
    'DROP TABLE IF EXISTS platform.t CASCADE',
    'DROP SCHEMA platform',
    'DROP TYPE platform.t',
    'DROP DOMAIN platform.d',
    'DROP SEQUENCE platform.s',
    'TRUNCATE platform.t',
    'TRUNCATE TABLE platform.t',
    'DELETE FROM platform.t WHERE a = 1',
    'ALTER TABLE platform.t DROP COLUMN a',
    'ALTER TABLE platform.t DROP a',
    'ALTER TABLE platform.t DROP COLUMN IF EXISTS a CASCADE',
    'ALTER TABLE platform.t DROP "constraint"',
  ])('"%s" is MIGRATION_STATEMENT_DESTRUCTIVE', (statement) => {
    expect(code(statement)).toBe('MIGRATION_STATEMENT_DESTRUCTIVE');
  });

  test.each([
    'ALTER TABLE platform.t DROP CONSTRAINT c',
    'ALTER TABLE platform.t ALTER COLUMN a DROP DEFAULT',
    'ALTER TABLE platform.t ALTER COLUMN a DROP NOT NULL',
    'ALTER TABLE platform.t ALTER COLUMN a DROP IDENTITY',
    'ALTER TABLE platform.t ALTER COLUMN a DROP EXPRESSION',
    'ALTER TABLE platform.t ADD COLUMN b text',
    'ALTER TABLE IF EXISTS ONLY platform.t RENAME COLUMN a TO b',
    'ALTER TABLE platform.t ENABLE ROW LEVEL SECURITY',
  ])('"%s" is a data-preserving ALTER TABLE and passes', (statement) => {
    expect(classify(statement)).toBeNull();
  });

  test('ALTER TABLE ... SET SCHEMA is not certified', () => {
    expect(code('ALTER TABLE platform.t SET SCHEMA commerce')).toBe(
      'MIGRATION_STATEMENT_UNCLASSIFIED',
    );
  });
});

describe('classifyStatement: approved schema targets (S-15)', () => {
  test.each([
    'CREATE SCHEMA platform',
    'CREATE SCHEMA IF NOT EXISTS "commerce"',
    'create schema if not exists Identity',
    "COMMENT ON SCHEMA platform IS ''",
  ])('"%s" names an approved schema and passes', (statement) => {
    expect(classify(statement)).toBeNull();
  });

  test.each([
    'CREATE SCHEMA analytics',
    'CREATE SCHEMA IF NOT EXISTS public',
    "COMMENT ON SCHEMA foo IS ''",
  ])('"%s" is MIGRATION_SCHEMA_UNAPPROVED', (statement) => {
    expect(code(statement)).toBe('MIGRATION_SCHEMA_UNAPPROVED');
  });

  test('CREATE SCHEMA with an AUTHORIZATION clause is not certified', () => {
    expect(code('CREATE SCHEMA platform AUTHORIZATION fixora')).toBe(
      'MIGRATION_STATEMENT_UNCLASSIFIED',
    );
  });
});

describe('classifyStatement: qualification of recognised object targets (S-15)', () => {
  test.each([
    'CREATE TABLE platform.t (id integer)',
    'CREATE TABLE IF NOT EXISTS "commerce"."payments" (id uuid)',
    'CREATE UNLOGGED TABLE identity.sessions (id uuid)',
    'create table Platform.T (a int)',
    'ALTER TABLE platform.t ADD COLUMN b text',
    'CREATE INDEX ix ON platform.t (a)',
    'CREATE UNIQUE INDEX IF NOT EXISTS ix ON ONLY platform.t (a)',
    'CREATE INDEX ON platform.t (a)',
    'DROP INDEX platform.ix',
    'DROP INDEX IF EXISTS platform.ix',
    'CREATE VIEW platform.v AS SELECT 1',
    'CREATE OR REPLACE VIEW platform.v AS SELECT 1',
    'CREATE MATERIALIZED VIEW IF NOT EXISTS intelligence.mv AS SELECT 1',
    'DROP VIEW platform.v',
    'DROP MATERIALIZED VIEW IF EXISTS intelligence.mv',
    'CREATE SEQUENCE platform.s',
    'CREATE SEQUENCE IF NOT EXISTS platform.s',
    'ALTER SEQUENCE platform.s INCREMENT BY 2',
    "CREATE TYPE platform.status AS ENUM ('')",
    "ALTER TYPE platform.status ADD VALUE ''",
    'CREATE FUNCTION platform.f() RETURNS void AS $$ LANGUAGE sql',
    'CREATE OR REPLACE PROCEDURE platform.p() AS $$ LANGUAGE sql',
    'DROP FUNCTION platform.f(integer)',
    'DROP PROCEDURE IF EXISTS platform.p()',
    'CREATE TRIGGER trg BEFORE UPDATE ON platform.t FOR EACH ROW EXECUTE FUNCTION platform.f()',
    'CREATE OR REPLACE CONSTRAINT TRIGGER trg AFTER INSERT ON platform.t FOR EACH ROW EXECUTE FUNCTION platform.f()',
    'DROP TRIGGER trg ON platform.t',
    'DROP TRIGGER IF EXISTS trg ON platform.t',
    'CREATE POLICY p ON platform.t USING (true)',
    'ALTER POLICY p ON platform.t USING (true)',
    'DROP POLICY IF EXISTS p ON platform.t',
    "COMMENT ON TABLE platform.t IS ''",
    "COMMENT ON COLUMN platform.t.c IS ''",
    "COMMENT ON INDEX platform.ix IS ''",
    "COMMENT ON TRIGGER trg ON platform.t IS ''",
    "COMMENT ON POLICY p ON platform.t IS ''",
    "INSERT INTO platform.t (a) VALUES ('')",
    'UPDATE platform.t SET a = 1',
    'UPDATE ONLY platform.t SET a = 1',
    "SET LOCAL lock_timeout = ''",
    'SET statement_timeout TO 0',
  ])('"%s" passes', (statement) => {
    expect(classify(statement)).toBeNull();
  });

  test.each([
    'CREATE TABLE t (id integer)',
    'ALTER TABLE t ADD COLUMN b text',
    'CREATE INDEX ix ON t (a)',
    'DROP INDEX ix',
    'CREATE VIEW v AS SELECT 1',
    'CREATE SEQUENCE s',
    "CREATE TYPE status AS ENUM ('')",
    'CREATE FUNCTION f() RETURNS void AS $$ LANGUAGE sql',
    'CREATE TRIGGER trg BEFORE UPDATE ON t FOR EACH ROW EXECUTE FUNCTION platform.f()',
    'CREATE POLICY p ON t USING (true)',
    "COMMENT ON TABLE t IS ''",
    "INSERT INTO t (a) VALUES ('')",
    'UPDATE t SET a = 1',
  ])('"%s" is MIGRATION_TARGET_UNQUALIFIED', (statement) => {
    expect(code(statement)).toBe('MIGRATION_TARGET_UNQUALIFIED');
  });

  test.each([
    'CREATE TABLE public.t (id integer)',
    'INSERT INTO public.t VALUES (1)',
    "COMMENT ON TABLE public.t IS ''",
  ])('"%s" is MIGRATION_TARGET_PUBLIC', (statement) => {
    expect(code(statement)).toBe('MIGRATION_TARGET_PUBLIC');
  });

  test.each([
    'CREATE TABLE analytics.t (id integer)',
    'CREATE INDEX ix ON pg_catalog.t (a)',
    'CREATE TABLE "Platform".t (id integer)',
    'UPDATE staging.t SET a = 1',
  ])('"%s" is MIGRATION_SCHEMA_UNAPPROVED', (statement) => {
    expect(code(statement)).toBe('MIGRATION_SCHEMA_UNAPPROVED');
  });
});

describe('classifyStatement: the one named extension', () => {
  test('btree_gist, created idempotently, is certified (FIX-FUL-002 Part B)', () => {
    expect(classifyStatement('CREATE EXTENSION IF NOT EXISTS btree_gist', 'f.sql', 1)).toBeNull();
  });
  test.each([
    'CREATE EXTENSION btree_gist',
    'CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public',
    'CREATE EXTENSION IF NOT EXISTS btree_gin',
    'DROP EXTENSION btree_gist',
  ])('%s stays unclassified', (statement) => {
    expect(classifyStatement(statement, 'f.sql', 1)?.code).toBe('MIGRATION_STATEMENT_UNCLASSIFIED');
  });
});

describe('classifyStatement: anything else is not certified', () => {
  test.each([
    'DO $$',
    'SELECT 1',
    'WITH x AS (SELECT 1) INSERT INTO platform.t SELECT * FROM x',
    'GRANT SELECT ON platform.t TO reader',
    'REVOKE ALL ON platform.t FROM reader',
    'CREATE EXTENSION IF NOT EXISTS pgcrypto',
    "CREATE ROLE x PASSWORD ''",
    'DROP ROLE x',
    'DROP OWNED BY x',
    'DROP EXTENSION pgcrypto',
    'ALTER SCHEMA platform RENAME TO other',
    'CALL platform.p()',
    'LOCK TABLE platform.t',
    'ANALYZE platform.t',
    'CLUSTER platform.t',
    'CREATE DOMAIN platform.d AS text',
    'REFRESH MATERIALIZED VIEW intelligence.mv',
    'ALTER INDEX platform.ix RENAME TO iy',
    'CREATE RULE r AS ON INSERT TO platform.t DO NOTHING',
    'LISTEN channel',
    'CREATE TEMP TABLE scratch (a int)',
  ])('"%s" is MIGRATION_STATEMENT_UNCLASSIFIED', (statement) => {
    expect(code(statement)).toBe('MIGRATION_STATEMENT_UNCLASSIFIED');
  });

  test('a finding message carries at most the leading three words of the statement', () => {
    const item = classify("CREATE ROLE x PASSWORD 'not-a-real-secret'");
    expect(item?.message).toContain('"CREATE ROLE X"');
    expect(item?.message).not.toContain('not-a-real-secret');
    expect(item?.message).not.toContain('PASSWORD');
    expect(item).toMatchObject({ file: FILE, statement: 1 });
  });
});

describe('scanMigrationSql', () => {
  test('a keyword inside a comment or a literal is not a finding', () => {
    expect(
      scanMigrationSql(
        "-- TRUNCATE platform.t\n/* DELETE FROM platform.t */\nINSERT INTO platform.t (a) VALUES ('DROP TABLE platform.t; BEGIN');",
        FILE,
      ),
    ).toEqual([]);
  });

  test('reports every statement with its index', () => {
    expect(
      scanMigrationSql(
        'CREATE TABLE t (a int);\nDROP TABLE platform.t;\nCREATE TABLE platform.ok (a int);',
        FILE,
      ),
    ).toEqual([
      expect.objectContaining({ code: 'MIGRATION_TARGET_UNQUALIFIED', file: FILE, statement: 1 }),
      expect.objectContaining({
        code: 'MIGRATION_STATEMENT_DESTRUCTIVE',
        file: FILE,
        statement: 2,
      }),
    ]);
  });

  test('a file without statements, an unterminated literal or a psql meta-command is a finding', () => {
    expect(scanMigrationSql('-- nothing here\n\n', FILE)).toEqual([
      expect.objectContaining({ code: 'MIGRATION_FILE_EMPTY', file: FILE }),
    ]);
    expect(scanMigrationSql("INSERT INTO platform.t VALUES ('open", FILE)).toEqual([
      expect.objectContaining({ code: 'MIGRATION_SQL_UNTERMINATED', file: FILE }),
    ]);
    expect(scanMigrationSql('\\connect fixora\nCREATE TABLE platform.t (a int);', FILE)).toEqual([
      expect.objectContaining({ code: 'MIGRATION_STATEMENT_FORBIDDEN', file: FILE }),
    ]);
    for (const item of scanMigrationSql('\\connect fixora', FILE))
      expect(item.statement).toBeUndefined();
  });

  test('findings are frozen and never carry SQL beyond the leading words', () => {
    const findings = scanMigrationSql(
      "DELETE FROM platform.t WHERE secret = 'not-a-real-secret';",
      FILE,
    );
    expect(findings).toHaveLength(1);
    expect(Object.isFrozen(findings[0])).toBe(true);
    expect(JSON.stringify(findings)).not.toContain('not-a-real-secret');
    expect(JSON.stringify(findings)).not.toContain('WHERE');
  });
});
