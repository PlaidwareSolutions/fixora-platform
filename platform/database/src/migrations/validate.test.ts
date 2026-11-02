import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { formatMigrationFinding } from './findings.js';
import { MIGRATION_OWNERS, declaredOwners } from './ownership.js';
import { validateMigrationSet } from './validate.js';

const created: string[] = [];
async function scratch(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fixora-data002-validate-'));
  created.push(dir);
  for (const [name, content] of Object.entries(files))
    await writeFile(join(dir, name), content, 'utf8');
  return dir;
}
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** The owner line every migration declares (FIX-ID-001 D2). */
const OWNER = '-- owner: platform\n';
const ok = (n: number) => `${OWNER}CREATE TABLE platform.t${String(n)} (id integer);\n`;

describe('validateMigrationSet (S-10, S-15)', () => {
  test('a contiguous, well-formed set passes with no finding', async () => {
    const set = await validateMigrationSet(
      await scratch({ '0001_a.sql': ok(1), '0002_b.sql': ok(2), '0003_c.sql': ok(3) }),
    );
    expect(set.ok).toBe(true);
    expect(set.findings).toEqual([]);
    expect(set.migrations.map((m) => m.version)).toEqual([1, 2, 3]);
    expect(Object.isFrozen(set)).toBe(true);
  });

  test('two files with one version are a duplicate; renumbering is demanded', async () => {
    const set = await validateMigrationSet(
      await scratch({ '0001_a.sql': ok(1), '0002_b.sql': ok(2), '0002_c.sql': ok(3) }),
    );
    expect(set.ok).toBe(false);
    expect(set.findings).toMatchObject([
      { code: 'MIGRATION_VERSION_DUPLICATE', file: '0002_c.sql' },
    ]);
    expect(set.findings[0]?.message).toContain('0002_b.sql');
  });

  test('a gap, a set not starting at 0001, and a 0000 version are reported once', async () => {
    const gap = await validateMigrationSet(
      await scratch({ '0001_a.sql': ok(1), '0003_c.sql': ok(3), '0005_e.sql': ok(5) }),
    );
    expect(gap.findings).toMatchObject([{ code: 'MIGRATION_VERSION_GAP', file: '0003_c.sql' }]);
    expect(gap.findings[0]?.message).toContain('expected version 0002 next');
    const late = await validateMigrationSet(await scratch({ '0002_b.sql': ok(2) }));
    expect(late.findings).toMatchObject([{ code: 'MIGRATION_VERSION_GAP', file: '0002_b.sql' }]);
    expect(late.findings[0]?.message).toContain('expected version 0001 next');
    const zero = await validateMigrationSet(
      await scratch({ '0000_z.sql': ok(0), '0001_a.sql': ok(1) }),
    );
    expect(zero.findings).toMatchObject([
      { code: 'MIGRATION_VERSION_GAP', file: '0000_z.sql', message: 'versions start at 0001' },
    ]);
  });

  test('SQL findings carry the file name and statement index alongside set findings', async () => {
    const set = await validateMigrationSet(
      await scratch({
        '0001_a.sql': `${OWNER}CREATE TABLE t (a int);\nDROP TABLE platform.t;\n`,
        '0002_b.sql': ok(2),
        'notes.txt': 'x',
      }),
    );
    expect(set.ok).toBe(false);
    expect(set.findings.map(formatMigrationFinding)).toEqual([
      expect.stringMatching(/^MIGRATION_FILE_NAME_INVALID \[notes\.txt\]: /),
      expect.stringMatching(/^MIGRATION_TARGET_UNQUALIFIED \[0001_a\.sql:1\]: /),
      expect.stringMatching(/^MIGRATION_STATEMENT_DESTRUCTIVE \[0001_a\.sql:2\]: /),
    ]);
  });

  test('an empty directory is a valid, empty set', async () => {
    const set = await validateMigrationSet(await scratch({}));
    expect(set.ok).toBe(true);
    expect(set.migrations).toEqual([]);
  });
});

/** One file owned by `owner`, holding `sql` after the header. */
const owned = (owner: string, sql: string) =>
  `-- 0001_x.sql (test)\n-- owner: ${owner}\n--\n${sql}\n`;
/** An asymmetric matcher for a message containing `text`, typed for the object literals below. */
const containing = (text: string): string => expect.stringContaining(text) as string;
const findingsOf = async (content: string) =>
  (await validateMigrationSet(await scratch({ '0001_x.sql': content }))).findings;

