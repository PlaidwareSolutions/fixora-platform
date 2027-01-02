import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import { HOME_POSTAL_CODE_COVERED } from '../../domain/errors/home-errors.js';
import {
  type MarketStatus,
  type ServiceRegionStatus,
  isZipCode,
} from '../../domain/value-objects/geography.js';
import { assertTransaction, assertUuid, translateWriteFailure, write } from './sql.js';

/**
 * The geography and waitlist repository of Home Intelligence (FIX-HOME-006 decisions D1, D2, D10,
 * D11 and D13): markets, service regions with their ZIP coverage, communities, the property's
 * market reference and the waitlist, all in the `home` schema and through the caller's
 * `Transaction`. It names only `home.*` tables, binds every value and logs nothing. Text ordering
 * uses `COLLATE "C"` so it equals a JavaScript sort on every server (CI's glibc collation ignores
 * punctuation). No method returns a persistence row to a caller outside the domain: the
 * application maps each result to a DTO.
 */

export interface MarketRecord {
  readonly id: string;
  readonly displayName: string;
  readonly countryCode: string;
  readonly jurisdictionCode: string;
  readonly timeZone: string;
  readonly status: MarketStatus;
  readonly version: number;
  readonly updatedAt: Date;
}

export interface ServiceRegionRecord {
  readonly id: string;
  readonly marketId: string;
  readonly displayName: string;
  readonly status: ServiceRegionStatus;
  readonly coverageVersion: number;
  readonly version: number;
  readonly updatedAt: Date;
}

export interface CommunityRecord {
  readonly id: string;
  readonly serviceRegionId: string;
  readonly displayName: string;
  /** Sorted; empty in Wave 1 (HOME6-F1). */
  readonly postalCodes: readonly string[];
  readonly version: number;
  readonly updatedAt: Date;
}

/** One market with its regions (each with its sorted coverage) and their communities. */
export interface MarketTree {
  readonly market: MarketRecord;
  readonly regions: readonly {
    readonly region: ServiceRegionRecord;
    readonly postalCodes: readonly string[];
    readonly communities: readonly CommunityRecord[];
  }[];
}

/** The region covering a ZIP, in an `ACTIVE` market (the serviceability rule, D1). */
export interface CoverageMatch {
  readonly market: MarketRecord;
  readonly region: ServiceRegionRecord;
}

/** A property's geography (D15): every part `null` when unknown. */
export interface PropertyGeography {
  readonly marketId: string | null;
  readonly marketName: string | null;
  readonly timeZone: string | null;
  readonly serviceRegionId: string | null;
  readonly serviceRegionName: string | null;
  readonly communityId: string | null;
  readonly communityName: string | null;
}

export const NO_GEOGRAPHY: PropertyGeography = Object.freeze({
  marketId: null,
  marketName: null,
  timeZone: null,
  serviceRegionId: null,
  serviceRegionName: null,
  communityId: null,
  communityName: null,
});

/** A property whose market a coverage change recorded (`recordCoveredPropertyMarkets`). */
export interface RecordedPropertyMarket {
  readonly propertyId: string;
  readonly marketId: string;
}

export interface WaitlistEntryRecord {
  readonly id: string;
  readonly userId: string;
  readonly postalCode: string;
  readonly marketId: string | null;
  readonly createdAt: Date;
}

export interface DemandRow {
  readonly postalCode: string;
  readonly marketId: string | null;
  readonly entries: number;
}

/** The geography path of a market or service region (ADR-0010 PE-1, PE-3). */
export interface GeographyNode {
  readonly level: 'market' | 'service_region';
  readonly countryCode: string;
  readonly jurisdictionCode: string;
  readonly marketId: string;
  readonly serviceRegionId: string | null;
}

