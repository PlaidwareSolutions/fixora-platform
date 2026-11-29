import type { Database, QueryParam, QueryRow } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { isSourceType, initialStatuses } from '../../domain/value-objects/provenance.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  sqlstateOf,
} from './home.test-support.js';

/**
 * AC-01 and AC-08 against a real PostgreSQL (FIX-HOME-001 decisions D1 to D8): the home schema holds
 * the tables, functions, triggers and indexes of migration `0008`, every foreign key stays inside
 * home, no column can hold a person, and each named CHECK, unique and foreign-key constraint refuses
 * what it exists to refuse, naming itself on the error's cause, while a control insert with valid
 * values is stored. Rows are inserted directly, each case in its own transaction under fresh ids,
 * so a refusal rolls back only that case. Structure is read through `information_schema` and the
 * catalogue, which PostgreSQL 16 and 18 present alike. Since FIX-HOME-003 (D3 to D6, D11) it also
 * covers migration `0014`: `home.fact_disputes`, the initial-status, confirmation-actor and
 * one-current rules, and the named refusals of `home.facts_guard()` and `home.properties_guard()`.
 * A fact is created at the status its source asserts, on an attribute of its own unless a case
 * names one, so the one-current index never joins two cases.
 */

const HOME_TABLES = [
  'equipment',
  'equipment_categories',
  'equipment_identifiers',
  'fact_disputes',
  'fact_provenance',
  'facts',
  'properties',
  'property_addresses',
  'property_systems',
  'system_categories',
];

/**
 * The tables, and the objects on `properties`, that FIX-HOME-006's `0017` adds: its own suite
 * (`geography-schema.integration.test.ts`) covers them, so this FIX-HOME-001/003 suite leaves them out.
 */
const GEOGRAPHY_TABLES: ReadonlySet<string> = new Set([
  'communities',
  'markets',
  'service_region_coverage_versions',
  'service_region_postal_codes',
  'service_regions',
  'waitlist_entries',
  // FIX-HOME-007's `0046` (covered by `waitlist-deletion.integration.test.ts`)
  'waitlist_deletion_intents',
  // FIX-HOME-008's migration (covered by `projections/service-history.integration.test.ts`)
  'service_request_links',
  'service_history_entries',
  'service_history_findings',
  'installed_part_projections',
  'service_history_outcomes',
  // FIX-SVC-008's migration (covered by `projections/equipment-facts.integration.test.ts`)
  'part_equipment_fact_records',
  // FIX-HOME-009's migration (covered by `commands/warranty-maintenance.integration.test.ts`)
  'warranties',
  'maintenance_records',
]);
const GEOGRAPHY_PREFIXES = [...GEOGRAPHY_TABLES].map((table) => `${table}_`);
const GEOGRAPHY_ON_PROPERTIES: ReadonlySet<string> = new Set([
  'properties_market_id_fkey',
  'properties_market_id_idx',
]);
const isGeographyObject = (name: string): boolean =>
  GEOGRAPHY_ON_PROPERTIES.has(name) || GEOGRAPHY_PREFIXES.some((prefix) => name.startsWith(prefix));
const notGeography = <T extends { table_name: string }>(rows: readonly T[]): T[] =>
  rows.filter((row) => !GEOGRAPHY_TABLES.has(row.table_name));

interface ColumnRow extends QueryRow {
  readonly table_name: string;
  readonly column_name: string;
  readonly data_type: string;
  readonly is_nullable: 'YES' | 'NO';
  readonly column_default: string | null;
  readonly numeric_precision: number | null;
}

interface Statement {
  readonly sql: string;
  readonly params: readonly QueryParam[];
}

/** One constraint: steps whose last statement it refuses, and steps that are stored. */
interface ConstraintCase {
  readonly name: string;
  readonly constraint: string;
  readonly rejected: () => readonly Statement[];
  readonly control: () => readonly Statement[];
}

const stmt = (sql: string, ...params: QueryParam[]): Statement => ({ sql, params });

