import type { Database, QueryParam, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { PROPERTY_STATUSES, type PropertyAggregate } from '../../domain/aggregates/property.js';
import { PROVENANCE_ACTOR_TYPES } from '../../domain/value-objects/actor.js';
import { IDENTIFIER_TYPES, SUBJECT_TYPES } from '../../domain/value-objects/fact.js';
import {
  FACT_STATUSES,
  SOURCE_REFERENCE,
  SOURCE_TYPES,
} from '../../domain/value-objects/provenance.js';
import {
  appRejection,
  columnOf,
  connectTestDatabase,
  constraintOf,
  factInput,
  newId,
  populatedState,
  sqlstateOf,
} from './home.test-support.js';
import { propertyRepository as repository } from './property-repository.js';

/**
 * AC-03 and AC-05 against a real PostgreSQL (FIX-HOME-001 decisions D1, D2, D11, D12): the database
 * refuses a fact without each required provenance field and with an unknown source type, and a
 * recorded provenance row is never updated, deleted or truncated; a fact's assertion columns are
 * never updated while its status is. A `NOT NULL` refusal is asserted by SQLSTATE `23502` and the
 * column (PostgreSQL 16 names no constraint for it), a `CHECK` or foreign key by constraint name,
 * a guard trigger by SQLSTATE `P0001` or its named check violation.
 */

const REQUIRED_PROVENANCE_COLUMNS = [
  'source_type',
  'observed_at',
  'recorded_at',
  'status',
  'created_by_type',
  'created_by_id',
] as const;

describe('FIX-HOME-001 AC-03 and AC-05: provenance is required and immutable', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    inTx((tx) => tx.query(sql, params));

  /** A property saved with the AC-02 content, shared by the read-only and refusal cases. */
  let saved: PropertyAggregate | undefined;
  const property = (): PropertyAggregate => {
    if (saved === undefined) throw new Error('fixture not initialised');
    return saved;
  };

  /** A direct provenance insert of every column but `omit`, with `override` values. */
  const insertProvenance = (
    factId: string,
    omit?: string,
    override: Readonly<Record<string, QueryParam>> = {},
  ) => {
    const values: Record<string, QueryParam> = {
      fact_id: factId,
      property_id: property().property.id,
      source_type: 'USER_PROVIDED',
      observed_at: new Date(Date.now() - 3_600_000),
      recorded_at: new Date(),
      status: 'REPORTED',
      created_by_type: 'user',
      created_by_id: newId(),
      ...override,
    };
    const columns = Object.keys(values).filter((column) => column !== omit);
    const placeholders = columns.map((_, index) => `$${String(index + 1)}`);
    return run(
      `INSERT INTO home.fact_provenance (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`,
      columns.map((column) => values[column] ?? null),
    );
  };

  /** The quoted values of a CHECK constraint's definition, as PostgreSQL prints it. */
  const checkValues = async (constraint: string): Promise<string[]> => {
    const rows = await adm().rows<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_catalog.pg_constraint c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = 'home' AND c.conname = $1`,
      [constraint],
    );
    const def = rows[0]?.def ?? '';
    return [...def.matchAll(/'([A-Za-z_]+)'::text/g)].map((match) => match[1] ?? '');
  };

  const provenanceRow = (factId: string) =>
    adm().rows('SELECT * FROM home.fact_provenance WHERE fact_id = $1', [factId]);

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const created = await inTx((tx) => repository.createProperty(tx, { householdId: newId() }));
    saved = await inTx((tx) => repository.saveProperty(tx, populatedState(created).next));
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('the domain value sets equal the CHECK constraints of 0008 and 0013', async () => {
    expect(await checkValues('fact_provenance_source_type_check')).toEqual([...SOURCE_TYPES]);
    expect(await checkValues('fact_provenance_status_check')).toEqual([...FACT_STATUSES]);
    expect(await checkValues('facts_status_check')).toEqual([...FACT_STATUSES]);
    expect(await checkValues('properties_status_check')).toEqual([...PROPERTY_STATUSES]);
    expect(await checkValues('fact_provenance_created_by_type_check')).toEqual([
      ...PROVENANCE_ACTOR_TYPES,
    ]);
    expect(await checkValues('facts_subject_type_check')).toEqual([...SUBJECT_TYPES]);
    expect(await checkValues('equipment_identifiers_identifier_type_check')).toEqual([
      ...IDENTIFIER_TYPES,
    ]);
  });

  test('D11: the source-reference CHECK of 0008 is the domain pattern, a closed kind and a uuid', async () => {
    const rows = await adm().rows<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_catalog.pg_constraint c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = 'home' AND c.conname = 'fact_provenance_source_reference_check'`,
    );
    const pattern = /~ '([^']+)'::text/.exec(rows[0]?.def ?? '')?.[1];
    expect(pattern).toBe(SOURCE_REFERENCE.source);
  });

  test('AC-03: a valid provenance row is stored (control)', async () => {
    const factId = newId();
    await insertProvenance(factId);
    expect(await provenanceRow(factId)).toHaveLength(1);
  });

  test.each(REQUIRED_PROVENANCE_COLUMNS)(
    'AC-03: a provenance row without %s is refused by the database',
    async (column) => {
      const factId = newId();
      const error = await appRejection(insertProvenance(factId, column));
      expect(error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
      expect(sqlstateOf(error)).toBe('23502');
      expect(columnOf(error)).toBe(column);
      expect(await provenanceRow(factId)).toEqual([]);
    },
  );

  test('AC-03: a source type outside the nine Constitution section 8 values is refused', async () => {
    const factId = newId();
    const error = await appRejection(
      insertProvenance(factId, undefined, { source_type: 'HISTORICAL' }),
    );
    expect(error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(constraintOf(error)).toBe('fact_provenance_source_type_check');
    expect(await provenanceRow(factId)).toEqual([]);
  });

  test('AC-03: a fact without its provenance row is refused', async () => {
    const factId = newId();
    const error = await appRejection(
      run(
        `INSERT INTO home.facts (id, property_id, subject_type, attribute, value, status)
         VALUES ($1, $2, 'property', 'lot_size_sqft', '7200'::jsonb, 'REPORTED')`,
        [factId, property().property.id],
      ),
    );
    expect(constraintOf(error)).toBe('facts_id_property_id_fkey');
  });

  test('AC-03: through the repository a refused write is HOME_WRITE_REJECTED and nothing is committed', async () => {
    const current = await inTx((tx) => repository.loadProperty(tx, property().property.id));
    if (current === undefined) throw new Error('fixture');
    // FIX-HOME-003 D11: the repository refuses a machine-confirmed pair before any write ...
    const machineConfirmed = factInput({
      subject: { type: 'property' },
      attribute: 'square_feet',
      value: 2100,
      status: 'TECHNICIAN_CONFIRMED',
      provenance: { sourceType: 'AI_INFERRED', status: 'TECHNICIAN_CONFIRMED' },
    });
    const valid = factInput({ subject: { type: 'property' }, attribute: 'stories', value: 2 });
    const refused = await appRejection(
      inTx((tx) =>
        repository.saveProperty(tx, {
          ...current,
          facts: [...current.facts, valid, machineConfirmed],
        }),
      ),
    );
    expect(refused.code).toBe('HOME_FACT_SOURCE_INVALID');
    // ... so a write only the database refuses is a second current fact (facts_one_current_key)
    const duplicate = factInput({
      subject: { type: 'property' },
      attribute: 'roof_material',
      value: 'tile',
    });
    const error = await appRejection(
      inTx((tx) =>
        repository.saveProperty(tx, {
          ...current,
          facts: [...current.facts, valid, duplicate],
        }),
      ),
    );
    expect(error.code).toBe('HOME_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('facts_one_current_key');
    expect(await inTx((tx) => repository.loadProperty(tx, property().property.id))).toEqual(
      current,
    );
    expect(await provenanceRow(valid.id)).toEqual([]);
    expect(await provenanceRow(duplicate.id)).toEqual([]);
  });

  test('AC-05: a recorded provenance row refuses UPDATE and DELETE, and is unchanged', async () => {
    const [fact] = property().facts;
    if (fact === undefined) throw new Error('fixture');
    const before = await provenanceRow(fact.id);
    for (const sql of [
      "UPDATE home.fact_provenance SET status = 'SUPERSEDED' WHERE fact_id = $1",
      'UPDATE home.fact_provenance SET confidence = 0.1 WHERE fact_id = $1',
      'UPDATE home.fact_provenance SET recorded_at = recorded_at WHERE fact_id = $1',
      'DELETE FROM home.fact_provenance WHERE fact_id = $1',
    ]) {
      const error = await appRejection(run(sql, [fact.id]));
      expect(error.code, sql).toBe('DATABASE_STATEMENT_FAILED');
      expect(sqlstateOf(error), sql).toBe('P0001');
    }
    expect(await provenanceRow(fact.id)).toEqual(before);
  });

  test('AC-05: TRUNCATE of provenance is refused, alone (by its referencing tables) and with them (by the trigger)', async () => {
    const count = async () =>
      (await adm().rows<{ n: string }>('SELECT count(*)::text AS n FROM home.fact_provenance'))[0]
        ?.n;
    const before = await count();
    const alone = await appRejection(run('TRUNCATE home.fact_provenance'));
    expect(alone.code).toBe('DATABASE_STATEMENT_FAILED');
    // home.fact_disputes (FIX-HOME-003) references facts, so the whole chain is named
    const together = await appRejection(
      run(
        'TRUNCATE home.fact_provenance, home.facts, home.equipment_identifiers, home.fact_disputes',
      ),
    );
    expect(together.code).toBe('DATABASE_STATEMENT_FAILED');
    expect(sqlstateOf(together)).toBe('P0001');
    expect(await count()).toBe(before);
  });

  test('AC-05: identifiers and facts refuse DELETE; identifiers refuse UPDATE', async () => {
    const [identifier] = property().identifiers;
    const [fact] = property().facts;
    if (identifier === undefined || fact === undefined) throw new Error('fixture');
    for (const [sql, id] of [
      [
        "UPDATE home.equipment_identifiers SET value = 'SN-TAMPERED' WHERE fact_id = $1",
        identifier.factId,
      ],
      ['DELETE FROM home.equipment_identifiers WHERE fact_id = $1', identifier.factId],
      ['DELETE FROM home.facts WHERE id = $1', fact.id],
    ] as const) {
      const error = await appRejection(run(sql, [id]));
      expect(sqlstateOf(error), sql).toBe('P0001');
    }
    const stored = await inTx((tx) => repository.loadProperty(tx, property().property.id));
    expect(stored?.identifiers).toEqual(property().identifiers);
  });

  test('AC-05: an UPDATE of any fact assertion column is refused by home.facts_guard()', async () => {
    const propertyFact = property().facts.find((fact) => fact.attribute === 'roof_material');
    const systemFact = property().facts.find((fact) => fact.subject.type === 'system');
    if (propertyFact === undefined || systemFact === undefined) throw new Error('fixture');
    const other = await inTx((tx) => repository.createProperty(tx, { householdId: newId() }));
    const systemId = systemFact.subject.type === 'system' ? systemFact.subject.systemId : '';
    const cases: readonly [string, string, readonly QueryParam[]][] = [
      ['id', 'id = $2', [newId()]],
      ['property_id', 'property_id = $2', [other.property.id]],
      ['subject_type', "subject_type = 'system', system_id = $2", [systemId]],
      ['system_id', 'system_id = $2', [systemId]],
      ['equipment_id', 'equipment_id = $2', [newId()]],
      ['attribute', 'attribute = $2', ['roof_color']],
      ['value', 'value = to_jsonb($2::text)', ['slate']],
      ['created_at', "created_at = created_at - interval '1 day'", []],
    ];
    for (const [column, set, params] of cases) {
      const error = await appRejection(
        run(`UPDATE home.facts SET ${set} WHERE id = $1`, [propertyFact.id, ...params]),
      );
      expect(error.code, column).toBe('DATABASE_CONSTRAINT_VIOLATION');
      expect(constraintOf(error), column).toBe('facts_assertion_immutable_check');
    }
    const stored = await adm().rows('SELECT value, attribute FROM home.facts WHERE id = $1', [
      propertyFact.id,
    ]);
    expect(stored).toEqual([{ value: propertyFact.value, attribute: 'roof_material' }]);
  });

  test('AC-05: an UPDATE of a fact status (and updated_at) is allowed; its provenance row is untouched', async () => {
    const fact = property().facts.find((item) => item.attribute === 'has_basement');
    if (fact === undefined) throw new Error('fixture');
    const before = await provenanceRow(fact.id);
    // FIX-HOME-003 D6: a move to DISPUTED needs its dispute record, written in the same transaction
    const result = await inTx(async (tx) => {
      await tx.query(
        `INSERT INTO home.fact_disputes (fact_id, property_id, disputed_by_type, disputed_by_id,
           disputed_at) VALUES ($1, $2, 'user', $3, now())`,
        [fact.id, property().property.id, newId()],
      );
      return tx.query(
        "UPDATE home.facts SET status = 'DISPUTED', updated_at = now() WHERE id = $1",
        [fact.id],
      );
    });
    expect(result.rowCount).toBe(1);
    const stored = await adm().rows<{ status: string }>(
      'SELECT status FROM home.facts WHERE id = $1',
      [fact.id],
    );
    expect(stored).toEqual([{ status: 'DISPUTED' }]);
    expect(await provenanceRow(fact.id)).toEqual(before);
  });
});