describe('the owner rule (FIX-ID-001 D2)', () => {
  test('owners are platform and the thirteen approved domain packages, each with its schema', () => {
    expect(MIGRATION_OWNERS.get('platform')).toBe('platform');
    expect(MIGRATION_OWNERS.get('customer-identity')).toBe('identity');
    expect(MIGRATION_OWNERS.get('home-intelligence')).toBe('home');
    expect(MIGRATION_OWNERS.get('trust-risk')).toBe('risk');
    expect(MIGRATION_OWNERS.size).toBe(14);
    expect(MIGRATION_OWNERS.has('platform/*')).toBe(false);
  });

  test('the owner is read from the leading comments only', () => {
    expect(declaredOwners('-- a\n\n-- owner: platform\nCREATE TABLE platform.t (a int);')).toEqual([
      'platform',
    ]);
    expect(declaredOwners('\r\n--owner:customer-identity  \r\nSELECT 1;')).toEqual([
      'customer-identity',
    ]);
    expect(declaredOwners('CREATE TABLE platform.t (a int);\n-- owner: platform\n')).toEqual([]);
    expect(declaredOwners('-- the owner of this file is platform\nSELECT 1;')).toEqual([]);
  });

  test('every bundled migration passes: 0001..0005 are platform files, 0006 and 0007 customer-identity files', async () => {
    const set = await validateMigrationSet();
    expect(set.findings).toEqual([]);
    const owners = set.migrations.map((m) => declaredOwners(m.content));
    expect(owners.slice(0, 7)).toEqual([
      ['platform'],
      ['platform'],
      ['platform'],
      ['platform'],
      ['platform'],
      ['customer-identity'],
      ['customer-identity'],
    ]);
  });

  test('a missing owner, an unknown owner and two owners are refused', async () => {
    expect(await findingsOf('CREATE TABLE platform.t (a int);\n')).toMatchObject([
      { code: 'MIGRATION_OWNER_MISSING', file: '0001_x.sql' },
    ]);
    expect(await findingsOf(owned('platform/*', 'CREATE TABLE platform.t (a int);'))).toMatchObject(
      [{ code: 'MIGRATION_OWNER_UNKNOWN', file: '0001_x.sql' }],
    );
    expect(await findingsOf(owned('identity', 'CREATE TABLE identity.t (a int);'))).toMatchObject([
      { code: 'MIGRATION_OWNER_UNKNOWN', message: containing('"identity"') },
    ]);
    expect(
      await findingsOf(
        `-- owner: platform\n-- owner: customer-identity\nCREATE TABLE platform.t (a int);\n`,
      ),
    ).toMatchObject([{ code: 'MIGRATION_OWNER_UNKNOWN', message: containing('more than one') }]);
  });

  test('a domain owner may create and change objects in its own schema, reference them and seed them', async () => {
    expect(
      await findingsOf(
        owned(
          'customer-identity',
          [
            'CREATE TABLE identity.a (id uuid PRIMARY KEY);',
            'CREATE TABLE "identity"."b" (id uuid PRIMARY KEY, a_id uuid REFERENCES identity.a (id));',
            'CREATE INDEX b_a_id_idx ON identity.b (a_id);',
            'CREATE FUNCTION identity.f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM home.x; RETURN NEW; END; $$;',
            'CREATE TRIGGER b_f BEFORE UPDATE OR DELETE ON identity.b FOR EACH ROW EXECUTE FUNCTION identity.f();',
            'INSERT INTO identity.a (id) VALUES (gen_random_uuid()) ON CONFLICT (id) DO NOTHING;',
            "COMMENT ON TABLE identity.a IS 'names home.x only inside a literal';",
          ].join('\n'),
        ),
      ),
    ).toEqual([]);
  });

  test("a target outside the owner's schema is MIGRATION_TARGET_FOREIGN_SCHEMA, for platform too", async () => {
    expect(
      await findingsOf(
        owned('home-intelligence', "INSERT INTO identity.roles (key) VALUES ('x');"),
      ),
    ).toMatchObject([
      {
        code: 'MIGRATION_TARGET_FOREIGN_SCHEMA',
        statement: 1,
        message: containing('"identity"'),
      },
    ]);
    for (const owner of ['trust-risk', 'home-intelligence']) {
      for (const table of ['roles', 'permissions', 'role_permissions']) {
        expect(
          (
            await findingsOf(
              owned(owner, `INSERT INTO identity.${table} (id) VALUES (gen_random_uuid());`),
            )
          ).map((f) => f.code),
        ).toEqual(['MIGRATION_TARGET_FOREIGN_SCHEMA']);
      }
    }
    expect(await findingsOf(owned('platform', 'CREATE TABLE identity.t (id uuid);'))).toMatchObject(
      [{ code: 'MIGRATION_TARGET_FOREIGN_SCHEMA' }],
    );
    expect(
      await findingsOf(
        owned('customer-identity', 'UPDATE platform.audit_events SET reason = NULL;'),
      ),
    ).toMatchObject([{ code: 'MIGRATION_TARGET_FOREIGN_SCHEMA' }]);
  });

  test('CREATE SCHEMA and COMMENT ON SCHEMA belong to the platform baseline', async () => {
    expect(await findingsOf(owned('platform', 'CREATE SCHEMA IF NOT EXISTS "identity";'))).toEqual(
      [],
    );
    expect(
      await findingsOf(owned('customer-identity', 'CREATE SCHEMA IF NOT EXISTS "identity";')),
    ).toMatchObject([{ code: 'MIGRATION_TARGET_FOREIGN_SCHEMA', statement: 1 }]);
    expect(
      await findingsOf(owned('customer-identity', "COMMENT ON SCHEMA identity IS 'x';")),
    ).toMatchObject([{ code: 'MIGRATION_TARGET_FOREIGN_SCHEMA', statement: 1 }]);
  });

  test.each([
    [
      'a foreign key to another domain',
      'CREATE TABLE identity.x (id uuid, property_id uuid REFERENCES home.properties (id));',
      'home',
    ],
    [
      'a constraint added to platform',
      'ALTER TABLE identity.x ADD CONSTRAINT x_fk FOREIGN KEY (id) REFERENCES platform.y (id);',
      'platform',
    ],
    [
      'a trigger calling a platform function',
      'CREATE TRIGGER x BEFORE UPDATE ON identity.consents FOR EACH ROW EXECUTE FUNCTION platform.audit_events_append_only();',
      'platform',
    ],
    [
      'an insert reading another domain',
      'INSERT INTO identity.t (id) SELECT id FROM home.t;',
      'home',
    ],
    [
      'a join',
      'CREATE VIEW identity.v AS SELECT a.id FROM identity.a a JOIN risk.b b ON b.id = a.id;',
      'risk',
    ],
    [
      'an update using another schema',
      'UPDATE identity.t SET x = 1 FROM commerce.u WHERE u.id = t.id;',
      'commerce',
    ],
    [
      'a type position',
      'ALTER TABLE identity.t ADD COLUMN s engagement.status_type;',
      'engagement',
    ],
    [
      'a quoted, spaced qualified name',
      'CREATE TABLE identity.x (id uuid REFERENCES "home" . "properties" (id));',
      'home',
    ],
  ])('%s is MIGRATION_FOREIGN_SCHEMA_REFERENCE', async (_name, sql, schema) => {
    expect(await findingsOf(owned('customer-identity', sql))).toMatchObject([
      {
        code: 'MIGRATION_FOREIGN_SCHEMA_REFERENCE',
        file: '0001_x.sql',
        statement: 1,
        message: containing(`"${schema}"`),
      },
    ]);
  });

  test('a platform owner naming a domain schema is refused as well, and each foreign schema is reported once per statement', async () => {
    expect(
      await findingsOf(
        owned(
          'platform',
          'CREATE TABLE platform.t (a uuid REFERENCES identity.users (id), b uuid REFERENCES identity.households (id), c uuid REFERENCES home.p (id));',
        ),
      ),
    ).toMatchObject([
      {
        code: 'MIGRATION_FOREIGN_SCHEMA_REFERENCE',
        message: containing('"identity"'),
      },
      { code: 'MIGRATION_FOREIGN_SCHEMA_REFERENCE', message: containing('"home"') },
    ]);
  });

  test('a finding never quotes SQL', async () => {
    const findings = await findingsOf(
      owned('customer-identity', 'INSERT INTO identity.t (id) SELECT id FROM home.secret_table;'),
    );
    expect(findings).toHaveLength(1);
    expect(JSON.stringify(findings)).not.toContain('secret_table');
  });
});