describe('FIX-HOME-001 AC-01 and AC-08: the home schema against a real PostgreSQL', () => {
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
  /** Two properties, each with a system, an equipment item and one fact, created once. */
  const a = { property: newId(), system: newId(), equipment: newId(), fact: newId() };
  const b = { property: newId(), system: newId(), equipment: newId(), fact: newId() };
  const userActor = newId();

  // statement builders over the D6 columns -------------------------------------------------------

  const property = (id: string, status = 'DRAFT', version = 1): Statement =>
    stmt(
      'INSERT INTO home.properties (id, household_id, status, version) VALUES ($1, $2, $3, $4)',
      id,
      newId(),
      status,
      version,
    );

  interface AddressFields {
    readonly line1: string;
    readonly line2: string | null;
    readonly city: string;
    readonly region_code: string;
    readonly postal_code: string;
    readonly country_code: string;
  }

  /** An address on a fresh property; each field overridable. */
  const address = (fields: Partial<AddressFields> = {}): Statement[] => {
    const id = newId();
    const value: AddressFields = {
      line1: '100 Example Street',
      line2: null,
      city: 'Houston',
      region_code: 'TX',
      postal_code: '77001',
      country_code: 'US',
      ...fields,
    };
    return [
      property(id),
      stmt(
        'INSERT INTO home.property_addresses (property_id, line1, line2, city, region_code, postal_code, country_code) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        id,
        value.line1,
        value.line2,
        value.city,
        value.region_code,
        value.postal_code,
        value.country_code,
      ),
    ];
  };

  const system = (propertyId: string, categoryKey = 'heating_cooling', id = newId()): Statement =>
    stmt(
      'INSERT INTO home.property_systems (id, property_id, category_key) VALUES ($1, $2, $3)',
      id,
      propertyId,
      categoryKey,
    );

  const equipment = (
    propertyId: string,
    systemId: string,
    categoryKey = 'furnace',
    id = newId(),
  ): Statement =>
    stmt(
      'INSERT INTO home.equipment (id, property_id, system_id, category_key) VALUES ($1, $2, $3, $4)',
      id,
      propertyId,
      systemId,
      categoryKey,
    );

  interface ProvenanceFields {
    readonly source_type?: string;
    readonly source_reference?: string | null;
    readonly confidence?: string | null;
    readonly status?: string;
    readonly created_by_type?: string;
    readonly supersedes_fact_id?: string | null;
  }

  /** The status a source asserts by default (FIX-HOME-003 D4); an unknown source gets REPORTED. */
  const assertedBy = (sourceType: string): string =>
    (isSourceType(sourceType) ? initialStatuses(sourceType)[0] : undefined) ?? 'REPORTED';

  const provenance = (factId: string, propertyId: string, fields: ProvenanceFields = {}) => {
    const sourceType = fields.source_type ?? 'USER_PROVIDED';
    const value = {
      source_type: sourceType,
      source_reference: null,
      confidence: null,
      status: assertedBy(sourceType),
      created_by_type: 'user',
      supersedes_fact_id: null,
      ...fields,
    };
    return stmt(
      `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, source_reference,
         observed_at, recorded_at, confidence, status, created_by_type, created_by_id,
         supersedes_fact_id)
       VALUES ($1, $2, $3, $4, now() - interval '1 day', now(), $5, $6, $7, $8, $9)`,
      factId,
      propertyId,
      value.source_type,
      value.source_reference,
      value.confidence,
      value.status,
      value.created_by_type,
      userActor,
      value.supersedes_fact_id,
    );
  };

  interface FactFields {
    readonly subject_type?: string;
    readonly system_id?: string | null;
    readonly equipment_id?: string | null;
    readonly attribute?: string;
    /** JSON text, or null. */
    readonly value?: string | null;
    readonly status?: string;
  }

  /** A fresh attribute key, so no two cases meet in `facts_one_current_key`. */
  const probe = () => `probe_${newId().slice(0, 8)}`;

  const fact = (id: string, propertyId: string, fields: FactFields = {}): Statement => {
    const value = {
      subject_type: 'property',
      system_id: null,
      equipment_id: null,
      attribute: probe(),
      value: '1998',
      status: 'REPORTED',
      ...fields,
    };
    return stmt(
      `INSERT INTO home.facts (id, property_id, subject_type, system_id, equipment_id, attribute,
         value, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      id,
      propertyId,
      value.subject_type,
      value.system_id,
      value.equipment_id,
      value.attribute,
      value.value,
      value.status,
    );
  };

  /** Provenance then fact under `id`; the fact's status is the asserted one unless given. */
  const factRows = (
    id: string,
    fields: FactFields = {},
    provenanceFields: ProvenanceFields = {},
    propertyId = a.property,
  ): Statement[] => {
    const asserted =
      provenanceFields.status ?? assertedBy(provenanceFields.source_type ?? 'USER_PROVIDED');
    return [
      provenance(id, propertyId, provenanceFields),
      fact(id, propertyId, { status: asserted, ...fields }),
    ];
  };

  /** Provenance then fact, under one fresh id, on property `a` unless the fields say otherwise. */
  const factWithProvenance = (
    fields: FactFields = {},
    provenanceFields: ProvenanceFields = {},
    propertyId = a.property,
  ): Statement[] => factRows(newId(), fields, provenanceFields, propertyId);

  const setStatus = (id: string, status: string): Statement =>
    stmt('UPDATE home.facts SET status = $2, updated_at = now() WHERE id = $1', id, status);

  const dispute = (
    factId: string,
    propertyId = a.property,
    fields: { by_type?: string; reason_code?: string | null } = {},
  ): Statement =>
    stmt(
      `INSERT INTO home.fact_disputes (fact_id, property_id, disputed_by_type, disputed_by_id,
         disputed_at, reason_code) VALUES ($1, $2, $3, $4, now() - interval '1 hour', $5)`,
      factId,
      propertyId,
      fields.by_type ?? 'user',
      userActor,
      fields.reason_code ?? null,
    );

  /**
   * A stored fact superseded in place, then its successor of the same subject and attribute naming
   * it (FIX-HOME-003 D4, D11); each side's provenance and fact fields overridable.
   */
  const supersession = (
    owner = a,
    sides: {
      readonly predecessor?: ProvenanceFields;
      readonly successor?: ProvenanceFields;
      readonly successorFact?: FactFields;
      readonly supersede?: boolean;
    } = {},
  ): Statement[] => {
    const attribute = probe();
    const first = newId();
    return [
      ...factRows(first, { attribute }, sides.predecessor, owner.property),
      ...(sides.supersede === false ? [] : [setStatus(first, 'SUPERSEDED')]),
      ...factRows(
        newId(),
        { attribute, ...sides.successorFact },
        { supersedes_fact_id: first, ...sides.successor },
        owner.property,
      ),
    ];
  };

  /** A stored fact on property `a` (a fresh attribute), then `then(id, attribute)`. */
  const storedThen = (
    then: (id: string, attribute: string) => readonly Statement[],
  ): Statement[] => {
    const id = newId();
    const attribute = probe();
    return [...factRows(id, { attribute }), ...then(id, attribute)];
  };

  /** A successor of `id` on property `a`: same attribute, naming it (FIX-HOME-003 D11). */
  const successorOf = (
    id: string,
    attribute: string,
    provenanceFields: ProvenanceFields = {},
  ): Statement[] =>
    factRows(newId(), { attribute }, { supersedes_fact_id: id, ...provenanceFields });

  /** A dispute row, then the move to DISPUTED it records (FIX-HOME-003 D6). */
  const disputed = (
    id: string,
    fields: { by_type?: string; reason_code?: string | null } = {},
  ): Statement[] => [dispute(id, a.property, fields), setStatus(id, 'DISPUTED')];

  /**
   * An identifier fact on a fresh item of `owner`'s system (one current serial per item), then its
   * identifier row (fields overridable).
   */
  const identifier = (
    fields: { type?: string; value?: string; equipmentId?: string } = {},
    owner = a,
  ): Statement[] => {
    const id = newId();
    const item = newId();
    return [
      equipment(owner.property, owner.system, 'furnace', item),
      provenance(id, owner.property),
      fact(id, owner.property, {
        subject_type: 'equipment',
        equipment_id: item,
        attribute: 'identifier.serial',
        value: null,
      }),
      stmt(
        'INSERT INTO home.equipment_identifiers (fact_id, property_id, equipment_id, identifier_type, value) VALUES ($1, $2, $3, $4, $5)',
        id,
        owner.property,
        fields.equipmentId ?? item,
        fields.type ?? 'serial',
        fields.value ?? 'SN-0001-TEST',
      ),
    ];
  };

  const runAll = (steps: readonly Statement[]) =>
    db().transaction(async (tx) => {
      let rowCount = 0;
      for (const step of steps) rowCount = (await tx.query(step.sql, step.params)).rowCount;
      return rowCount;
    });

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
    for (const owner of [a, b]) {
      await runAll([
        property(owner.property),
        system(owner.property, 'heating_cooling', owner.system),
        equipment(owner.property, owner.system, 'furnace', owner.equipment),
        provenance(owner.fact, owner.property),
        fact(owner.fact, owner.property, { attribute: 'year_built' }),
      ]);
    }
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  // AC-01 -----------------------------------------------------------------------------------------

  test('AC-01: the home schema holds exactly the FIX-HOME-001 tables, each classified', async () => {
    const rows = await adm().rows<{ table_name: string; comment: string | null }>(
      `SELECT c.relname AS table_name, obj_description(c.oid, 'pg_class') AS comment
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'home' AND c.relkind = 'r' ORDER BY c.relname`,
    );
    expect(notGeography(rows).map((row) => row.table_name)).toEqual(HOME_TABLES);
    for (const row of notGeography(rows)) {
      const internal = row.table_name.endsWith('_categories');
      expect(row.comment, row.table_name).toMatch(internal ? /^INTERNAL\. / : /^CONFIDENTIAL\. /);
    }
  });

  test('AC-01: the functions and triggers are home objects; every index sits on a home table', async () => {
    const functions = await adm().rows<{ signature: string }>(
      `SELECT p.oid::regprocedure::text AS signature FROM pg_catalog.pg_proc p
       JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'home'
       ORDER BY 1`,
    );
    expect(functions.map((row) => row.signature)).toEqual([
      'home.fact_disputes_status_check()',
      'home.facts_guard()',
      'home.facts_superseded_successor_check()',
      'home.properties_guard()',
      'home.reject_append_only_change()',
      'home.waitlist_deletion_intents_guard()', // FIX-HOME-007, `0046`
    ]);
    const triggers = await adm().rows<{ table_name: string; trigger: string; fn: string }>(
      `SELECT c.relname AS table_name, t.tgname AS trigger, t.tgfoid::regprocedure::text AS fn
       FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'home' AND NOT t.tgisinternal ORDER BY 1, 2`,
    );
    expect(notGeography(triggers)).toEqual([
      {
        table_name: 'equipment_identifiers',
        trigger: 'equipment_identifiers_reject_truncate',
        fn: 'home.reject_append_only_change()',
      },
      {
        table_name: 'equipment_identifiers',
        trigger: 'equipment_identifiers_reject_update_delete',
        fn: 'home.reject_append_only_change()',
      },
      {
        table_name: 'fact_disputes',
        trigger: 'fact_disputes_fact_status_check',
        fn: 'home.fact_disputes_status_check()',
      },
      {
        table_name: 'fact_disputes',
        trigger: 'fact_disputes_fact_status_guard',
        fn: 'home.fact_disputes_status_check()',
      },
      {
        table_name: 'fact_disputes',
        trigger: 'fact_disputes_reject_truncate',
        fn: 'home.reject_append_only_change()',
      },
      {
        table_name: 'fact_disputes',
        trigger: 'fact_disputes_reject_update_delete',
        fn: 'home.reject_append_only_change()',
      },
      {
        table_name: 'fact_provenance',
        trigger: 'fact_provenance_reject_truncate',
        fn: 'home.reject_append_only_change()',
      },
      {
        table_name: 'fact_provenance',
        trigger: 'fact_provenance_reject_update_delete',
        fn: 'home.reject_append_only_change()',
      },
      { table_name: 'facts', trigger: 'facts_guard', fn: 'home.facts_guard()' },
      {
        table_name: 'facts',
        trigger: 'facts_reject_delete',
        fn: 'home.reject_append_only_change()',
      },
      {
        table_name: 'facts',
        trigger: 'facts_reject_truncate',
        fn: 'home.reject_append_only_change()',
      },
      {
        table_name: 'facts',
        trigger: 'facts_superseded_successor_check',
        fn: 'home.facts_superseded_successor_check()',
      },
      { table_name: 'properties', trigger: 'properties_guard', fn: 'home.properties_guard()' },
    ]);
    const indexes = await adm().rows<{ index_name: string; partial: boolean }>(
      `SELECT ic.relname AS index_name, i.indpred IS NOT NULL AS partial
       FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_catalog.pg_class tc ON tc.oid = i.indrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = tc.relnamespace
       WHERE n.nspname = 'home' AND ic.relnamespace = tc.relnamespace
         AND NOT i.indisprimary AND NOT i.indisunique ORDER BY 1`,
    );
    // the D6 indexes, each serving one named query
    expect(indexes.filter((row) => !isGeographyObject(row.index_name))).toEqual([
      { index_name: 'equipment_identifiers_equipment_id_idx', partial: false },
      { index_name: 'equipment_property_id_idx', partial: false },
      { index_name: 'fact_provenance_supersedes_fact_id_idx', partial: true },
      { index_name: 'facts_property_id_idx', partial: false },
      { index_name: 'properties_household_id_idx', partial: false },
      { index_name: 'property_systems_property_id_idx', partial: false },
    ]);
  });

  test('FIX-HOME-003 D5: facts_one_current_key is a unique partial index over the subject and attribute, nulls not distinct', async () => {
    const rows = await adm().rows<{ indexdef: string }>(
      "SELECT indexdef FROM pg_catalog.pg_indexes WHERE schemaname = 'home' AND indexname = 'facts_one_current_key'",
    );
    expect(rows).toHaveLength(1);
    const def = rows[0]?.indexdef ?? '';
    expect(def).toMatch(/^CREATE UNIQUE INDEX facts_one_current_key ON home\.facts USING btree/);
    expect(def).toContain('(property_id, subject_type, system_id, equipment_id, attribute)');
    expect(def).toContain('NULLS NOT DISTINCT');
    expect(def).toMatch(/WHERE \(status <> 'SUPERSEDED'::text\)$/);
    expect(
      await adm().rows(
        "SELECT 1 FROM pg_catalog.pg_indexes WHERE schemaname = 'home' AND indexname = 'facts_current_subject_attribute_idx'",
      ),
    ).toEqual([]);
  });

  test('FIX-HOME-003 D6: a dispute row refuses UPDATE, DELETE and TRUNCATE', async () => {
    const id = newId();
    await runAll([...factRows(id), dispute(id), setStatus(id, 'DISPUTED')]);
    for (const sql of [
      "UPDATE home.fact_disputes SET reason_code = 'other' WHERE fact_id = $1",
      'DELETE FROM home.fact_disputes WHERE fact_id = $1',
    ]) {
      const error = await appRejection(runAll([stmt(sql, id)]));
      expect(sqlstateOf(error), sql).toBe('P0001');
    }
    const truncate = await appRejection(runAll([stmt('TRUNCATE home.fact_disputes')]));
    expect(sqlstateOf(truncate)).toBe('P0001');
    expect(
      await adm().rows('SELECT reason_code FROM home.fact_disputes WHERE fact_id = $1', [id]),
    ).toEqual([{ reason_code: null }]);
  });

  test('AC-01: no foreign key leaves home, and none from another schema enters it', async () => {
    const references = await adm().rows<{
      name: string;
      child_schema: string;
      parent_schema: string;
    }>(
      `SELECT c.conname AS name, cn.nspname AS child_schema, pn.nspname AS parent_schema
       FROM pg_catalog.pg_constraint c
       JOIN pg_catalog.pg_class cc ON cc.oid = c.conrelid
       JOIN pg_catalog.pg_namespace cn ON cn.oid = cc.relnamespace
       JOIN pg_catalog.pg_class pc ON pc.oid = c.confrelid
       JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
       WHERE c.contype = 'f' AND (cn.nspname = 'home' OR pn.nspname = 'home') ORDER BY 1`,
    );
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) {
      expect(reference, reference.name).toMatchObject({
        child_schema: 'home',
        parent_schema: 'home',
      });
    }
    // the only reference a table makes to itself is the supersession chain, so no two tables
    // reference each other and tearDown can drop them one by one (D1)
    const cycles = await adm().rows(
      `SELECT a.conname FROM pg_catalog.pg_constraint a JOIN pg_catalog.pg_constraint b
         ON a.conrelid = b.confrelid AND a.confrelid = b.conrelid AND a.conrelid <> a.confrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = a.connamespace
       WHERE a.contype = 'f' AND b.contype = 'f' AND n.nspname = 'home'`,
    );
    expect(cycles).toEqual([]);
  });

  test('AC-01: provenance fields have no default; confidence is unrounded numeric; only the property is versioned', async () => {
    const rows = notGeography(
      await adm().rows<ColumnRow>(
        `SELECT table_name, column_name, data_type, is_nullable, column_default, numeric_precision
       FROM information_schema.columns WHERE table_schema = 'home' ORDER BY table_name, column_name`,
      ),
    );
    const column = (table: string, name: string) =>
      rows.find((row) => row.table_name === table && row.column_name === name);
    for (const name of [
      'source_type',
      'observed_at',
      'recorded_at',
      'status',
      'created_by_type',
      'created_by_id',
    ]) {
      expect(column('fact_provenance', name), name).toMatchObject({
        is_nullable: 'NO',
        column_default: null,
      });
    }
    expect(column('fact_provenance', 'created_by_id')).toMatchObject({ data_type: 'uuid' });
    expect(column('fact_provenance', 'confidence')).toMatchObject({
      data_type: 'numeric',
      is_nullable: 'YES',
      numeric_precision: null,
    });
    expect(column('fact_provenance', 'supersedes_fact_id')).toMatchObject({ is_nullable: 'YES' });
    expect(column('facts', 'status')).toMatchObject({ is_nullable: 'NO', column_default: null });
    expect(column('facts', 'value')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
    expect(column('properties', 'status')).toMatchObject({
      is_nullable: 'NO',
      column_default: null,
    });
    expect(column('properties', 'household_id')).toMatchObject({
      data_type: 'uuid',
      is_nullable: 'YES',
    });
    expect(
      rows.filter((row) => row.column_name === 'version').map((row) => row.table_name),
    ).toEqual(['properties']);
    expect(
      rows.filter((row) => row.table_name === 'property_addresses').map((row) => row.column_name),
    ).toEqual([
      'city',
      'country_code',
      'created_at',
      'line1',
      'line2',
      'postal_code',
      'property_id',
      'region_code',
      'updated_at',
    ]);
  });

  // AC-08 -----------------------------------------------------------------------------------------

  test('AC-08: no home column can hold a name, e-mail, phone or provider subject', async () => {
    const rows = notGeography(
      await adm().rows<{ table_name: string; column_name: string }>(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'home'",
      ),
    );
    expect(rows.length).toBeGreaterThan(0);
    const person = [
      /^(first_|last_|full_|display_)?name$/,
      /email/,
      /e_mail/,
      /phone/,
      /^subject$/,
      /provider_subject/,
      /^provider_/,
    ];
    for (const { table_name, column_name } of rows) {
      for (const pattern of person) {
        expect(column_name, `${table_name}.${column_name}`).not.toMatch(pattern);
      }
    }
    // the subject discriminator of a fact is not a person
    expect(rows).toContainEqual({ table_name: 'facts', column_name: 'subject_type' });
  });

  test('AC-08: facts and provenance hang off the house: no household or user column; the actor id is the only person reference', async () => {
    const rows = await adm().rows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'home'
         AND table_name IN ('facts', 'fact_provenance', 'equipment_identifiers', 'fact_disputes')
       ORDER BY table_name COLLATE "C", column_name COLLATE "C"`,
    );
    const personal = rows.filter(({ column_name }) =>
      /household|user|owner|member|customer|account/.test(column_name),
    );
    expect(personal).toEqual([]);
    const actors = rows.filter(({ column_name }) => /^(created|disputed)_by_/.test(column_name));
    expect(actors).toEqual([
      { table_name: 'fact_disputes', column_name: 'disputed_by_id' },
      { table_name: 'fact_disputes', column_name: 'disputed_by_type' },
      { table_name: 'fact_provenance', column_name: 'created_by_id' },
      { table_name: 'fact_provenance', column_name: 'created_by_type' },
    ]);
    // the household reference sits on the property alone
    expect(
      await adm().rows(
        "SELECT table_name FROM information_schema.columns WHERE table_schema = 'home' AND column_name LIKE '%household%' ORDER BY 1",
      ),
    ).toEqual([{ table_name: 'properties' }]);
  });

  // Constraints -----------------------------------------------------------------------------------

  const long = (length: number) => 'x'.repeat(length);
  const control = String.fromCharCode(7);

  const CASES: readonly ConstraintCase[] = [
    // properties
    {
      name: 'properties.status (DRAFT, ACTIVE, ARCHIVED)',
      constraint: 'properties_status_check',
      rejected: () => [property(newId(), 'DELETED')],
      control: () => [property(newId(), 'ARCHIVED')],
    },
    {
      name: 'properties.id (one row per id)',
      constraint: 'properties_pkey',
      rejected: () => [property(a.property)],
      control: () => [property(newId())],
    },
    {
      name: 'properties.version (at least 1)',
      constraint: 'properties_version_check',
      rejected: () => [property(newId(), 'DRAFT', 0)],
      control: () => [property(newId(), 'DRAFT', 1)],
    },
    // property_addresses (D3)
    {
      name: 'property_addresses.line1 (not blank)',
      constraint: 'property_addresses_line1_check',
      rejected: () => address({ line1: '   ' }),
      control: () => address({ line1: '1 Main St' }),
    },
    {
      name: 'property_addresses.line1 (at most 200 characters)',
      constraint: 'property_addresses_line1_check',
      rejected: () => address({ line1: long(201) }),
      control: () => address({ line1: long(200) }),
    },
    {
      name: 'property_addresses.line2 (no control character)',
      constraint: 'property_addresses_line2_check',
      rejected: () => address({ line2: `Apt 2${control}` }),
      control: () => address({ line2: 'Apt 2' }),
    },
    {
      name: 'property_addresses.city (not blank)',
      constraint: 'property_addresses_city_check',
      rejected: () => address({ city: '' }),
      control: () => address({ city: 'Sugar Land' }),
    },
    {
      name: 'property_addresses.region_code (ISO 3166-2 suffix)',
      constraint: 'property_addresses_region_code_check',
      rejected: () => address({ region_code: 'Texas' }),
      control: () => address({ region_code: 'TX' }),
    },
    {
      name: 'property_addresses.postal_code (letters, digits, space, hyphen; at most 16)',
      constraint: 'property_addresses_postal_code_check',
      rejected: () => address({ country_code: 'CA', postal_code: 'K1A_0B1' }),
      control: () => address({ country_code: 'CA', postal_code: 'K1A 0B1' }),
    },
    {
      name: 'property_addresses.postal_code (ZIP or ZIP+4 for US)',
      constraint: 'property_addresses_postal_code_us_check',
      rejected: () => address({ country_code: 'US', postal_code: '7700' }),
      control: () => address({ country_code: 'US', postal_code: '77001-1234' }),
    },
    {
      name: 'property_addresses.country_code (ISO 3166-1 alpha-2)',
      constraint: 'property_addresses_country_code_check',
      rejected: () => address({ country_code: 'USA' }),
      control: () => address({ country_code: 'MX', region_code: 'NLE', postal_code: '64000' }),
    },
    {
      name: 'property_addresses.property_id (one current address per property)',
      constraint: 'property_addresses_pkey',
      rejected: () => {
        const [owner, first] = address();
        if (owner === undefined || first === undefined) throw new Error('no address fixture');
        return [owner, first, first];
      },
      control: () => address(),
    },
    {
      name: 'property_addresses.property_id (an existing property)',
      constraint: 'property_addresses_property_id_fkey',
      rejected: () => address().slice(1),
      control: () => address(),
    },
    // categories (D4)
    {
      name: 'system_categories.key (key grammar)',
      constraint: 'system_categories_key_check',
      rejected: () => [stmt('INSERT INTO home.system_categories (key) VALUES ($1)', 'Pool Care')],
      control: () => [
        stmt(
          'INSERT INTO home.system_categories (key) VALUES ($1)',
          `fixture_${newId().slice(0, 8).replace(/-/g, '')}`,
        ),
      ],
    },
    {
      name: 'equipment_categories.key (key grammar)',
      constraint: 'equipment_categories_key_check',
      rejected: () => [
        stmt(
          'INSERT INTO home.equipment_categories (key, system_category_key) VALUES ($1, $2)',
          'Boiler-1',
          'heating_cooling',
        ),
      ],
      control: () => [
        stmt(
          'INSERT INTO home.equipment_categories (key, system_category_key) VALUES ($1, $2)',
          `fixture_${newId().slice(0, 8).replace(/-/g, '')}`,
          'heating_cooling',
        ),
      ],
    },
    {
      name: 'equipment_categories.system_category_key (a seeded system category)',
      constraint: 'equipment_categories_system_category_key_fkey',
      rejected: () => [
        stmt(
          'INSERT INTO home.equipment_categories (key, system_category_key) VALUES ($1, $2)',
          `fixture_${newId().slice(0, 8).replace(/-/g, '')}`,
          'pool',
        ),
      ],
      control: () => [
        stmt(
          'INSERT INTO home.equipment_categories (key, system_category_key) VALUES ($1, $2)',
          `fixture_${newId().slice(0, 8).replace(/-/g, '')}`,
          'plumbing',
        ),
      ],
    },
    // systems and equipment (D6)
    {
      name: 'property_systems.category_key (a seeded system category)',
      constraint: 'property_systems_category_key_fkey',
      rejected: () => [system(a.property, 'hvac')],
      control: () => [system(a.property, 'water_heating')],
    },
    {
      name: 'property_systems.property_id (an existing property)',
      constraint: 'property_systems_property_id_fkey',
      rejected: () => [system(newId())],
      control: () => [system(b.property)],
    },
    {
      name: 'equipment.category_key (a seeded equipment category)',
      constraint: 'equipment_category_key_fkey',
      rejected: () => [equipment(a.property, a.system, 'boiler')],
      control: () => [equipment(a.property, a.system, 'thermostat')],
    },
    {
      name: 'equipment (system_id, property_id) (a system of the same property)',
      constraint: 'equipment_system_id_property_id_fkey',
      rejected: () => [equipment(a.property, b.system)],
      control: () => [equipment(b.property, b.system)],
    },
    // fact_provenance (D1, D5, D11)
    {
      name: 'fact_provenance.source_type (the nine Constitution section 8 sources)',
      constraint: 'fact_provenance_source_type_check',
      rejected: () => factWithProvenance({}, { source_type: 'GUESSED' }),
      control: () => factWithProvenance({}, { source_type: 'MANUFACTURER_DATA' }),
    },
    {
      name: 'fact_provenance.source_reference (an identifier, never free text)',
      constraint: 'fact_provenance_source_reference_check',
      rejected: () => factWithProvenance({}, { source_reference: 'Jane Doe, 12 Main St' }),
      control: () => factWithProvenance({}, { source_reference: `document:${newId()}` }),
    },
    {
      name: 'fact_provenance.source_reference (tel: a phone number is not an internal reference)',
      constraint: 'fact_provenance_source_reference_check',
      rejected: () => factWithProvenance({}, { source_reference: 'tel:7135551234' }),
      control: () => factWithProvenance({}, { source_reference: `template:${newId()}` }),
    },
    {
      name: 'fact_provenance.source_reference (oidc: a provider subject is not an internal reference)',
      constraint: 'fact_provenance_source_reference_check',
      rejected: () =>
        factWithProvenance({}, { source_reference: 'oidc:google/112233445566778899' }),
      control: () => factWithProvenance({}, { source_reference: `document:${newId()}` }),
    },
    {
      name: 'fact_provenance.source_reference (contact: a dotted name is not an internal reference)',
      constraint: 'fact_provenance_source_reference_check',
      rejected: () => factWithProvenance({}, { source_reference: 'contact:jane.doe' }),
      control: () => factWithProvenance({}, { source_reference: `template:${newId()}` }),
    },
    {
      name: 'fact_provenance.source_reference (document: an internal kind takes one uuid only)',
      constraint: 'fact_provenance_source_reference_check',
      rejected: () =>
        factWithProvenance({}, { source_reference: `document:${newId()}/7135551234` }),
      control: () => factWithProvenance({}, { source_reference: `document:${newId()}` }),
    },
    {
      name: 'fact_provenance.confidence (0 to 1)',
      constraint: 'fact_provenance_confidence_check',
      rejected: () => factWithProvenance({}, { confidence: '1.5' }),
      control: () => factWithProvenance({}, { confidence: '0.123456789' }),
    },
    {
      name: 'fact_provenance.confidence (NaN is not a confidence)',
      constraint: 'fact_provenance_confidence_check',
      rejected: () => factWithProvenance({}, { confidence: 'NaN' }),
      control: () => factWithProvenance({}, { confidence: '0' }),
    },
    {
      name: 'fact_provenance.status (the seven fact statuses)',
      constraint: 'fact_provenance_status_check',
      rejected: () => factWithProvenance({}, { status: 'CONFIRMED' }),
      control: () =>
        factWithProvenance({}, { source_type: 'AI_INFERRED', status: 'EXPECTED_TEMPLATE' }),
    },
    {
      name: 'fact_provenance.status (REPORTED, a user statement, FIX-HOME-003 D3)',
      constraint: 'fact_provenance_initial_status_check',
      rejected: () => factWithProvenance({}, { status: 'INFERRED' }),
      control: () => factWithProvenance({}, { status: 'REPORTED' }),
    },
    {
      name: 'fact_provenance initial status (a builder template asserts EXPECTED_TEMPLATE only)',
      constraint: 'fact_provenance_initial_status_check',
      rejected: () =>
        factWithProvenance({}, { source_type: 'BUILDER_TEMPLATE', status: 'INFERRED' }),
      control: () =>
        factWithProvenance({}, { source_type: 'BUILDER_TEMPLATE', status: 'EXPECTED_TEMPLATE' }),
    },
    {
      name: 'fact_provenance initial status (never DISPUTED or SUPERSEDED)',
      constraint: 'fact_provenance_initial_status_check',
      rejected: () => factWithProvenance({}, { source_type: 'AI_INFERRED', status: 'SUPERSEDED' }),
      control: () => factWithProvenance({}, { source_type: 'AI_INFERRED', status: 'INFERRED' }),
    },
    {
      name: 'fact_provenance initial status (a review asserts its own status only)',
      constraint: 'fact_provenance_initial_status_check',
      rejected: () =>
        factWithProvenance({}, { source_type: 'HUMAN_REVIEWED', status: 'TECHNICIAN_CONFIRMED' }),
      control: () =>
        factWithProvenance({}, { source_type: 'HUMAN_REVIEWED', status: 'HUMAN_REVIEWED' }),
    },
    {
      name: 'fact_provenance confirmed status (only from a user actor, FIX-HOME-003 D4)',
      constraint: 'fact_provenance_confirmed_actor_check',
      rejected: () =>
        factWithProvenance({}, { source_type: 'TECHNICIAN_CONFIRMED', created_by_type: 'system' }),
      control: () =>
        factWithProvenance({}, { source_type: 'TECHNICIAN_CONFIRMED', created_by_type: 'user' }),
    },
    {
      name: 'fact_provenance.created_by_type (user or system)',
      constraint: 'fact_provenance_created_by_type_check',
      rejected: () => factWithProvenance({}, { created_by_type: 'anonymous' }),
      control: () => factWithProvenance({}, { created_by_type: 'system' }),
    },
    {
      name: 'fact_provenance confirmed status (never from a machine or third-party source)',
      constraint: 'fact_provenance_confirmed_source_check',
      rejected: () =>
        factWithProvenance(
          { status: 'INFERRED' },
          { source_type: 'AI_INFERRED', status: 'TECHNICIAN_CONFIRMED' },
        ),
      control: () =>
        factWithProvenance(
          { status: 'TECHNICIAN_CONFIRMED' },
          { source_type: 'TECHNICIAN_CONFIRMED', status: 'TECHNICIAN_CONFIRMED' },
        ),
    },
    {
      name: 'fact_provenance.supersedes_fact_id (not the fact itself)',
      constraint: 'fact_provenance_supersedes_fact_id_check',
      rejected: () => {
        const id = newId();
        return [provenance(id, a.property, { supersedes_fact_id: id })];
      },
      control: () => supersession(),
    },
    {
      name: 'fact_provenance (supersedes_fact_id, property_id) (a fact of the same property)',
      constraint: 'fact_provenance_supersedes_fact_id_property_id_fkey',
      rejected: () => factWithProvenance({}, { supersedes_fact_id: b.fact }),
      control: () => supersession(b),
    },
    {
      name: 'fact_provenance.property_id (an existing property)',
      constraint: 'fact_provenance_property_id_fkey',
      rejected: () => [provenance(newId(), newId())],
      control: () => [provenance(newId(), b.property)],
    },
    {
      name: 'fact_provenance.fact_id (one provenance row per fact)',
      constraint: 'fact_provenance_pkey',
      rejected: () => [provenance(a.fact, a.property)],
      control: () => [provenance(newId(), a.property)],
    },
    // facts (D1, D6, D7)
    {
      name: 'facts (id, property_id) (no fact without its provenance)',
      constraint: 'facts_id_property_id_fkey',
      rejected: () => [fact(newId(), a.property)],
      control: () => factWithProvenance(),
    },
    {
      name: 'facts (id, property_id) (provenance of the same property)',
      constraint: 'facts_id_property_id_fkey',
      rejected: () => {
        const id = newId();
        return [provenance(id, b.property), fact(id, a.property)];
      },
      control: () => factWithProvenance({}, {}, b.property),
    },
    {
      name: 'facts.id (one fact per id)',
      constraint: 'facts_pkey',
      rejected: () => [fact(a.fact, a.property)],
      control: () => factWithProvenance(),
    },
    {
      name: 'facts.status (the seven fact statuses)',
      constraint: 'facts_status_check',
      rejected: () => factWithProvenance({ status: 'CURRENT' }),
      control: () => factWithProvenance({ status: 'REPORTED' }),
    },
    {
      // PostgreSQL tests CHECK constraints in name order, and the subject check, which admits only
      // the three subject types too, sorts before the column's own check
      name: 'facts.subject_type (property, system, equipment)',
      constraint: 'facts_subject_check',
      rejected: () => factWithProvenance({ subject_type: 'household' }),
      control: () => factWithProvenance({ subject_type: 'property' }),
    },
    {
      name: 'facts subject (exactly the column the type names is set)',
      constraint: 'facts_subject_check',
      rejected: () =>
        factWithProvenance({
          subject_type: 'system',
          system_id: a.system,
          equipment_id: a.equipment,
        }),
      control: () => factWithProvenance({ subject_type: 'system', system_id: a.system }),
    },
    {
      name: 'facts subject (an equipment fact names its item)',
      constraint: 'facts_subject_check',
      rejected: () => factWithProvenance({ subject_type: 'equipment' }),
      control: () => factWithProvenance({ subject_type: 'equipment', equipment_id: a.equipment }),
    },
    {
      name: 'facts (system_id, property_id) (a system of the same property)',
      constraint: 'facts_system_id_property_id_fkey',
      rejected: () => factWithProvenance({ subject_type: 'system', system_id: b.system }),
      control: () =>
        factWithProvenance({ subject_type: 'system', system_id: b.system }, {}, b.property),
    },
    {
      name: 'facts (equipment_id, property_id) (equipment of the same property)',
      constraint: 'facts_equipment_id_property_id_fkey',
      rejected: () => factWithProvenance({ subject_type: 'equipment', equipment_id: b.equipment }),
      control: () =>
        factWithProvenance(
          { subject_type: 'equipment', equipment_id: b.equipment },
          {},
          b.property,
        ),
    },
    {
      name: 'facts.attribute (a key, never free text)',
      constraint: 'facts_attribute_check',
      rejected: () => factWithProvenance({ attribute: 'Serial Number' }),
      control: () => factWithProvenance({ attribute: 'water_heater.capacity_gallons' }),
    },
    {
      name: 'facts.attribute (at most 64 characters)',
      constraint: 'facts_attribute_check',
      rejected: () => factWithProvenance({ attribute: `a${long(64)}` }),
      control: () => factWithProvenance({ attribute: `a${long(63)}` }),
    },
    {
      name: 'facts.value (a JSON scalar, never an object)',
      constraint: 'facts_value_check',
      rejected: () => factWithProvenance({ value: '{"note":"call the owner"}' }),
      control: () => factWithProvenance({ value: 'true' }),
    },
    {
      name: 'facts.value (never JSON null)',
      constraint: 'facts_value_check',
      rejected: () => factWithProvenance({ value: 'null' }),
      control: () => factWithProvenance({ value: '40.5' }),
    },
    {
      name: 'facts.value (never an array)',
      constraint: 'facts_value_check',
      rejected: () => factWithProvenance({ value: '["a", "b"]' }),
      control: () => factWithProvenance({ value: '"a"' }),
    },
    {
      name: 'facts.value (a string of at most 256 characters)',
      constraint: 'facts_value_check',
      rejected: () => factWithProvenance({ value: JSON.stringify(long(257)) }),
      control: () => factWithProvenance({ value: JSON.stringify(long(256)) }),
    },
    {
      name: 'facts.value (a string with no control character)',
      constraint: 'facts_value_check',
      rejected: () => factWithProvenance({ value: JSON.stringify(`gas${control}`) }),
      control: () => factWithProvenance({ value: JSON.stringify('gas') }),
    },
    {
      name: 'facts.value (present for every other attribute)',
      constraint: 'facts_value_check',
      rejected: () => factWithProvenance({ value: null }),
      control: () => factWithProvenance({ value: '"natural_gas"' }),
    },
    {
      name: 'facts.value (null for an identifier fact, whose value is the identifier row)',
      constraint: 'facts_value_check',
      rejected: () =>
        factWithProvenance({
          subject_type: 'equipment',
          equipment_id: a.equipment,
          attribute: 'identifier.serial',
          value: '"SN-1"',
        }),
      control: () =>
        factWithProvenance({
          subject_type: 'equipment',
          equipment_id: a.equipment,
          attribute: 'identifier.model',
          value: null,
        }),
    },
    {
      name: 'facts.value (an identifier fact is an equipment fact)',
      constraint: 'facts_value_check',
      rejected: () => factWithProvenance({ attribute: 'identifier.serial', value: null }),
      control: () =>
        factWithProvenance({
          subject_type: 'equipment',
          equipment_id: a.equipment,
          attribute: 'identifier.serial',
          value: null,
        }),
    },
    {
      name: 'facts confirmed status (home.facts_guard refuses it over a machine source)',
      constraint: 'facts_confirmed_source_check',
      rejected: () =>
        factWithProvenance({ status: 'HUMAN_REVIEWED' }, { source_type: 'DOCUMENT_EXTRACTED' }),
      control: () =>
        factWithProvenance(
          { status: 'HUMAN_REVIEWED' },
          { source_type: 'HUMAN_REVIEWED', status: 'HUMAN_REVIEWED' },
        ),
    },
    // home.facts_guard() and the one-current index (FIX-HOME-003 D4, D5, D8, D11)
    {
      name: 'facts status at insert (the status its provenance asserts)',
      constraint: 'facts_initial_status_check',
      rejected: () => factWithProvenance({ status: 'DISPUTED' }),
      control: () => factWithProvenance({ status: 'REPORTED' }),
    },
    {
      name: 'facts status at insert (a machine source asserting INFERRED starts INFERRED)',
      constraint: 'facts_initial_status_check',
      rejected: () =>
        factWithProvenance({ status: 'EXPECTED_TEMPLATE' }, { source_type: 'AI_INFERRED' }),
      control: () => factWithProvenance({ status: 'INFERRED' }, { source_type: 'AI_INFERRED' }),
    },
    {
      name: 'facts current (one per subject and attribute)',
      constraint: 'facts_one_current_key',
      rejected: () => {
        const attribute = probe();
        return [...factWithProvenance({ attribute }), ...factWithProvenance({ attribute })];
      },
      control: () => supersession(),
    },
    {
      name: 'facts current (a DISPUTED fact is current)',
      constraint: 'facts_one_current_key',
      rejected: () => {
        const attribute = probe();
        const id = newId();
        return [
          ...factRows(id, { attribute }),
          dispute(id),
          setStatus(id, 'DISPUTED'),
          ...factWithProvenance({ attribute }),
        ];
      },
      control: () => {
        const attribute = probe();
        return [
          ...factWithProvenance({ attribute }),
          ...factWithProvenance({ attribute: probe() }),
        ];
      },
    },
    {
      name: 'facts current (null subject columns compare equal: one per equipment item and attribute)',
      constraint: 'facts_one_current_key',
      rejected: () => {
        const attribute = probe();
        const subject = { subject_type: 'equipment', equipment_id: a.equipment, attribute };
        return [...factWithProvenance(subject), ...factWithProvenance(subject)];
      },
      control: () => [
        ...factWithProvenance({
          subject_type: 'equipment',
          equipment_id: a.equipment,
          attribute: probe(),
        }),
      ],
    },
    {
      name: 'facts SUPERSEDED (final)',
      constraint: 'facts_superseded_final_check',
      rejected: () => storedThen((id) => [setStatus(id, 'SUPERSEDED'), setStatus(id, 'REPORTED')]),
      control: () =>
        storedThen((id, attribute) => [setStatus(id, 'SUPERSEDED'), ...successorOf(id, attribute)]),
    },
    {
      name: 'facts SUPERSEDED (not even to DISPUTED)',
      constraint: 'facts_superseded_final_check',
      // the dispute row first: a dispute of a fact already SUPERSEDED is fact_disputes_fact_status_check
      rejected: () =>
        storedThen((id) => [dispute(id), setStatus(id, 'SUPERSEDED'), setStatus(id, 'DISPUTED')]),
      control: () => storedThen((id) => [dispute(id), setStatus(id, 'DISPUTED')]),
    },
    {
      name: 'facts status in place (only to DISPUTED or SUPERSEDED: no move up the ladder)',
      constraint: 'facts_status_transition_check',
      rejected: () => storedThen((id) => [setStatus(id, 'HUMAN_REVIEWED')]),
      control: () =>
        storedThen((id, attribute) => [setStatus(id, 'SUPERSEDED'), ...successorOf(id, attribute)]),
    },
    {
      name: 'facts status in place (a disputed fact does not return)',
      constraint: 'facts_status_transition_check',
      rejected: () =>
        storedThen((id) => [dispute(id), setStatus(id, 'DISPUTED'), setStatus(id, 'REPORTED')]),
      control: () =>
        storedThen((id, attribute) => [
          ...disputed(id),
          setStatus(id, 'SUPERSEDED'),
          ...successorOf(id, attribute),
        ]),
    },
    {
      name: 'facts DISPUTED (needs its dispute record)',
      constraint: 'facts_dispute_record_check',
      rejected: () => storedThen((id) => [setStatus(id, 'DISPUTED')]),
      control: () => storedThen((id) => [dispute(id), setStatus(id, 'DISPUTED')]),
    },
    {
      name: 'facts supersession (the predecessor is already SUPERSEDED)',
      constraint: 'facts_supersession_check',
      rejected: () => supersession(a, { supersede: false }),
      control: () => supersession(),
    },
    {
      name: 'facts supersession (the same attribute)',
      constraint: 'facts_supersession_check',
      rejected: () => supersession(a, { successorFact: { attribute: probe() } }),
      control: () => supersession(),
    },
    {
      name: 'facts supersession (the same subject)',
      constraint: 'facts_supersession_check',
      rejected: () =>
        supersession(a, { successorFact: { subject_type: 'system', system_id: a.system } }),
      control: () => supersession(),
    },
    {
      name: 'facts supersession (a technician-confirmed fact only by a technician)',
      constraint: 'facts_supersession_precedence_check',
      rejected: () =>
        supersession(a, {
          predecessor: { source_type: 'TECHNICIAN_CONFIRMED' },
          successor: { source_type: 'HUMAN_REVIEWED' },
        }),
      control: () =>
        supersession(a, {
          predecessor: { source_type: 'TECHNICIAN_CONFIRMED' },
          successor: { source_type: 'TECHNICIAN_CONFIRMED' },
        }),
    },
    {
      name: 'facts supersession (a reviewed fact never by inference)',
      constraint: 'facts_supersession_precedence_check',
      rejected: () =>
        supersession(a, {
          predecessor: { source_type: 'HUMAN_REVIEWED' },
          successor: { source_type: 'AI_INFERRED' },
        }),
      control: () =>
        supersession(a, {
          predecessor: { source_type: 'HUMAN_REVIEWED' },
          successor: { source_type: 'TECHNICIAN_CONFIRMED' },
        }),
    },
    // review fixes: a move to SUPERSEDED needs its one successor, checked at commit (D11)
    {
      name: 'facts SUPERSEDED (needs a successor naming it by commit)',
      constraint: 'facts_superseded_successor_check',
      rejected: () => storedThen((id) => [setStatus(id, 'SUPERSEDED')]),
      control: () => supersession(),
    },
    {
      name: 'facts SUPERSEDED (a confirmed fact is never replaced by an unlinked inference)',
      constraint: 'facts_superseded_successor_check',
      rejected: () => {
        const attribute = probe();
        const id = newId();
        return [
          ...factRows(id, { attribute }, { source_type: 'TECHNICIAN_CONFIRMED' }),
          setStatus(id, 'SUPERSEDED'),
          ...factWithProvenance({ attribute }, { source_type: 'AI_INFERRED' }),
        ];
      },
      control: () =>
        supersession(a, {
          predecessor: { source_type: 'TECHNICIAN_CONFIRMED' },
          successor: { source_type: 'TECHNICIAN_CONFIRMED' },
        }),
    },
    {
      name: 'fact_provenance.supersedes_fact_id (one successor per fact: no branching lineage)',
      constraint: 'fact_provenance_supersedes_fact_id_key',
      rejected: () => {
        const attribute = probe();
        const first = newId();
        const second = newId();
        return [
          ...factRows(first, { attribute }),
          setStatus(first, 'SUPERSEDED'),
          ...factRows(second, { attribute }, { supersedes_fact_id: first }),
          setStatus(second, 'SUPERSEDED'),
          provenance(newId(), a.property, { supersedes_fact_id: first }),
        ];
      },
      control: () => supersession(),
    },
    {
      name: 'fact_disputes (the disputed fact is DISPUTED by commit)',
      constraint: 'fact_disputes_fact_status_check',
      rejected: () => storedThen((id) => [dispute(id)]),
      control: () => storedThen((id) => disputed(id)),
    },
    {
      name: 'fact_disputes (a disputed fact superseded by a second save of the command is kept)',
      constraint: 'fact_disputes_fact_status_check',
      rejected: () => storedThen((id) => [dispute(id)]),
      control: () =>
        storedThen((id, attribute) => [
          ...disputed(id),
          setStatus(id, 'SUPERSEDED'),
          ...successorOf(id, attribute),
        ]),
    },
    {
      name: 'fact_disputes (no dispute of a superseded fact)',
      constraint: 'fact_disputes_fact_status_check',
      rejected: () =>
        storedThen((id, attribute) => [
          setStatus(id, 'SUPERSEDED'),
          ...successorOf(id, attribute),
          dispute(id),
        ]),
      control: () => storedThen((id) => disputed(id)),
    },
    // fact_disputes (FIX-HOME-003 D6)
    {
      name: 'fact_disputes.fact_id (one dispute per fact)',
      constraint: 'fact_disputes_pkey',
      rejected: () => storedThen((id) => [dispute(id), dispute(id)]),
      control: () => storedThen((id) => disputed(id)),
    },
    {
      name: 'fact_disputes (fact_id, property_id) (a stored fact of the same property)',
      constraint: 'fact_disputes_fact_id_property_id_fkey',
      rejected: () => storedThen((id) => [dispute(id, b.property)]),
      control: () => storedThen((id) => disputed(id)),
    },
    {
      name: 'fact_disputes (fact_id, property_id) (no dispute of an unknown fact)',
      constraint: 'fact_disputes_fact_id_property_id_fkey',
      rejected: () => [dispute(newId())],
      control: () => storedThen((id) => disputed(id)),
    },
    {
      name: 'fact_disputes.disputed_by_type (user or system)',
      constraint: 'fact_disputes_disputed_by_type_check',
      rejected: () => storedThen((id) => [dispute(id, a.property, { by_type: 'anonymous' })]),
      control: () => storedThen((id) => disputed(id, { by_type: 'system' })),
    },
    {
      name: 'fact_disputes.reason_code (a key, never free text)',
      constraint: 'fact_disputes_reason_code_check',
      rejected: () =>
        storedThen((id) => [dispute(id, a.property, { reason_code: 'Owner says it is wrong' })]),
      control: () => storedThen((id) => disputed(id, { reason_code: 'wrong_value' })),
    },
    {
      name: 'fact_disputes.reason_code (at most 64 characters)',
      constraint: 'fact_disputes_reason_code_check',
      rejected: () =>
        storedThen((id) => [dispute(id, a.property, { reason_code: `a${long(64)}` })]),
      control: () => storedThen((id) => disputed(id, { reason_code: `a${long(63)}` })),
    },
    // properties lifecycle (FIX-HOME-003 D1, D2, D14)
    {
      name: 'properties status (ACTIVE never returns to DRAFT)',
      constraint: 'properties_status_transition_check',
      rejected: () => {
        const id = newId();
        return [
          property(id, 'ACTIVE'),
          stmt("UPDATE home.properties SET status = 'DRAFT' WHERE id = $1", id),
        ];
      },
      control: () => {
        const id = newId();
        return [
          property(id, 'ACTIVE'),
          stmt("UPDATE home.properties SET status = 'ARCHIVED' WHERE id = $1", id),
        ];
      },
    },
    {
      name: 'properties status (ARCHIVED is final)',
      constraint: 'properties_status_transition_check',
      rejected: () => {
        const id = newId();
        return [
          property(id, 'ARCHIVED'),
          stmt("UPDATE home.properties SET status = 'ACTIVE' WHERE id = $1", id),
        ];
      },
      control: () => {
        const id = newId();
        return [
          property(id, 'DRAFT'),
          stmt("UPDATE home.properties SET status = 'ARCHIVED' WHERE id = $1", id),
        ];
      },
    },
    {
      name: 'properties status (the guard checks the status only: an archived property keeps its other columns writable, D14)',
      constraint: 'properties_status_transition_check',
      rejected: () => {
        const id = newId();
        return [
          property(id, 'DRAFT'),
          stmt("UPDATE home.properties SET status = 'ACTIVE' WHERE id = $1", id),
          stmt("UPDATE home.properties SET status = 'DRAFT' WHERE id = $1", id),
        ];
      },
      control: () => {
        const id = newId();
        return [
          property(id, 'ARCHIVED'),
          stmt('UPDATE home.properties SET household_id = NULL WHERE id = $1', id),
        ];
      },
    },
    // equipment_identifiers (D7)
    {
      name: 'equipment_identifiers.identifier_type (model or serial)',
      constraint: 'equipment_identifiers_identifier_type_check',
      rejected: () => identifier({ type: 'vin' }),
      control: () => identifier({ type: 'serial' }),
    },
    {
      name: 'equipment_identifiers.value (not blank)',
      constraint: 'equipment_identifiers_value_check',
      rejected: () => identifier({ value: '  ' }),
      control: () => identifier({ value: 'AB12-345' }),
    },
    {
      name: 'equipment_identifiers.value (at most 128 characters)',
      constraint: 'equipment_identifiers_value_check',
      rejected: () => identifier({ value: long(129) }),
      control: () => identifier({ value: long(128) }),
    },
    {
      name: 'equipment_identifiers (fact_id, property_id, equipment_id) (the fact of that item)',
      constraint: 'equipment_identifiers_fact_id_property_id_equipment_id_fkey',
      rejected: () => {
        const steps = identifier();
        const last = steps.at(-1);
        if (last === undefined) throw new Error('no identifier fixture');
        const params = [...last.params];
        params[2] = newId();
        return [...steps.slice(0, -1), { sql: last.sql, params }];
      },
      control: () => identifier({}, b),
    },
    {
      name: 'equipment_identifiers.fact_id (one identifier row per fact)',
      constraint: 'equipment_identifiers_pkey',
      rejected: () => {
        const steps = identifier();
        const last = steps.at(-1);
        if (last === undefined) throw new Error('no identifier fixture');
        return [...steps, last];
      },
      control: () => identifier(),
    },
  ];

  test.each(CASES)(
    '$name: refused by $constraint; a valid row is stored',
    async ({ constraint, rejected, control: valid }) => {
      const error = await appRejection(runAll(rejected()));
      expect(error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
      expect(error.details).toBeUndefined();
      expect(constraintOf(error)).toBe(constraint);
      expect(await runAll(valid())).toBe(1);
    },
  );

  test('every named CHECK, unique and foreign-key constraint of home is exercised above', async () => {
    const rows = await adm().rows<{ name: string }>(
      `SELECT c.conname AS name FROM pg_catalog.pg_constraint c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = 'home' AND c.contype IN ('c', 'u', 'f', 'p') ORDER BY 1`,
    );
    const exercised = new Set(CASES.map((item) => item.constraint));
    // not reachable on its own: implied by a primary key, by a composite key over the same columns,
    // or by a check that sorts first; or, for a second foreign key over the same property, fired
    // in an order the catalogue does not promise
    const implied = new Set([
      'equipment_categories_pkey',
      'equipment_id_property_id_key',
      'equipment_pkey',
      'equipment_property_id_fkey',
      'fact_provenance_fact_id_property_id_key',
      'fact_provenance_seq_key',
      'facts_id_property_id_equipment_id_key',
      // FIX-HOME-003 D6: implied by facts_pkey, exercised by fact_disputes_fact_id_property_id_fkey
      'facts_id_property_id_key',
      'facts_property_id_fkey',
      'facts_subject_type_check',
      'property_systems_id_property_id_key',
      'property_systems_pkey',
      'system_categories_pkey',
    ]);
    const missing = rows
      .map((row) => row.name)
      .filter((name) => !isGeographyObject(name))
      .filter((name) => !exercised.has(name) && !implied.has(name));
    expect(missing).toEqual([]);
  });
});