/** The `home` geography and waitlist operations, each in the caller's transaction. */
export interface GeographyRepository {
  /** The market of an `ACTIVE` market's region (open or closed) covering the ZIP, or `null` (D2). */
  resolveMarketId(tx: Transaction, countryCode: string, zipCode: string): Promise<string | null>;
  /**
   * Review finding 2 (plan M2): the transaction-scoped advisory lock of each ZIP's bucket, the
   * distinct keys in ascending key order (re-review N1: at most `ZIP_LOCK_BUCKETS` locks). `exclusive` is taken by `replaceCoverage` on the ZIPs it adds; `shared` by the property
   * commands on their address ZIP before they resolve a market, so a home created or moved into a
   * ZIP while a coverage change of that ZIP is uncommitted is ordered with it.
   */
  lockZipCodes(
    tx: Transaction,
    zipCodes: readonly string[],
    mode: 'exclusive' | 'shared',
  ): Promise<void>;
  /** Records the property's market; no version change (D2). */
  setPropertyMarket(tx: Transaction, propertyId: string, marketId: string | null): Promise<void>;
  /**
   * The 2026-11-26 amendment of D2 (plan `home-market-after-coverage-change-plan.md` M1, M2): every
   * property with no market, not archived, whose US address ZIP the region now covers, gets the
   * region's market when that market is `ACTIVE` and of the address country. Recorded markets are
   * never changed. Locks the candidates first, then re-checks every condition in a fresh statement,
   * so an address change that committed meanwhile is seen. Returns what it recorded, by property id.
   */
  recordCoveredPropertyMarkets(
    tx: Transaction,
    serviceRegionId: string,
  ): Promise<readonly RecordedPropertyMarket[]>;
  /** The geography of each property id that exists (D15). */
  readPropertyGeography(
    tx: Transaction,
    propertyIds: readonly string[],
  ): Promise<ReadonlyMap<string, PropertyGeography>>;
  findCoverage(tx: Transaction, zipCode: string): Promise<CoverageMatch | undefined>;
  listMarkets(tx: Transaction): Promise<readonly MarketTree[]>;
  lockMarket(tx: Transaction, id: string): Promise<MarketRecord | undefined>;
  updateMarket(
    tx: Transaction,
    id: string,
    change: { readonly displayName: string; readonly timeZone: string },
  ): Promise<MarketRecord>;
  lockServiceRegion(tx: Transaction, id: string): Promise<ServiceRegionRecord | undefined>;
  regionPostalCodes(tx: Transaction, id: string): Promise<readonly string[]>;
  updateServiceRegion(
    tx: Transaction,
    id: string,
    change: { readonly displayName?: string; readonly status?: ServiceRegionStatus },
  ): Promise<ServiceRegionRecord>;
  /**
   * Replaces the region's coverage with `zipCodes` (sorted, unique), records the list as the next
   * coverage version and bumps the region's version. A ZIP of another region is
   * `HOME_POSTAL_CODE_COVERED`, before any write or, for a racing replacement, from the key.
   */
  replaceCoverage(
    tx: Transaction,
    id: string,
    zipCodes: readonly string[],
    actor: { readonly type: 'user' | 'system'; readonly id: string },
  ): Promise<ServiceRegionRecord>;
  lockCommunity(tx: Transaction, id: string): Promise<CommunityRecord | undefined>;
  renameCommunity(tx: Transaction, id: string, displayName: string): Promise<CommunityRecord>;
  findWaitlistEntry(
    tx: Transaction,
    userId: string,
    zipCode: string,
  ): Promise<WaitlistEntryRecord | undefined>;
  /**
   * A join after the consent was given again: moves the user's entry for the ZIP past the cutoff of
   * the open erasure its withdrawal started, as a new entry would be. `undefined`, and nothing
   * written, without such an entry, or while an account deletion is open.
   */
  renewWaitlistEntry(
    tx: Transaction,
    userId: string,
    zipCode: string,
  ): Promise<WaitlistEntryRecord | undefined>;
  /** Inserts the entry unless the user already has one for the ZIP; returns the stored one. */
  insertWaitlistEntry(
    tx: Transaction,
    entry: Omit<WaitlistEntryRecord, 'createdAt'>,
  ): Promise<{ readonly entry: WaitlistEntryRecord; readonly created: boolean }>;
  listWaitlistEntries(
    tx: Transaction,
    userId: string,
    options?: { readonly lock?: boolean },
  ): Promise<readonly WaitlistEntryRecord[]>;
  lockWaitlistEntry(
    tx: Transaction,
    id: string,
    userId: string,
  ): Promise<WaitlistEntryRecord | undefined>;
  deleteWaitlistEntries(tx: Transaction, ids: readonly string[]): Promise<number>;
  waitlistDemand(tx: Transaction): Promise<readonly DemandRow[]>;
  /** Entries in a known market and in none (the `home.waitlist.size` gauge, D12). */
  waitlistSizes(tx: Transaction): Promise<{ readonly inMarket: number; readonly noMarket: number }>;
  geographyNode(tx: Transaction, id: string): Promise<GeographyNode | undefined>;
}

// rows ------------------------------------------------------------------------------------------

interface MarketRow extends QueryRow {
  readonly id: string;
  readonly display_name: string;
  readonly country_code: string;
  readonly jurisdiction_code: string;
  readonly time_zone: string;
  readonly status: MarketStatus;
  readonly version: number;
  readonly updated_at: Date;
}

interface RegionRow extends QueryRow {
  readonly id: string;
  readonly market_id: string;
  readonly display_name: string;
  readonly status: ServiceRegionStatus;
  readonly coverage_version: number;
  readonly version: number;
  readonly updated_at: Date;
}

