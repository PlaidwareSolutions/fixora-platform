import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createHomeIntelligenceFacade } from '../../contracts/public.js';
import { ZIP_LOCK_BUCKETS, geographyRepository } from './geography-repository.js';
import { propertyRepository } from './property-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  sqlstateOf,
} from './home.test-support.js';

/**
 * FIX-HOME-006 against a real PostgreSQL (decisions D1 to D3, D11, D13): the seed of `0017` (AC-01),
 * the geography tables with their classification, triggers and indexes, every named constraint
 * refusing what it exists to refuse beside a stored control, the append-only coverage history, the
 * repository's coverage rules, and the facade's geography query (AC-14). Rows are written directly,
 * each case in its own transaction, so a refusal rolls back only that case.
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const COMMUNITY = '4d91008d-9742-4c88-b259-c1b701ff7f1b';

/** The FD-01 statement 1 corridor places and the business plan's example community (AC-01). */
const NAMED_PLACES = [/katy/i, /fulshear/i, /richmond/i, /sugar\s*land/i, /houston/i, /aliana/i];

const GEOGRAPHY_TABLES = [
  'communities',
  'markets',
  'service_region_coverage_versions',
  'service_region_postal_codes',
  'service_regions',
  'waitlist_entries',
];

interface Statement {
  readonly sql: string;
  readonly params: readonly QueryParam[];
}
const stmt = (sql: string, ...params: QueryParam[]): Statement => ({ sql, params });