interface CommunityRow extends QueryRow {
  readonly id: string;
  readonly service_region_id: string;
  readonly display_name: string;
  readonly postal_codes: string[];
  readonly version: number;
  readonly updated_at: Date;
}

interface EntryRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly postal_code: string;
  readonly market_id: string | null;
  readonly created_at: Date;
}

const toMarket = (row: MarketRow): MarketRecord =>
  Object.freeze({
    id: row.id,
    displayName: row.display_name,
    countryCode: row.country_code,
    jurisdictionCode: row.jurisdiction_code,
    timeZone: row.time_zone,
    status: row.status,
    version: row.version,
    updatedAt: row.updated_at,
  });

const toRegion = (row: RegionRow): ServiceRegionRecord =>
  Object.freeze({
    id: row.id,
    marketId: row.market_id,
    displayName: row.display_name,
    status: row.status,
    coverageVersion: row.coverage_version,
    version: row.version,
    updatedAt: row.updated_at,
  });

const toCommunity = (row: CommunityRow): CommunityRecord =>
  Object.freeze({
    id: row.id,
    serviceRegionId: row.service_region_id,
    displayName: row.display_name,
    postalCodes: Object.freeze([...row.postal_codes].sort()),
    version: row.version,
    updatedAt: row.updated_at,
  });

const toEntry = (row: EntryRow): WaitlistEntryRecord =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    postalCode: row.postal_code,
    marketId: row.market_id,
    createdAt: row.created_at,
  });

// statements ------------------------------------------------------------------------------------

const MARKET_COLUMNS =
  'id, display_name, country_code, jurisdiction_code, time_zone, status, version, updated_at';
const REGION_COLUMNS = 'id, market_id, display_name, status, coverage_version, version, updated_at';
const COMMUNITY_COLUMNS = 'id, service_region_id, display_name, postal_codes, version, updated_at';
const ENTRY_COLUMNS = 'id, user_id, postal_code, market_id, created_at';

export const RESOLVE_MARKET_SQL = `SELECT r.market_id FROM home.service_region_postal_codes c
  JOIN home.service_regions r ON r.id = c.service_region_id
  JOIN home.markets m ON m.id = r.market_id
  WHERE c.postal_code = $2 AND m.country_code = $1 AND m.status = 'ACTIVE'`;
export const SET_PROPERTY_MARKET_SQL =
  'UPDATE home.properties SET market_id = $2 WHERE id = $1 AND market_id IS DISTINCT FROM $2';
// Review finding 2 and re-review N1: the ZIP locks. A ZIP maps to one of ZIP_LOCK_BUCKETS buckets
// (the five-digit ZIP as a number, modulo the count) and the bucket to a namespaced 64-bit key
// (`hashtextextended('home.zip-coverage:' || bucket, 0)`, the repository's form for transaction
// locks), so one transaction holds at most ZIP_LOCK_BUCKETS advisory locks however long the list.
// Two ZIPs in one bucket, or a key colliding with another namespace's, only make two transactions
// wait for each other: the lock decides no data. This is the one derivation both modes use.
export const ZIP_LOCK_NAMESPACE = 'home.zip-coverage:';
/** An engineering value: 16% of PostgreSQL's default lock table (64 x 100 slots); plan M2, M9. */
export const ZIP_LOCK_BUCKETS = 1024;
export const ZIP_LOCK_KEYS_SQL = `SELECT k.key::text AS key FROM (
    SELECT DISTINCT hashtextextended('${ZIP_LOCK_NAMESPACE}' || (z::integer % ${String(ZIP_LOCK_BUCKETS)})::text, 0) AS key
    FROM unnest($1::text[]) AS z
  ) k ORDER BY k.key`;
export const LOCK_ZIP_KEY_SQL = 'SELECT pg_advisory_xact_lock($1::bigint)';
export const LOCK_ZIP_KEY_SHARED_SQL = 'SELECT pg_advisory_xact_lock_shared($1::bigint)';
// The 2026-11-26 amendment of D2: the properties with no market whose address ZIP (a US ZIP or
// ZIP+4, as `addressZipCode` reads it) the region covers, locked in `created_at, id` order, the
// order of every other multi-row locker of home.properties (`SELECT_PROPERTIES_SQL`, FOR SHARE), so
// a homeowner's list read and a coverage change can never wait on each other in a cycle; then the write,
// restricted to the locked ids, re-checking every condition in its own snapshot.
const UNRESOLVED_COVERED_CONDITION = `p.market_id IS NULL AND p.status <> 'ARCHIVED'
    AND a.country_code = 'US' AND a.postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'
    AND c.postal_code = left(a.postal_code, 5) AND c.service_region_id = $1`;
export const LOCK_UNRESOLVED_COVERED_SQL = `SELECT p.id FROM home.properties p
  JOIN home.property_addresses a ON a.property_id = p.id
  JOIN home.service_region_postal_codes c ON c.postal_code = left(a.postal_code, 5)
  WHERE ${UNRESOLVED_COVERED_CONDITION}
  ORDER BY p.created_at, p.id FOR UPDATE OF p`;
export const RECORD_COVERED_MARKETS_SQL = `UPDATE home.properties p SET market_id = m.id
  FROM home.property_addresses a, home.service_region_postal_codes c, home.service_regions r,
    home.markets m
  WHERE p.id = ANY($2::uuid[]) AND a.property_id = p.id AND ${UNRESOLVED_COVERED_CONDITION}
    AND r.id = c.service_region_id AND m.id = r.market_id AND m.status = 'ACTIVE'
    AND m.country_code = a.country_code
  RETURNING p.id AS property_id, p.market_id`;
// The region and community are derived from current coverage within the recorded market (D2); a
// community is the first, by id, whose ZIP list holds the address ZIP.
export const PROPERTY_GEOGRAPHY_SQL = `SELECT p.id AS property_id, m.id AS market_id,
    m.display_name AS market_name, m.time_zone, r.id AS service_region_id,
    r.display_name AS service_region_name, co.id AS community_id, co.display_name AS community_name
  FROM home.properties p
  LEFT JOIN home.markets m ON m.id = p.market_id
  LEFT JOIN home.property_addresses a ON a.property_id = p.id
  LEFT JOIN home.service_region_postal_codes c
    ON a.country_code = 'US' AND c.postal_code = left(a.postal_code, 5)
  LEFT JOIN home.service_regions r ON r.id = c.service_region_id AND r.market_id = p.market_id
  LEFT JOIN LATERAL (
    SELECT id, display_name FROM home.communities
    WHERE service_region_id = r.id AND left(a.postal_code, 5) = ANY (postal_codes)
    ORDER BY id LIMIT 1
  ) co ON true
  WHERE p.id = ANY($1::uuid[])`;
export const FIND_COVERAGE_SQL = `SELECT ${MARKET_COLUMNS.split(', ')
  .map((column) => `m.${column} AS m_${column}`)
  .join(', ')}, ${REGION_COLUMNS.split(', ')
  .map((column) => `r.${column} AS r_${column}`)
  .join(', ')}
  FROM home.service_region_postal_codes c
  JOIN home.service_regions r ON r.id = c.service_region_id
  JOIN home.markets m ON m.id = r.market_id
  WHERE c.postal_code = $1 AND m.status = 'ACTIVE'`;
export const LIST_MARKETS_SQL = `SELECT ${MARKET_COLUMNS} FROM home.markets ORDER BY created_at, id`;
export const LIST_REGIONS_SQL = `SELECT ${REGION_COLUMNS} FROM home.service_regions ORDER BY created_at, id`;
export const LIST_COMMUNITIES_SQL = `SELECT ${COMMUNITY_COLUMNS} FROM home.communities ORDER BY created_at, id`;
export const LIST_COVERAGE_SQL =
  'SELECT service_region_id, postal_code FROM home.service_region_postal_codes ORDER BY postal_code COLLATE "C"';
export const LOCK_MARKET_SQL = `SELECT ${MARKET_COLUMNS} FROM home.markets WHERE id = $1 FOR UPDATE`;
export const UPDATE_MARKET_SQL = `UPDATE home.markets SET display_name = $2, time_zone = $3,
  version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${MARKET_COLUMNS}`;
export const LOCK_REGION_SQL = `SELECT ${REGION_COLUMNS} FROM home.service_regions WHERE id = $1 FOR UPDATE`;
export const REGION_COVERAGE_SQL =
  'SELECT postal_code FROM home.service_region_postal_codes WHERE service_region_id = $1 ORDER BY postal_code COLLATE "C"';
export const UPDATE_REGION_SQL = `UPDATE home.service_regions SET
  display_name = COALESCE($2, display_name), status = COALESCE($3, status),
  version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${REGION_COLUMNS}`;
export const COVERED_ELSEWHERE_SQL =
  'SELECT 1 FROM home.service_region_postal_codes WHERE postal_code = ANY($1::text[]) AND service_region_id <> $2 LIMIT 1';
export const DELETE_COVERAGE_SQL =
  'DELETE FROM home.service_region_postal_codes WHERE service_region_id = $1';
export const INSERT_COVERAGE_SQL = `INSERT INTO home.service_region_postal_codes (postal_code, service_region_id)
  SELECT code, $2 FROM unnest($1::text[]) AS code`;