describe('FIX-HOME-006 geography schema, seed and facade against a real PostgreSQL', () => {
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
  const runAll = (steps: readonly Statement[]) =>
    db().transaction(async (tx) => {
      for (const step of steps) await tx.query(step.sql, step.params);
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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  // AC-01: the seed ----------------------------------------------------------------------------

  test('AC-01: one placeholder market (US, US-TX, the FD-01 zone), one closed region with no coverage, one community with no ZIP', async () => {
    expect(
      await adm().rows(
        'SELECT id, display_name, country_code, jurisdiction_code, time_zone, status, version FROM home.markets',
      ),
    ).toEqual([
      {
        id: MARKET,
        display_name: 'Placeholder market (corridor to be named)',
        country_code: 'US',
        jurisdiction_code: 'US-TX',
        time_zone: 'America/Chicago',
        status: 'ACTIVE',
        version: 1,
      },
    ]);
    expect(
      await adm().rows(
        'SELECT id, market_id, display_name, status, coverage_version, version FROM home.service_regions',
      ),
    ).toEqual([
      {
        id: REGION,
        market_id: MARKET,
        display_name: 'Placeholder service region',
        status: 'CLOSED',
        coverage_version: 0,
        version: 1,
      },
    ]);
    expect(
      await adm().rows(
        'SELECT id, service_region_id, display_name, postal_codes, version FROM home.communities',
      ),
    ).toEqual([
      {
        id: COMMUNITY,
        service_region_id: REGION,
        display_name: 'Placeholder community',
        postal_codes: [],
        version: 1,
      },
    ]);
    for (const table of [
      'service_region_postal_codes',
      'service_region_coverage_versions',
      'waitlist_entries',
    ]) {
      expect(await adm().rows(`SELECT 1 FROM home.${table}`), table).toEqual([]);
    }
    const names = await adm().rows<{ name: string }>(
      `SELECT display_name AS name FROM home.markets UNION ALL
       SELECT display_name FROM home.service_regions UNION ALL SELECT display_name FROM home.communities`,
    );
    for (const { name } of names) {
      expect(name, name).toMatch(/^Placeholder /);
      expect(name, name).not.toMatch(/[0-9]/); // so no ZIP code
      for (const place of NAMED_PLACES) expect(name, name).not.toMatch(place);
    }
  });

  // structure ---------------------------------------------------------------------------------

  test('the geography tables are classified, append-only where they keep history, and indexed for their reads', async () => {
    const rows = await adm().rows<{ table_name: string; comment: string | null }>(
      `SELECT c.relname AS table_name, obj_description(c.oid, 'pg_class') AS comment
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'home' AND c.relkind = 'r' AND c.relname = ANY($1::text[])
       ORDER BY c.relname COLLATE "C"`,
      [GEOGRAPHY_TABLES],
    );
    expect(rows.map((row) => row.table_name)).toEqual(GEOGRAPHY_TABLES);
    for (const row of rows) {
      expect(row.comment, row.table_name).toMatch(
        row.table_name === 'waitlist_entries' ? /^CONFIDENTIAL\. / : /^INTERNAL\. /,
      );
    }
    const triggers = await adm().rows(
      `SELECT c.relname AS table_name, t.tgname AS trigger FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'home' AND NOT t.tgisinternal AND c.relname = ANY($1::text[])
       ORDER BY 1, 2`,
      [GEOGRAPHY_TABLES],
    );
    expect(triggers).toEqual([
      {
        table_name: 'service_region_coverage_versions',
        trigger: 'service_region_coverage_versions_reject_truncate',
      },
      {
        table_name: 'service_region_coverage_versions',
        trigger: 'service_region_coverage_versions_reject_update_delete',
      },
    ]);
    const indexes = await adm().rows<{ index_name: string }>(
      `SELECT ic.relname AS index_name FROM pg_catalog.pg_index i
       JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_catalog.pg_class tc ON tc.oid = i.indrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = tc.relnamespace
       WHERE n.nspname = 'home' AND (tc.relname = ANY($1::text[]) OR ic.relname LIKE 'properties_market%')
       ORDER BY 1`,
      [GEOGRAPHY_TABLES],
    );
    // requirement, Indexes: coverage by ZIP (its key), waitlist by user (the unique key) and by ZIP,
    // properties by market; plus the keys and the foreign-key lookups of the commands
    expect(indexes.map((row) => row.index_name)).toEqual([
      'communities_pkey',
      'communities_service_region_id_idx',
      'markets_pkey',
      'properties_market_id_idx',
      'service_region_coverage_versions_pkey',
      'service_region_postal_codes_pkey',
      'service_region_postal_codes_service_region_id_idx',
      'service_regions_market_id_idx',
      'service_regions_pkey',
      'waitlist_entries_pkey',
      'waitlist_entries_postal_code_idx',
      'waitlist_entries_user_id_postal_code_key',
    ]);
    // the waitlist holds the user id, the ZIP and the market only (FD-14 "Waitlist entries")
    expect(
      (
        await adm().rows<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns WHERE table_schema = 'home'
           AND table_name = 'waitlist_entries' ORDER BY column_name COLLATE "C"`,
        )
      ).map((row) => row.column_name),
    ).toEqual(['created_at', 'id', 'market_id', 'postal_code', 'user_id']);
    // the property's market reference is nullable and has no default (D2: no backfill)
    expect(
      await adm().rows(
        `SELECT is_nullable, column_default FROM information_schema.columns
         WHERE table_schema = 'home' AND table_name = 'properties' AND column_name = 'market_id'`,
      ),
    ).toEqual([{ is_nullable: 'YES', column_default: null }]);
  });

  // every named constraint ----------------------------------------------------------------------

  const market = (fields: Record<string, QueryParam> = {}): Statement => {
    const v = {
      id: newId(),
      display_name: 'Fixture market',
      country_code: 'US',
      jurisdiction_code: 'US-TX',
      time_zone: 'UTC',
      status: 'ACTIVE',
      version: 1,
      ...fields,
    };
    return stmt(
      'INSERT INTO home.markets (id, display_name, country_code, jurisdiction_code, time_zone, status, version) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      v.id,
      v.display_name,
      v.country_code,
      v.jurisdiction_code,
      v.time_zone,
      v.status,
      v.version,
    );
  };
  const region = (fields: Record<string, QueryParam> = {}): Statement => {
    const v = {
      id: newId(),
      market_id: MARKET,
      display_name: 'Fixture region',
      status: 'CLOSED',
      coverage_version: 0,
      version: 1,
      ...fields,
    };
    return stmt(
      'INSERT INTO home.service_regions (id, market_id, display_name, status, coverage_version, version) VALUES ($1, $2, $3, $4, $5, $6)',
      v.id,
      v.market_id,
      v.display_name,
      v.status,
      v.coverage_version,
      v.version,
    );
  };
  const community = (fields: Record<string, QueryParam> = {}): Statement => {
    const v = {
      id: newId(),
      service_region_id: REGION,
      display_name: 'Fixture community',
      postal_codes: [] as string[],
      version: 1,
      ...fields,
    };
    return stmt(
      'INSERT INTO home.communities (id, service_region_id, display_name, postal_codes, version) VALUES ($1, $2, $3, $4::text[], $5)',
      v.id,
      v.service_region_id,
      v.display_name,
      v.postal_codes,
      v.version,
    );
  };
  const coverage = (code: QueryParam, regionId: QueryParam = REGION): Statement =>
    stmt(
      'INSERT INTO home.service_region_postal_codes (postal_code, service_region_id) VALUES ($1, $2)',
      code,
      regionId,
    );
  const coverageVersion = (fields: Record<string, QueryParam> = {}): Statement => {
    const v = {
      service_region_id: REGION,
      coverage_version: 900 + Math.floor(Math.random() * 1_000_000),
      postal_codes: ['00001'] as QueryParam,
      recorded_by_type: 'user',
      ...fields,
    };
    return stmt(
      'INSERT INTO home.service_region_coverage_versions (service_region_id, coverage_version, postal_codes, recorded_by_type, recorded_by_id) VALUES ($1, $2, $3::text[], $4, $5)',
      v.service_region_id,
      v.coverage_version,
      v.postal_codes,
      v.recorded_by_type,
      newId(),
    );
  };
  const entry = (fields: Record<string, QueryParam> = {}): Statement => {
    const v = { user_id: newId(), postal_code: '00002', market_id: null, ...fields };
    return stmt(
      'INSERT INTO home.waitlist_entries (id, user_id, postal_code, market_id) VALUES ($1, $2, $3, $4)',
      newId(),
      v.user_id,
      v.postal_code,
      v.market_id,
    );
  };

  /** Refused with the named constraint; the control (one changed value) is stored. */
  const CASES: readonly {
    readonly constraint: string;
    readonly rejected: () => readonly Statement[];
    readonly control: () => readonly Statement[];
  }[] = [
    {
      constraint: 'markets_display_name_check',
      rejected: () => [market({ display_name: 'tab\there' })],
      control: () => [market()],
    },
    {
      constraint: 'markets_country_code_check',
      rejected: () => [market({ country_code: 'usa', jurisdiction_code: 'US-TX' })],
      control: () => [market({ country_code: 'CA', jurisdiction_code: 'CA-ON' })],
    },
    {
      constraint: 'markets_jurisdiction_code_check',
      rejected: () => [market({ jurisdiction_code: 'TX' })],
      control: () => [market({ jurisdiction_code: 'US-CA' })],
    },
    {
      constraint: 'markets_time_zone_check',
      rejected: () => [market({ time_zone: 'not a zone' })],
      control: () => [market({ time_zone: 'Etc/UTC' })],
    },
    {
      constraint: 'markets_status_check',
      rejected: () => [market({ status: 'OPEN' })],
      control: () => [market({ status: 'INACTIVE' })],
    },
    {
      constraint: 'markets_version_check',
      rejected: () => [market({ version: 0 })],
      control: () => [market({ version: 2 })],
    },
    {
      constraint: 'markets_jurisdiction_country_check',
      rejected: () => [market({ country_code: 'US', jurisdiction_code: 'CA-ON' })],
      control: () => [market({ country_code: 'US', jurisdiction_code: 'US-NY' })],
    },
    {
      constraint: 'markets_pkey',
      rejected: () => [market({ id: MARKET })],
      control: () => [market()],
    },
    {
      constraint: 'service_regions_market_id_fkey',
      rejected: () => [region({ market_id: newId() })],
      control: () => [region()],
    },
    {
      constraint: 'service_regions_display_name_check',
      rejected: () => [region({ display_name: ' ' })],
      control: () => [region()],
    },
    {
      constraint: 'service_regions_status_check',
      rejected: () => [region({ status: 'ACTIVE' })],
      control: () => [region({ status: 'OPEN' })],
    },
    {
      constraint: 'service_regions_coverage_version_check',
      rejected: () => [region({ coverage_version: -1 })],
      control: () => [region({ coverage_version: 3 })],
    },
    {
      constraint: 'service_regions_version_check',
      rejected: () => [region({ version: 0 })],
      control: () => [region({ version: 4 })],
    },
    {
      constraint: 'service_regions_pkey',
      rejected: () => [region({ id: REGION })],
      control: () => [region()],
    },
    {
      constraint: 'service_region_postal_codes_postal_code_check',
      rejected: () => [coverage('7700A')],
      control: () => [coverage('00010')],
    },
    {
      constraint: 'service_region_postal_codes_pkey',
      rejected: () => [coverage('00011'), coverage('00011')],
      control: () => [coverage('00012')],
    },
    {
      constraint: 'service_region_postal_codes_service_region_id_fkey',
      rejected: () => [coverage('00013', newId())],
      control: () => [coverage('00014')],
    },
    {
      constraint: 'service_region_coverage_versions_coverage_version_check',
      rejected: () => [coverageVersion({ coverage_version: 0 })],
      control: () => [coverageVersion()],
    },
    {
      constraint: 'service_region_coverage_versions_postal_codes_check',
      rejected: () => [coverageVersion({ postal_codes: ['1234'] })],
      control: () => [coverageVersion({ postal_codes: [] })],
    },
    {
      constraint: 'service_region_coverage_versions_recorded_by_type_check',
      rejected: () => [coverageVersion({ recorded_by_type: 'anonymous' })],
      control: () => [coverageVersion({ recorded_by_type: 'system' })],
    },
    {
      constraint: 'service_region_coverage_versions_pkey',
      rejected: () => [
        coverageVersion({ coverage_version: 77 }),
        coverageVersion({ coverage_version: 77 }),
      ],
      control: () => [coverageVersion()],
    },
    {
      constraint: 'service_region_coverage_versions_service_region_id_fkey',
      rejected: () => [coverageVersion({ service_region_id: newId() })],
      control: () => [coverageVersion()],
    },
    {
      constraint: 'communities_display_name_check',
      rejected: () => [community({ display_name: 'x'.repeat(121) })],
      control: () => [community({ display_name: 'x'.repeat(120) })],
    },
    {
      constraint: 'communities_postal_codes_check',
      rejected: () => [community({ postal_codes: ['00001', '1'] })],
      control: () => [community({ postal_codes: ['00001', '00002'] })],
    },
    {
      constraint: 'communities_version_check',
      rejected: () => [community({ version: 0 })],
      control: () => [community()],
    },
    {
      constraint: 'communities_service_region_id_fkey',
      rejected: () => [community({ service_region_id: newId() })],
      control: () => [community()],
    },
    {
      constraint: 'communities_pkey',
      rejected: () => [community({ id: COMMUNITY })],
      control: () => [community()],
    },
    {
      constraint: 'waitlist_entries_postal_code_check',
      rejected: () => [entry({ postal_code: '77001-1234' })],
      control: () => [entry()],
    },
    {
      constraint: 'waitlist_entries_user_id_postal_code_key',
      rejected: () => {
        const user = newId();
        return [entry({ user_id: user }), entry({ user_id: user })];
      },
      control: () => {
        const user = newId();
        return [entry({ user_id: user }), entry({ user_id: user, postal_code: '00003' })];
      },
    },
    {
      constraint: 'waitlist_entries_market_id_fkey',
      rejected: () => [entry({ market_id: newId() })],
      control: () => [entry({ market_id: MARKET })],
    },
    {
      constraint: 'properties_market_id_fkey',
      rejected: () => [
        stmt(
          "INSERT INTO home.properties (id, household_id, status, market_id) VALUES ($1, $2, 'DRAFT', $3)",
          newId(),
          newId(),
          newId(),
        ),
      ],
      control: () => [
        stmt(
          "INSERT INTO home.properties (id, household_id, status, market_id) VALUES ($1, $2, 'DRAFT', $3)",
          newId(),
          newId(),
          MARKET,
        ),
      ],
    },
  ];

  test.each(CASES.map((item) => [item.constraint, item] as const))(
    '%s refuses its violation and stores its control',
    async (_name, item) => {
      const error = await appRejection(runAll(item.rejected()));
      expect(constraintOf(error)).toBe(item.constraint);
      await runAll(item.control());
    },
  );

  test('every named constraint of the geography tables is exercised above', async () => {
    const rows = await adm().rows<{ name: string }>(
      `SELECT c.conname AS name FROM pg_catalog.pg_constraint c
       JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = 'home' AND c.contype IN ('c', 'u', 'f', 'p')
         AND (t.relname = ANY($1::text[]) OR c.conname = 'properties_market_id_fkey') ORDER BY 1`,
      [GEOGRAPHY_TABLES],
    );
    const exercised = new Set(CASES.map((item) => item.constraint));
    // the waitlist's primary key is a fresh uuid in every write; the FK from a property is above
    const implied = new Set(['waitlist_entries_pkey']);
    expect(
      rows.map((row) => row.name).filter((name) => !exercised.has(name) && !implied.has(name)),
    ).toEqual([]);
  });

  test('the coverage history refuses UPDATE, DELETE and TRUNCATE', async () => {
    await runAll([coverageVersion({ coverage_version: 5 })]);
    for (const sql of [
      "UPDATE home.service_region_coverage_versions SET postal_codes = '{}' WHERE coverage_version = 5",
      'DELETE FROM home.service_region_coverage_versions WHERE coverage_version = 5',
      'TRUNCATE home.service_region_coverage_versions',
    ]) {
      const error = await appRejection(runAll([stmt(sql)]));
      expect(sqlstateOf(error), sql).toBe('P0001');
    }
  });

  // the repository and the facade ------------------------------------------------------------------

  test('replaceCoverage versions the list and refuses a ZIP of another region without writing', async () => {
    const regionA = newId();
    const regionB = newId();
    const actor = { type: 'user' as const, id: newId() };
    await runAll([region({ id: regionA }), region({ id: regionB })]);
    const first = await db().transaction((tx) =>
      geographyRepository.replaceCoverage(tx, regionA, ['55503', '55501', '55501'], actor),
    );
    expect(first).toMatchObject({ coverageVersion: 1, version: 2 });
    expect(
      await adm().rows(
        'SELECT coverage_version, postal_codes FROM home.service_region_coverage_versions WHERE service_region_id = $1',
        [regionA],
      ),
    ).toEqual([{ coverage_version: 1, postal_codes: ['55501', '55503'] }]);
    const refused = await appRejection(
      db().transaction((tx) =>
        geographyRepository.replaceCoverage(tx, regionB, ['55501', '55504'], actor),
      ),
    );
    expect(refused.code).toBe('HOME_POSTAL_CODE_COVERED');
    expect(
      await adm().rows(
        'SELECT postal_code FROM home.service_region_postal_codes WHERE service_region_id = $1',
        [regionB],
      ),
    ).toEqual([]);
    // the same region may keep its own ZIP and replace the rest
    const second = await db().transaction((tx) =>
      geographyRepository.replaceCoverage(tx, regionA, ['55501'], actor),
    );
    expect(second).toMatchObject({ coverageVersion: 2, version: 3 });
    expect(
      await db().transaction((tx) => geographyRepository.regionPostalCodes(tx, regionA)),
    ).toEqual(['55501']);
  });

  /** A home written directly: no market, US ZIP 55511 and `DRAFT` unless named. */
  const home = (fields: {
    id?: string;
    status?: string;
    marketId?: string | null;
    createdAt?: string;
    address?: { postal: string; country: string } | null;
  }): { id: string; steps: Statement[] } => {
    const id = fields.id ?? newId();
    const steps = [
      stmt(
        'INSERT INTO home.properties (id, household_id, status, market_id, created_at) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()))',
        id,
        newId(),
        fields.status ?? 'DRAFT',
        fields.marketId ?? null,
        fields.createdAt ?? null,
      ),
    ];
    const address =
      fields.address === undefined ? { postal: '55511', country: 'US' } : fields.address;
    if (address !== null) {
      steps.push(
        stmt(
          "INSERT INTO home.property_addresses (property_id, line1, city, region_code, postal_code, country_code) VALUES ($1, '1 Fixture Road', 'Fixture', 'TX', $2, $3)",
          id,
          address.postal,
          address.country,
        ),
      );
    }
    return { id, steps };
  };

  test('amendment of 2026-11-26 (plan M1, M2): recordCoveredPropertyMarkets records the market of the unresolved homes the region covers, and nothing else', async () => {
    const actor = { type: 'user' as const, id: newId() };
    const active = newId();
    const inactiveMarket = newId();
    const inactive = newId();
    // review finding 3: a second region of the same ACTIVE market, so a missing region filter shows
    const other = newId();
    await runAll([
      region({ id: active }),
      region({ id: other }),
      market({ id: inactiveMarket, status: 'INACTIVE' }),
      region({ id: inactive, market_id: inactiveMarket }),
    ]);
    const zip = home({});
    const zip4 = home({ address: { postal: '55511-1234', country: 'US' } });
    const recorded = home({ marketId: inactiveMarket });
    const abroad = home({ address: { postal: '55511', country: 'CA' } });
    const archived = home({ status: 'ARCHIVED' });
    const elsewhere = home({ address: { postal: '55512', country: 'US' } });
    const bare = home({ address: null });
    const inInactive = home({ address: { postal: '55513', country: 'US' } });
    const inOther = home({ address: { postal: '55514', country: 'US' } });
    const all = [zip, zip4, recorded, abroad, archived, elsewhere, bare, inInactive, inOther];
    await runAll(all.flatMap((item) => item.steps));
    // the coverage first, as the command does, then the re-resolution in the same transaction
    const result = await db().transaction(async (tx) => {
      await geographyRepository.replaceCoverage(tx, active, ['55511'], actor);
      await geographyRepository.replaceCoverage(tx, inactive, ['55513'], actor);
      await geographyRepository.replaceCoverage(tx, other, ['55514'], actor);
      const first = await geographyRepository.recordCoveredPropertyMarkets(tx, active);
      const untouched = (
        await tx.query<{ market_id: string | null }>(
          'SELECT market_id FROM home.properties WHERE id = $1',
          [inOther.id],
        )
      ).rows;
      return {
        active: first,
        untouched,
        inactive: await geographyRepository.recordCoveredPropertyMarkets(tx, inactive),
        other: await geographyRepository.recordCoveredPropertyMarkets(tx, other),
      };
    });
    expect(result.active).toEqual(
      [zip.id, zip4.id].sort().map((propertyId) => ({ propertyId, marketId: MARKET })),
    );
    expect(result.untouched).toEqual([{ market_id: null }]);
    expect(result.inactive).toEqual([]);
    expect(result.other).toEqual([{ propertyId: inOther.id, marketId: MARKET }]);
    const markets = await adm().rows<{ id: string; market_id: string | null; version: number }>(
      'SELECT id, market_id, version FROM home.properties WHERE id = ANY($1::uuid[])',
      [all.map((item) => item.id)],
    );
    const marketOf = new Map(markets.map((row) => [row.id, row.market_id]));
    expect(all.map((item) => marketOf.get(item.id))).toEqual([
      MARKET,
      MARKET,
      inactiveMarket,
      null,
      null,
      null,
      null,
      null,
      MARKET,
    ]);
    // derived data: no aggregate version step (D2)
    expect(markets.every((row) => row.version === 1)).toBe(true);
    // a second run finds nothing left to record
    expect(
      await db().transaction((tx) => geographyRepository.recordCoveredPropertyMarkets(tx, active)),
    ).toEqual([]);
    await expect(
      geographyRepository.recordCoveredPropertyMarkets({} as never, active),
    ).rejects.toThrow(TypeError);
  });

  test('amendment of 2026-11-26 (plan M2): an address change committed while the re-resolution waited is seen', async () => {
    const actor = { type: 'user' as const, id: newId() };
    const covering = newId();
    await runAll([region({ id: covering })]);
    await db().transaction((tx) =>
      geographyRepository.replaceCoverage(tx, covering, ['55521'], actor),
    );
    const id = newId();
    await runAll([
      stmt(
        "INSERT INTO home.properties (id, household_id, status) VALUES ($1, $2, 'DRAFT')",
        id,
        newId(),
      ),
      stmt(
        "INSERT INTO home.property_addresses (property_id, line1, city, region_code, postal_code, country_code) VALUES ($1, '1 Fixture Road', 'Fixture', 'TX', '55521', 'US')",
        id,
      ),
    ]);
    // an address command holds the property row and moves the home out of the covered ZIP
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const mover = db().transaction(async (tx) => {
      await tx.query('SELECT id FROM home.properties WHERE id = $1 FOR UPDATE', [id]);
      await tx.query(
        "UPDATE home.property_addresses SET postal_code = '55522' WHERE property_id = $1",
        [id],
      );
      locked();
      await released;
    });
    await holding;
    const resolving = db().transaction((tx) =>
      geographyRepository.recordCoveredPropertyMarkets(tx, covering),
    );
    // give the re-resolution time to reach the row lock, then let the move commit
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await mover;
    expect(await resolving).toEqual([]);
    expect(await adm().rows('SELECT market_id FROM home.properties WHERE id = $1', [id])).toEqual([
      { market_id: null },
    ]);
  });

  /** Waits until `count` sessions of this database wait on a lock (a deterministic interleaving). */
  const lockWaiters = async (count: number): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [row] = await adm().rows<{ n: number }>(
        "SELECT count(*)::integer AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if ((row?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`fewer than ${String(count)} sessions waited on a lock`);
  };

  test('review finding 1: a coverage re-resolution and a homeowner list read lock homes in one order, so they never deadlock', async () => {
    const actor = { type: 'user' as const, id: newId() };
    const covering = newId();
    await runAll([region({ id: covering })]);
    await db().transaction((tx) =>
      geographyRepository.replaceCoverage(tx, covering, ['55531'], actor),
    );
    // the earlier-created home has the larger id: id order and created_at order disagree
    const earlier = home({
      id: `ffffffff${newId().slice(8)}`,
      createdAt: '2026-01-01T00:00:00Z',
      address: { postal: '55531', country: 'US' },
    });
    const later = home({
      id: `00000000${newId().slice(8)}`,
      createdAt: '2026-01-02T00:00:00Z',
      address: { postal: '55531', country: 'US' },
    });
    await runAll([...earlier.steps, ...later.steps]);
    // a third session holds the earlier home, so both lockers queue on it in a known order
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = db().transaction(async (tx) => {
      await tx.query('SELECT id FROM home.properties WHERE id = $1 FOR UPDATE', [earlier.id]);
      locked();
      await released;
    });
    await holding;
    // re-review N2: the holder is released whatever happens, so a failure here fails fast
    let listing: Promise<unknown> = Promise.resolve();
    let resolving: Promise<unknown> = Promise.resolve();
    try {
      listing = db().transaction((tx) =>
        propertyRepository.listProperties(tx, [later.id, earlier.id]),
      );
      await lockWaiters(1);
      resolving = db().transaction((tx) =>
        geographyRepository.recordCoveredPropertyMarkets(tx, covering),
      );
      await lockWaiters(2);
    } finally {
      release();
      await holder;
    }
    // with the id order the coverage side held the later home and waited on the earlier one while
    // the list read held the earlier one and waited on the later one: 40P01 (reproduced in review)
    const [listed, recorded] = (await Promise.all([listing, resolving])) as [
      Awaited<ReturnType<typeof propertyRepository.listProperties>>,
      Awaited<ReturnType<typeof geographyRepository.recordCoveredPropertyMarkets>>,
    ];
    expect(listed.map((item) => item.property.id)).toEqual([earlier.id, later.id]);
    expect(recorded.map((item) => item.propertyId).sort()).toEqual([earlier.id, later.id].sort());
  });

  test('re-review N1: a coverage change adding more ZIPs than there are lock buckets succeeds and holds at most the bucket count of advisory locks', async () => {
    const actor = { type: 'user' as const, id: newId() };
    const wide = newId();
    await runAll([region({ id: wide })]);
    const codes = Array.from({ length: ZIP_LOCK_BUCKETS + 476 }, (_, index) =>
      String(10000 + index),
    );
    const held = await db().transaction(async (tx) => {
      const stored = await geographyRepository.replaceCoverage(tx, wide, codes, actor);
      expect(stored.coverageVersion).toBe(1);
      // a shared lock of a ZIP this transaction already holds exclusively adds no key
      await geographyRepository.lockZipCodes(tx, [codes[0] ?? '10000'], 'shared');
      return (
        await tx.query<{ n: number }>(
          "SELECT count(*)::integer AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND mode = 'ExclusiveLock'",
        )
      ).rows[0]?.n;
    });
    // consecutive ZIPs fill every bucket once: exactly the bucket count, never one per ZIP
    expect(held).toBe(ZIP_LOCK_BUCKETS);
    expect(
      await db().transaction((tx) => geographyRepository.regionPostalCodes(tx, wide)),
    ).toHaveLength(codes.length);
    // leave the wide list out of the later cases
    await db().transaction((tx) => geographyRepository.replaceCoverage(tx, wide, [], actor));
  });

  test('AC-14: the facade answers existence and the full path, and not found otherwise', async () => {
    const facade = createHomeIntelligenceFacade({ database: db() });
    expect(await facade.getGeographyPath(MARKET)).toEqual({
      found: true,
      level: 'market',
      path: { country: 'US', state: 'US-TX', market: MARKET },
    });
    expect(await facade.getGeographyPath(REGION)).toEqual({
      found: true,
      level: 'service_region',
      path: { country: 'US', state: 'US-TX', market: MARKET, serviceRegion: REGION },
    });
    expect(await facade.getGeographyPath(newId())).toEqual({ found: false });
    expect(await facade.getGeographyPath(COMMUNITY)).toEqual({ found: false });
    expect(await facade.getGeographyPath('not-a-uuid')).toEqual({ found: false });
    expect(() => createHomeIntelligenceFacade({ database: {} as Database })).toThrow(TypeError);
  });
  test('FIX-CON-007: the facade lists only regions that have ZIP coverage, sorted, read from the data', async () => {
    const facade = createHomeIntelligenceFacade({ database: db() });
    const id = newId();
    const actor = { type: 'user' as const, id: newId() };
    await runAll([region({ id })]);
    await db().transaction((tx) =>
      geographyRepository.replaceCoverage(tx, id, ['55507', '55506'], actor),
    );
    const listed = await facade.listServiceRegions();
    expect(listed.find((option) => option.id === id)).toEqual({
      id,
      display_name: expect.any(String) as string,
      status: expect.stringMatching(/^(OPEN|CLOSED)$/) as string,
      postal_codes: ['55506', '55507'],
    });
    // earlier cases in this file gave the seeded placeholder a ZIP; the migrated state has none
    await adm().rows('DELETE FROM home.service_region_postal_codes WHERE service_region_id = $1', [
      REGION,
    ]);
    const migrated = await facade.listServiceRegions();
    // fail closed: the 0017 placeholder region (and a fixture with no ZIPs) has nothing to choose
    expect(migrated.some((option) => option.id === REGION)).toBe(false);
    const bare = newId();
    await runAll([region({ id: bare })]);
    expect((await facade.listServiceRegions()).some((option) => option.id === bare)).toBe(false);
    // a region that gains coverage appears
    await db().transaction((tx) => geographyRepository.replaceCoverage(tx, bare, ['55508'], actor));
    expect(
      (await facade.listServiceRegions()).find((option) => option.id === bare)?.postal_codes,
    ).toEqual(['55508']);
  });
});