export const BUMP_COVERAGE_SQL = `UPDATE home.service_regions SET coverage_version = coverage_version + 1,
  version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${REGION_COLUMNS}`;
export const INSERT_COVERAGE_VERSION_SQL = `INSERT INTO home.service_region_coverage_versions
  (service_region_id, coverage_version, postal_codes, recorded_by_type, recorded_by_id)
  VALUES ($1, $2, $3::text[], $4, $5)`;
export const LOCK_COMMUNITY_SQL = `SELECT ${COMMUNITY_COLUMNS} FROM home.communities WHERE id = $1 FOR UPDATE`;
export const RENAME_COMMUNITY_SQL = `UPDATE home.communities SET display_name = $2,
  version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${COMMUNITY_COLUMNS}`;
export const FIND_ENTRY_SQL = `SELECT ${ENTRY_COLUMNS} FROM home.waitlist_entries WHERE user_id = $1 AND postal_code = $2`;
// past the cutoff whatever two clocks say: the cutoff is the withdrawal's own instant
export const RENEW_ENTRY_SQL = `UPDATE home.waitlist_entries e
  SET created_at = GREATEST(now(), i.entries_cutoff_at + interval '1 millisecond')
  FROM home.waitlist_deletion_intents i
  WHERE e.user_id = $1 AND e.postal_code = $2
    AND i.user_id = e.user_id AND i.reason = 'CONSENT_WITHDRAWN' AND i.state <> 'DELETED'
    AND e.created_at <= i.entries_cutoff_at
    AND NOT EXISTS (SELECT 1 FROM home.waitlist_deletion_intents a
      WHERE a.user_id = e.user_id AND a.reason = 'ACCOUNT_DELETION' AND a.state <> 'DELETED')
  RETURNING e.id, e.user_id, e.postal_code, e.market_id, e.created_at`;
export const INSERT_ENTRY_SQL = `INSERT INTO home.waitlist_entries (id, user_id, postal_code, market_id)
  VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, postal_code) DO NOTHING RETURNING ${ENTRY_COLUMNS}`;
export const LIST_ENTRIES_SQL = `SELECT ${ENTRY_COLUMNS} FROM home.waitlist_entries WHERE user_id = $1
  ORDER BY created_at, id`;
export const LOCK_ENTRY_SQL = `SELECT ${ENTRY_COLUMNS} FROM home.waitlist_entries WHERE id = $1 AND user_id = $2 FOR UPDATE`;
export const DELETE_ENTRIES_SQL = 'DELETE FROM home.waitlist_entries WHERE id = ANY($1::uuid[])';
export const DEMAND_SQL = `SELECT postal_code, market_id, count(*)::integer AS entries
  FROM home.waitlist_entries GROUP BY postal_code, market_id
  ORDER BY postal_code COLLATE "C", market_id NULLS FIRST`;
export const WAITLIST_SIZES_SQL = `SELECT count(market_id)::integer AS in_market,
  (count(*) - count(market_id))::integer AS no_market FROM home.waitlist_entries`;
export const GEOGRAPHY_NODE_SQL = `SELECT 'market' AS level, m.country_code, m.jurisdiction_code,
    m.id AS market_id, NULL::uuid AS service_region_id
  FROM home.markets m WHERE m.id = $1
  UNION ALL
  SELECT 'service_region', m.country_code, m.jurisdiction_code, m.id, r.id
  FROM home.service_regions r JOIN home.markets m ON m.id = r.market_id WHERE r.id = $1`;

/** The constraint PostgreSQL named, from the FIX-DATA-003 error's cause chain. */
export function violatedConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

const COVERAGE_KEY = 'service_region_postal_codes_pkey';

/** The columns of `row` whose name starts with `prefix`, without it (one side of a join). */
function prefixed(row: QueryRow, prefix: string): QueryRow {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = value;
  }
  return out;
}

function assertZipList(values: readonly string[], operation: string): void {
  if (!Array.isArray(values) || !values.every((value) => isZipCode(value))) {
    throw new TypeError(`${operation}: zip codes must be five-digit strings`);
  }
}

function only<T>(rows: readonly T[], operation: string): T {
  const [row] = rows;
  if (row === undefined) throw new Error(`${operation}: the row was not returned`);
  return row;
}

export function createGeographyRepository(): GeographyRepository {
  const repository: GeographyRepository = {
    async resolveMarketId(tx, countryCode, zipCode) {
      assertTransaction(tx, 'resolveMarketId');
      if (!isZipCode(zipCode)) throw new TypeError('resolveMarketId: zipCode must be five digits');
      const result = await tx.query<{ market_id: string }>(RESOLVE_MARKET_SQL, [
        countryCode,
        zipCode,
      ]);
      return result.rows[0]?.market_id ?? null;
    },

    async setPropertyMarket(tx, propertyId, marketId) {
      assertTransaction(tx, 'setPropertyMarket');
      assertUuid(propertyId, 'setPropertyMarket', 'propertyId');
      if (marketId !== null) assertUuid(marketId, 'setPropertyMarket', 'marketId');
      await write(tx, SET_PROPERTY_MARKET_SQL, [propertyId, marketId]);
    },

    async lockZipCodes(tx, zipCodes, mode) {
      assertTransaction(tx, 'lockZipCodes');
      assertZipList(zipCodes, 'lockZipCodes');
      if (zipCodes.length === 0) return;
      // the distinct bucket keys in ascending key order (deduplicated after bucketing), then one
      // statement per key: SQL does not promise the evaluation order of a target list, so a single
      // statement could take them in another order
      const keys = await tx.query<{ key: string }>(ZIP_LOCK_KEYS_SQL, [[...zipCodes]]);
      for (const { key } of keys.rows) {
        await tx.query(mode === 'exclusive' ? LOCK_ZIP_KEY_SQL : LOCK_ZIP_KEY_SHARED_SQL, [key]);
      }
    },

    async recordCoveredPropertyMarkets(tx, serviceRegionId) {
      assertTransaction(tx, 'recordCoveredPropertyMarkets');
      assertUuid(serviceRegionId, 'recordCoveredPropertyMarkets', 'serviceRegionId');
      const locked = await tx.query<{ id: string }>(LOCK_UNRESOLVED_COVERED_SQL, [serviceRegionId]);
      if (locked.rows.length === 0) return Object.freeze([]);
      const recorded = await write<{ property_id: string; market_id: string }>(
        tx,
        RECORD_COVERED_MARKETS_SQL,
        [serviceRegionId, locked.rows.map((row) => row.id)],
      );
      return Object.freeze(
        recorded.rows
          .map((row) => Object.freeze({ propertyId: row.property_id, marketId: row.market_id }))
          .sort((left, right) => (left.propertyId < right.propertyId ? -1 : 1)),
      );
    },

    async readPropertyGeography(tx, propertyIds) {
      assertTransaction(tx, 'readPropertyGeography');
      for (const id of propertyIds) assertUuid(id, 'readPropertyGeography', 'propertyId');
      const result = await tx.query<{
        property_id: string;
        market_id: string | null;
        market_name: string | null;
        time_zone: string | null;
        service_region_id: string | null;
        service_region_name: string | null;
        community_id: string | null;
        community_name: string | null;
      }>(PROPERTY_GEOGRAPHY_SQL, [[...propertyIds]]);
      const map = new Map<string, PropertyGeography>();
      for (const row of result.rows) {
        map.set(
          row.property_id,
          Object.freeze({
            marketId: row.market_id,
            marketName: row.market_name,
            timeZone: row.time_zone,
            serviceRegionId: row.service_region_id,
            serviceRegionName: row.service_region_name,
            communityId: row.community_id,
            communityName: row.community_name,
          }),
        );
      }
      return map;
    },

    async findCoverage(tx, zipCode) {
      assertTransaction(tx, 'findCoverage');
      if (!isZipCode(zipCode)) throw new TypeError('findCoverage: zipCode must be five digits');
      const result = await tx.query(FIND_COVERAGE_SQL, [zipCode]);
      const row = result.rows[0];
      if (row === undefined) return undefined;
      return Object.freeze({
        market: toMarket(prefixed(row, 'm_') as MarketRow),
        region: toRegion(prefixed(row, 'r_') as RegionRow),
      });
    },

    async listMarkets(tx) {
      assertTransaction(tx, 'listMarkets');
      const markets = (await tx.query<MarketRow>(LIST_MARKETS_SQL)).rows.map(toMarket);
      const regions = (await tx.query<RegionRow>(LIST_REGIONS_SQL)).rows.map(toRegion);
      const communities = (await tx.query<CommunityRow>(LIST_COMMUNITIES_SQL)).rows.map(
        toCommunity,
      );
      const coverage = (
        await tx.query<{ service_region_id: string; postal_code: string }>(LIST_COVERAGE_SQL)
      ).rows;
      return Object.freeze(
        markets.map((market) =>
          Object.freeze({
            market,
            regions: Object.freeze(
              regions
                .filter((region) => region.marketId === market.id)
                .map((region) =>
                  Object.freeze({
                    region,
                    postalCodes: Object.freeze(
                      coverage
                        .filter((row) => row.service_region_id === region.id)
                        .map((row) => row.postal_code),
                    ),
                    communities: Object.freeze(
                      communities.filter((community) => community.serviceRegionId === region.id),
                    ),
                  }),
                ),
            ),
          }),
        ),
      );
    },

    async lockMarket(tx, id) {
      assertTransaction(tx, 'lockMarket');
      assertUuid(id, 'lockMarket', 'id');
      const row = (await tx.query<MarketRow>(LOCK_MARKET_SQL, [id])).rows[0];
      return row === undefined ? undefined : toMarket(row);
    },

    async updateMarket(tx, id, change) {
      assertTransaction(tx, 'updateMarket');
      assertUuid(id, 'updateMarket', 'id');
      const result = await write<MarketRow>(tx, UPDATE_MARKET_SQL, [
        id,
        change.displayName,
        change.timeZone,
      ]);
      return toMarket(only(result.rows, 'updateMarket'));
    },

    async lockServiceRegion(tx, id) {
      assertTransaction(tx, 'lockServiceRegion');
      assertUuid(id, 'lockServiceRegion', 'id');
      const row = (await tx.query<RegionRow>(LOCK_REGION_SQL, [id])).rows[0];
      return row === undefined ? undefined : toRegion(row);
    },

    async regionPostalCodes(tx, id) {
      assertTransaction(tx, 'regionPostalCodes');
      assertUuid(id, 'regionPostalCodes', 'id');
      const result = await tx.query<{ postal_code: string }>(REGION_COVERAGE_SQL, [id]);
      return Object.freeze(result.rows.map((row) => row.postal_code));
    },

    async updateServiceRegion(tx, id, change) {
      assertTransaction(tx, 'updateServiceRegion');
      assertUuid(id, 'updateServiceRegion', 'id');
      const result = await write<RegionRow>(tx, UPDATE_REGION_SQL, [
        id,
        change.displayName ?? null,
        change.status ?? null,
      ]);
      return toRegion(only(result.rows, 'updateServiceRegion'));
    },

    async replaceCoverage(tx, id, zipCodes, actor) {
      assertTransaction(tx, 'replaceCoverage');
      assertUuid(id, 'replaceCoverage', 'id');
      assertZipList(zipCodes, 'replaceCoverage');
      assertUuid(actor.id, 'replaceCoverage', 'actor.id');
      const codes = [...new Set(zipCodes)].sort();
      // review finding 2: the ZIPs this replacement adds are locked before the list is stored, so a
      // property command resolving one of them waits for this transaction, and this transaction's
      // re-resolution waits for one already under way (plan M2)
      const current = await tx.query<{ postal_code: string }>(REGION_COVERAGE_SQL, [id]);
      const kept = new Set(current.rows.map((row) => row.postal_code));
      await repository.lockZipCodes(
        tx,
        codes.filter((code) => !kept.has(code)),
        'exclusive',
      );
      const elsewhere = await tx.query(COVERED_ELSEWHERE_SQL, [codes, id]);
      if (elsewhere.rows.length > 0) throw new AppError(HOME_POSTAL_CODE_COVERED);
      await write(tx, DELETE_COVERAGE_SQL, [id]);
      try {
        await tx.query(INSERT_COVERAGE_SQL, [codes, id]);
      } catch (error) {
        // a racing replacement of another region committed the same ZIP first
        if (isAppError(error) && violatedConstraint(error) === COVERAGE_KEY) {
          throw new AppError(HOME_POSTAL_CODE_COVERED, { cause: error });
        }
        throw translateWriteFailure(error);
      }
      const bumped = await write<RegionRow>(tx, BUMP_COVERAGE_SQL, [id]);
      const region = toRegion(only(bumped.rows, 'replaceCoverage'));
      await write(tx, INSERT_COVERAGE_VERSION_SQL, [
        id,
        region.coverageVersion,
        codes,
        actor.type,
        actor.id,
      ]);
      return region;
    },

    async lockCommunity(tx, id) {
      assertTransaction(tx, 'lockCommunity');
      assertUuid(id, 'lockCommunity', 'id');
      const row = (await tx.query<CommunityRow>(LOCK_COMMUNITY_SQL, [id])).rows[0];
      return row === undefined ? undefined : toCommunity(row);
    },

    async renameCommunity(tx, id, displayName) {
      assertTransaction(tx, 'renameCommunity');
      assertUuid(id, 'renameCommunity', 'id');
      const result = await write<CommunityRow>(tx, RENAME_COMMUNITY_SQL, [id, displayName]);
      return toCommunity(only(result.rows, 'renameCommunity'));
    },

    async findWaitlistEntry(tx, userId, zipCode) {
      assertTransaction(tx, 'findWaitlistEntry');
      assertUuid(userId, 'findWaitlistEntry', 'userId');
      const row = (await tx.query<EntryRow>(FIND_ENTRY_SQL, [userId, zipCode])).rows[0];
      return row === undefined ? undefined : toEntry(row);
    },

    async renewWaitlistEntry(tx, userId, zipCode) {
      assertTransaction(tx, 'renewWaitlistEntry');
      assertUuid(userId, 'renewWaitlistEntry', 'userId');
      const row = (await write<EntryRow>(tx, RENEW_ENTRY_SQL, [userId, zipCode])).rows[0];
      return row === undefined ? undefined : toEntry(row);
    },

    async insertWaitlistEntry(tx, entry) {
      assertTransaction(tx, 'insertWaitlistEntry');
      assertUuid(entry.id, 'insertWaitlistEntry', 'id');
      assertUuid(entry.userId, 'insertWaitlistEntry', 'userId');
      if (!isZipCode(entry.postalCode)) {
        throw new TypeError('insertWaitlistEntry: postalCode must be five digits');
      }
      if (entry.marketId !== null) assertUuid(entry.marketId, 'insertWaitlistEntry', 'marketId');
      const inserted = await write<EntryRow>(tx, INSERT_ENTRY_SQL, [
        entry.id,
        entry.userId,
        entry.postalCode,
        entry.marketId,
      ]);
      const row = inserted.rows[0];
      if (row !== undefined) return Object.freeze({ entry: toEntry(row), created: true });
      // a racing join committed first: its entry is the user's one entry for the ZIP
      const existing = (await tx.query<EntryRow>(FIND_ENTRY_SQL, [entry.userId, entry.postalCode]))
        .rows[0];
      if (existing === undefined) throw new Error('insertWaitlistEntry: the entry vanished');
      return Object.freeze({ entry: toEntry(existing), created: false });
    },

    async listWaitlistEntries(tx, userId, options) {
      assertTransaction(tx, 'listWaitlistEntries');
      assertUuid(userId, 'listWaitlistEntries', 'userId');
      const sql = options?.lock === true ? `${LIST_ENTRIES_SQL} FOR UPDATE` : LIST_ENTRIES_SQL;
      const result = await tx.query<EntryRow>(sql, [userId]);
      return Object.freeze(result.rows.map(toEntry));
    },

    async lockWaitlistEntry(tx, id, userId) {
      assertTransaction(tx, 'lockWaitlistEntry');
      assertUuid(id, 'lockWaitlistEntry', 'id');
      assertUuid(userId, 'lockWaitlistEntry', 'userId');
      const row = (await tx.query<EntryRow>(LOCK_ENTRY_SQL, [id, userId])).rows[0];
      return row === undefined ? undefined : toEntry(row);
    },

    async deleteWaitlistEntries(tx, ids) {
      assertTransaction(tx, 'deleteWaitlistEntries');
      for (const id of ids) assertUuid(id, 'deleteWaitlistEntries', 'id');
      if (ids.length === 0) return 0;
      const result = await write(tx, DELETE_ENTRIES_SQL, [[...ids]]);
      return result.rowCount;
    },

    async waitlistDemand(tx) {
      assertTransaction(tx, 'waitlistDemand');
      const result = await tx.query<{
        postal_code: string;
        market_id: string | null;
        entries: number;
      }>(DEMAND_SQL);
      return Object.freeze(
        result.rows.map((row) =>
          Object.freeze({
            postalCode: row.postal_code,
            marketId: row.market_id,
            entries: row.entries,
          }),
        ),
      );
    },

    async waitlistSizes(tx) {
      assertTransaction(tx, 'waitlistSizes');
      const result = await tx.query<{ in_market: number; no_market: number }>(WAITLIST_SIZES_SQL);
      const row = result.rows[0];
      return Object.freeze({ inMarket: row?.in_market ?? 0, noMarket: row?.no_market ?? 0 });
    },

    async geographyNode(tx, id) {
      assertTransaction(tx, 'geographyNode');
      assertUuid(id, 'geographyNode', 'id');
      const row = (
        await tx.query<{
          level: 'market' | 'service_region';
          country_code: string;
          jurisdiction_code: string;
          market_id: string;
          service_region_id: string | null;
        }>(GEOGRAPHY_NODE_SQL, [id])
      ).rows[0];
      if (row === undefined) return undefined;
      return Object.freeze({
        level: row.level,
        countryCode: row.country_code,
        jurisdictionCode: row.jurisdiction_code,
        marketId: row.market_id,
        serviceRegionId: row.service_region_id,
      });
    },
  };
  return Object.freeze(repository);
}

export const geographyRepository: GeographyRepository = createGeographyRepository();
