import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { withoutRandomIds } from '@fixora/test-utils/leak-check';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ADDRESS,
  HOME_KEYS,
  allow,
  createPropertyCall,
  homeRowCounts,
  homeowner,
} from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-006 geography through the real pipeline and PostgreSQL (plan section 1.5): the
 * serviceability check with fixture coverage (AC-03), the property's market reference and geography
 * on the property and twin responses (AC-04, AC-15), the privileged commands for `platform_admin`
 * with their audit rows and their refusals (AC-09), version conflicts and a coverage change seen by
 * the next check (AC-10), and the IANA time-zone check (AC-11). The ZIP codes are test fixtures,
 * never launch data; the seeded region is opened only here (FD-01 F-1, F-4).
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const COMMUNITY = '4d91008d-9742-4c88-b259-c1b701ff7f1b';
const COVERED = '99701';
const OTHER_COVERED = '99702';
const UNCOVERED = '99799';

const ADMIN_KEYS = [
  'serviceability.check',
  'waitlist.join',
  'waitlist.leave',
  'waitlist.read',
  'geography.read',
  'geography.manage',
  'waitlist.read-demand',
];
const HOMEOWNER_KEYS = ['serviceability.check', 'waitlist.join', 'waitlist.leave', 'waitlist.read'];

/**
 * An answer without its two random ids, which can hold the same few digits as a refused value by
 * chance. Everything else of the answer is still searched.
 */
const withoutRequestIds = ({ body }: CallResult): string => {
  const meta = body.meta as Record<string, unknown>;
  expect(meta).toMatchObject({
    request_id: expect.any(String) as string,
    correlation_id: expect.any(String) as string,
  });
  return JSON.stringify({
    ...body,
    meta: { ...meta, request_id: undefined, correlation_id: undefined },
  });
};
/** Audit rows without the random id of the actor, for the same reason. */
const withoutActor = (rows: readonly { readonly actor_id: string }[]): string =>
  JSON.stringify(rows.map((row) => ({ ...row, actor_id: undefined })));

describe('FIX-HOME-006 geography through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let adminId: string;
  let resident: { principal: Principal; userId: string; householdId: string };
  let marketOnly: Principal;

  beforeAll(async () => {
    api = await startIdentityApi();
    const staff = await activeUser(a());
    admin = staff.principal;
    adminId = staff.userId;
    resident = await homeowner(a());
    marketOnly = (await activeUser(a())).principal;
    // the fake authoriser in the shape of R12 and R9: platform_admin holds every key; a homeowner
    // the self-service ones and the Home property keys; a market assignment grants nothing
    allow(a(), [
      { principal: admin, keys: ADMIN_KEYS },
      { principal: resident.principal, keys: [...HOMEOWNER_KEYS, ...HOME_KEYS] },
    ]);
  });

  afterAll(async () => {
    await api?.close();
  });

  const check = (principal: Principal, postal: string): Promise<CallResult> =>
    a().call({
      operationId: 'checkServiceability',
      method: 'GET',
      path: `/api/v1/serviceability?postal_code=${encodeURIComponent(postal)}`,
      principal,
    });
  const manage = (
    principal: Principal,
    operationId: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<CallResult> =>
    a().call({ operationId, method: 'POST', path: `/api/v1/manage${path}`, principal, body });
  const markets = async (): Promise<Record<string, unknown>[]> => {
    const listed = await a().call({
      operationId: 'listMarkets',
      method: 'GET',
      path: '/api/v1/manage/markets',
      principal: admin,
    });
    expect(listed.status).toBe(200);
    return listed.data.markets as Record<string, unknown>[];
  };
  const regionVersion = async (): Promise<number> => {
    const [market] = await markets();
    const [region] = (market?.service_regions ?? []) as { version: number }[];
    return region?.version ?? 0;
  };
  const geographyAudit = (resourceType: string, resourceId: string) =>
    a().admin.rows<{
      actor_type: string;
      actor_id: string;
      action: string;
      before_summary: unknown;
      after_summary: unknown;
    }>(
      'SELECT actor_type, actor_id, action, before_summary, after_summary FROM platform.audit_events WHERE resource_type = $1 AND resource_id = $2 ORDER BY occurred_at, audit_id',
      [resourceType, resourceId],
    );
  const lastWritesAreHomeOnly = (): void => {
    const writes = a().recording.writes.at(-1);
    expect(writes).toBeDefined();
    if (writes !== undefined) assertSingleDomainWrites(writes, { domain: 'home' });
  };

  test('the seeded geography reads back through ListMarkets: one market, its closed region, its community', async () => {
    const [market, ...rest] = await markets();
    expect(rest).toEqual([]);
    expect(market).toMatchObject({
      market_id: MARKET,
      country_code: 'US',
      jurisdiction_code: 'US-TX',
      status: 'ACTIVE',
      version: 1,
      service_regions: [
        {
          service_region_id: REGION,
          status: 'CLOSED',
          coverage_version: 0,
          postal_codes: [],
          communities: [{ community_id: COMMUNITY, postal_codes: [] }],
        },
      ],
    });
  });

  test('AC-03: with no coverage every ZIP is out of area with the waitlist offered; an invalid ZIP is 400 without the value', async () => {
    const answer = await check(resident.principal, UNCOVERED);
    expect(answer.status).toBe(200);
    expect(answer.data).toEqual({
      postal_code: UNCOVERED,
      result: 'out_of_area',
      serviceable: false,
      waitlist_offered: true,
      market: null,
      service_region: null,
    });
    for (const bad of ['9970', 'abcde', '99701-12', '']) {
      const refused = await check(resident.principal, bad);
      expect(refused.status, bad).toBe(400);
      expect(refused.code).toBe('HOME_REQUEST_INVALID');
      expect(refused.body.error).toMatchObject({ details: { fields: ['postal_code'] } });
      if (bad !== '') expect(withoutRequestIds(refused)).not.toContain(bad);
    }
    const missing = await a().call({
      operationId: 'checkServiceability',
      method: 'GET',
      path: '/api/v1/serviceability',
      principal: resident.principal,
    });
    expect(missing.code).toBe('HOME_REQUEST_INVALID');
    expect(
      (
        await a().call({
          operationId: 'checkServiceability',
          method: 'GET',
          path: `/api/v1/serviceability?postal_code=${UNCOVERED}`,
        })
      ).status,
    ).toBe(401);
  });

  test('AC-09, AC-10: coverage replacement by platform_admin is versioned and audited by size; a stale version is VERSION_CONFLICT; the next check sees it', async () => {
    const version = await regionVersion();
    a().recording.clearWrites();
    const replaced = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${REGION}/coverage`,
      { expected_version: version, postal_codes: [OTHER_COVERED, COVERED, COVERED] },
    );
    expect(replaced.status).toBe(200);
    expect(replaced.data).toMatchObject({
      service_region_id: REGION,
      status: 'CLOSED',
      coverage_version: 1,
      postal_codes: [COVERED, OTHER_COVERED],
      version: version + 1,
    });
    lastWritesAreHomeOnly();
    const stale = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${REGION}/coverage`,
      {
        expected_version: version,
        postal_codes: [],
      },
    );
    expect(stale.status).toBe(409);
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.body.error).toMatchObject({ details: { current_version: version + 1 } });
    // a closed region of a known market: out of area, the market named
    const closed = await check(resident.principal, COVERED);
    expect(closed.data).toMatchObject({
      result: 'out_of_area',
      serviceable: false,
      waitlist_offered: true,
      market: { market_id: MARKET, time_zone: 'America/Chicago' },
      service_region: { service_region_id: REGION, status: 'CLOSED' },
    });
    const audit = await geographyAudit('service_region', REGION);
    expect(audit.at(-1)).toEqual({
      actor_type: 'user',
      actor_id: adminId,
      action: 'home.service_region.coverage.replace',
      before_summary: {
        display_name: 'Placeholder service region',
        status: 'CLOSED',
        version,
        coverage_version: 0,
        coverage_size: 0,
      },
      after_summary: {
        display_name: 'Placeholder service region',
        status: 'CLOSED',
        version: version + 1,
        coverage_version: 1,
        coverage_size: 2,
      },
    });
    expect(withoutRandomIds(withoutActor(audit))).not.toContain(COVERED);
  });

  test('AC-03, AC-09: opening the region makes its ZIPs serviceable; opening twice is refused; closing reverses it', async () => {
    const version = await regionVersion();
    const opened = await manage(admin, 'openServiceRegion', `/service-regions/${REGION}/open`, {
      expected_version: version,
    });
    expect(opened.status).toBe(200);
    expect(opened.data).toMatchObject({ status: 'OPEN', version: version + 1 });
    const served = await check(resident.principal, `${COVERED}-1234`);
    expect(served.data).toEqual({
      postal_code: COVERED,
      result: 'serviceable',
      serviceable: true,
      waitlist_offered: false,
      market: {
        market_id: MARKET,
        display_name: 'Placeholder market (corridor to be named)',
        time_zone: 'America/Chicago',
      },
      service_region: {
        service_region_id: REGION,
        display_name: 'Placeholder service region',
        status: 'OPEN',
      },
    });
    expect((await check(resident.principal, UNCOVERED)).data).toMatchObject({
      result: 'out_of_area',
      market: null,
    });
    const twice = await manage(admin, 'openServiceRegion', `/service-regions/${REGION}/open`, {
      expected_version: version + 1,
    });
    expect(twice.code).toBe('HOME_SERVICE_REGION_TRANSITION_INVALID');
    expect(twice.body.error).toMatchObject({ details: { current_status: 'OPEN' } });
    const closed = await manage(admin, 'closeServiceRegion', `/service-regions/${REGION}/close`, {
      expected_version: version + 1,
    });
    expect(closed.data).toMatchObject({ status: 'CLOSED', version: version + 2 });
    expect((await check(resident.principal, COVERED)).data).toMatchObject({
      result: 'out_of_area',
    });
    const actions = (await geographyAudit('service_region', REGION)).map((row) => row.action);
    expect(actions.slice(-2)).toEqual(['home.service_region.open', 'home.service_region.close']);
    // leave it open for the property tests below
    await manage(admin, 'openServiceRegion', `/service-regions/${REGION}/open`, {
      expected_version: version + 2,
    });
  });

  test('AC-09, AC-11: renames and the time zone, audited before and after; a zone outside the IANA list and a stale version are refused', async () => {
    const bad = await manage(admin, 'updateMarket', `/markets/${MARKET}`, {
      expected_version: 1,
      time_zone: 'Mars/Olympus_Mons',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ details: { fields: ['time_zone'] } });
    const renamed = await manage(admin, 'updateMarket', `/markets/${MARKET}`, {
      expected_version: 1,
      display_name: 'Fixture market name',
    });
    expect(renamed.status).toBe(200);
    expect(renamed.data).toMatchObject({
      display_name: 'Fixture market name',
      time_zone: 'America/Chicago',
      version: 2,
    });
    const zone = await manage(admin, 'updateMarket', `/markets/${MARKET}`, {
      expected_version: 2,
      time_zone: 'America/New_York',
    });
    expect(zone.data).toMatchObject({ time_zone: 'America/New_York', version: 3 });
    expect(
      (
        await manage(admin, 'updateMarket', `/markets/${MARKET}`, {
          expected_version: 2,
          display_name: 'Stale',
        })
      ).code,
    ).toBe('VERSION_CONFLICT');
    // back to the seeded zone, so the rest of the suite reads it
    await manage(admin, 'updateMarket', `/markets/${MARKET}`, {
      expected_version: 3,
      time_zone: 'America/Chicago',
    });
    expect((await geographyAudit('market', MARKET)).slice(0, 2)).toEqual([
      {
        actor_type: 'user',
        actor_id: adminId,
        action: 'home.market.update',
        before_summary: {
          display_name: 'Placeholder market (corridor to be named)',
          time_zone: 'America/Chicago',
          status: 'ACTIVE',
          version: 1,
        },
        after_summary: {
          display_name: 'Fixture market name',
          time_zone: 'America/Chicago',
          status: 'ACTIVE',
          version: 2,
        },
      },
      expect.objectContaining({ action: 'home.market.update' }),
    ]);
    const regionRenamed = await manage(admin, 'renameServiceRegion', `/service-regions/${REGION}`, {
      expected_version: await regionVersion(),
      display_name: 'Fixture region name',
    });
    expect(regionRenamed.data).toMatchObject({ display_name: 'Fixture region name' });
    const communityRenamed = await manage(admin, 'renameCommunity', `/communities/${COMMUNITY}`, {
      expected_version: 1,
      display_name: 'Fixture community name',
    });
    expect(communityRenamed.data).toMatchObject({
      display_name: 'Fixture community name',
      version: 2,
    });
    expect(await geographyAudit('community', COMMUNITY)).toEqual([
      {
        actor_type: 'user',
        actor_id: adminId,
        action: 'home.community.rename',
        before_summary: { display_name: 'Placeholder community', version: 1 },
        after_summary: { display_name: 'Fixture community name', version: 2 },
      },
    ]);
    const unknown = await manage(admin, 'renameCommunity', `/communities/${MARKET}`, {
      expected_version: 1,
      display_name: 'x',
    });
    expect(unknown.code).toBe('HOME_GEOGRAPHY_NOT_FOUND');
  });

  test('AC-09: a homeowner and a market-assignment holder are refused every privileged command (403) and nothing is written', async () => {
    const before = await homeRowCounts(a().admin);
    const calls: [string, string, Record<string, unknown>][] = [
      ['updateMarket', `/markets/${MARKET}`, { expected_version: 1, display_name: 'x' }],
      [
        'renameServiceRegion',
        `/service-regions/${REGION}`,
        { expected_version: 1, display_name: 'x' },
      ],
      ['renameCommunity', `/communities/${COMMUNITY}`, { expected_version: 1, display_name: 'x' }],
      [
        'updateServiceRegionCoverage',
        `/service-regions/${REGION}/coverage`,
        { expected_version: 1, postal_codes: [] },
      ],
      ['openServiceRegion', `/service-regions/${REGION}/open`, { expected_version: 1 }],
      ['closeServiceRegion', `/service-regions/${REGION}/close`, { expected_version: 1 }],
    ];
    for (const principal of [resident.principal, marketOnly]) {
      for (const [operationId, path, body] of calls) {
        const refused = await manage(principal, operationId, path, body);
        expect(refused.status, operationId).toBe(403);
        expect(refused.code).toBe('AUTH_FORBIDDEN');
      }
      for (const [operationId, path] of [
        ['listMarkets', '/api/v1/manage/markets'],
        ['getWaitlistDemand', '/api/v1/manage/waitlist-demand'],
      ] as const) {
        const refused = await a().call({ operationId, method: 'GET', path, principal });
        expect(refused.status, operationId).toBe(403);
      }
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('AC-04, AC-15: CreateProperty and UpdatePropertyAddress record the market from the ZIP, or null, and never refuse; the responses and the twin carry the geography', async () => {
    const created = await createPropertyCall(a(), resident.principal, resident.householdId, {
      address: { ...ADDRESS, postal_code: `${COVERED}-0001` },
    });
    expect(created.status).toBe(201);
    const propertyId = created.data.property_id as string;
    const covered = {
      market_id: MARKET,
      market_name: 'Fixture market name',
      time_zone: 'America/Chicago',
      service_region_id: REGION,
      service_region_name: 'Fixture region name',
      community_id: null,
      community_name: null,
    };
    expect(created.data.geography).toEqual(covered);
    expect(
      await a().admin.rows('SELECT market_id FROM home.properties WHERE id = $1', [propertyId]),
    ).toEqual([{ market_id: MARKET }]);
    const read = await a().call({
      operationId: 'getProperty',
      method: 'GET',
      path: `/api/v1/properties/${propertyId}`,
      principal: resident.principal,
    });
    expect(read.data.geography).toEqual(covered);
    const twin = await a().call({
      operationId: 'getPropertyTwin',
      method: 'GET',
      path: `/api/v1/properties/${propertyId}/twin`,
      principal: resident.principal,
    });
    expect((twin.data.property as Record<string, unknown>).geography).toEqual(covered);

    // an out-of-area address is accepted (OD-HOME-006-01) and records no market
    const moved = await a().call({
      operationId: 'updatePropertyAddress',
      method: 'POST',
      path: `/api/v1/properties/${propertyId}/address`,
      principal: resident.principal,
      body: { expected_version: 1, address: { ...ADDRESS, postal_code: UNCOVERED } },
    });
    expect(moved.status).toBe(200);
    const none = {
      market_id: null,
      market_name: null,
      time_zone: null,
      service_region_id: null,
      service_region_name: null,
      community_id: null,
      community_name: null,
    };
    expect(moved.data.geography).toEqual(none);
    expect(
      await a().admin.rows('SELECT market_id FROM home.properties WHERE id = $1', [propertyId]),
    ).toEqual([{ market_id: null }]);

    // a non-US address and no address at all are accepted with no market
    const abroad = await createPropertyCall(a(), resident.principal, resident.householdId, {
      address: {
        line1: '1 Fixture Road',
        city: 'Fixture',
        region_code: 'ON',
        postal_code: COVERED,
        country_code: 'CA',
      },
    });
    expect(abroad.status).toBe(201);
    expect(abroad.data.geography).toEqual(none);
    const bare = await createPropertyCall(a(), resident.principal, resident.householdId, {
      address: null,
    });
    expect(bare.data.geography).toEqual(none);
  });

  test('D2: a coverage change does not re-resolve a recorded market; the region is derived from current coverage', async () => {
    const created = await createPropertyCall(a(), resident.principal, resident.householdId, {
      address: { ...ADDRESS, postal_code: OTHER_COVERED },
    });
    const propertyId = created.data.property_id as string;
    expect(created.data.geography).toMatchObject({
      market_id: MARKET,
      service_region_id: REGION,
    });
    const version = await regionVersion();
    await manage(admin, 'updateServiceRegionCoverage', `/service-regions/${REGION}/coverage`, {
      expected_version: version,
      postal_codes: [COVERED],
    });
    const read = await a().call({
      operationId: 'getProperty',
      method: 'GET',
      path: `/api/v1/properties/${propertyId}`,
      principal: resident.principal,
    });
    expect(read.data.geography).toMatchObject({
      market_id: MARKET,
      time_zone: 'America/Chicago',
      service_region_id: null,
    });
  });

  // the amendment of 2026-11-26 to D2 (FIX-VS-004 finding 1; plan
  // home-market-after-coverage-change-plan.md M1 to M6)
  const geographyOf = async (propertyId: string): Promise<Record<string, unknown>> => {
    const read = await a().call({
      operationId: 'getProperty',
      method: 'GET',
      path: `/api/v1/properties/${propertyId}`,
      principal: resident.principal,
    });
    expect(read.status).toBe(200);
    return read.data.geography as Record<string, unknown>;
  };
  const marketRecords = (propertyId: string) => geographyAudit('property', propertyId);
  const recordsOf = async (propertyId: string) =>
    (await marketRecords(propertyId)).filter((row) => row.action === 'home.property.market.record');
  const outboxCount = async (): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.outbox_events',
        )
      )[0]?.n,
    );
  const regionCoverage = async (): Promise<string[]> => {
    const [market] = await markets();
    const [region] = (market?.service_regions ?? []) as { postal_codes: string[] }[];
    return region?.postal_codes ?? [];
  };

  test('amendment of 2026-11-26: a coverage change records the market of homes created before their ZIP was covered, audited by the administrator, with no event; every other home is untouched', async () => {
    const PRE = '99703';
    const create = async (address: unknown): Promise<string> => {
      const created = await createPropertyCall(a(), resident.principal, resident.householdId, {
        address,
      });
      expect(created.status).toBe(201);
      return created.data.property_id as string;
    };
    const early = await create({ ...ADDRESS, postal_code: `${PRE}-0042` });
    const abroad = await create({
      line1: '1 Fixture Road',
      city: 'Fixture',
      region_code: 'ON',
      postal_code: PRE,
      country_code: 'CA',
    });
    const bare = await create(null);
    const outside = await create({ ...ADDRESS, postal_code: UNCOVERED });
    const kept = await create({ ...ADDRESS, postal_code: COVERED });
    const archived = await create({ ...ADDRESS, postal_code: PRE });
    const archive = await a().call({
      operationId: 'archiveProperty',
      method: 'POST',
      path: `/api/v1/properties/${archived}/archive`,
      principal: resident.principal,
      body: { expected_version: 1 },
    });
    expect(archive.status).toBe(200);
    expect((await geographyOf(early)).market_id).toBeNull();

    const before = await outboxCount();
    const version = await regionVersion();
    const list = [...new Set([...(await regionCoverage()), PRE])].sort();
    const key = crypto.randomUUID();
    a().recording.clearWrites();
    const replaced = await a().call({
      operationId: 'updateServiceRegionCoverage',
      method: 'POST',
      path: `/api/v1/manage/service-regions/${REGION}/coverage`,
      principal: admin,
      key,
      body: { expected_version: version, postal_codes: list },
    });
    expect(replaced.status).toBe(200);
    const coverageVersion = replaced.data.coverage_version as number;
    lastWritesAreHomeOnly();

    // the home whose ZIP is now covered has its market, and its region derives from it
    expect(await geographyOf(early)).toMatchObject({
      market_id: MARKET,
      time_zone: 'America/Chicago',
      service_region_id: REGION,
    });
    expect(await recordsOf(early)).toEqual([
      {
        actor_type: 'user',
        actor_id: adminId,
        action: 'home.property.market.record',
        before_summary: { market_id: null },
        after_summary: {
          market_id: MARKET,
          service_region_id: REGION,
          coverage_version: coverageVersion,
        },
      },
    ]);
    expect(withoutRandomIds(withoutActor(await marketRecords(early)))).not.toContain(PRE);
    // a non-US address, no address, a ZIP outside the list and an archived home: no market, no row
    for (const untouched of [abroad, bare, outside, archived]) {
      expect((await geographyOf(untouched)).market_id, untouched).toBeNull();
      expect(await recordsOf(untouched)).toEqual([]);
    }
    // a home with a market keeps it and gets no row
    expect((await geographyOf(kept)).market_id).toBe(MARKET);
    expect(await recordsOf(kept)).toEqual([]);
    // no event: the market is derived data (plan M3)
    expect(await outboxCount()).toBe(before);

    // a replay of the same key and a stale version write nothing new
    const replay = await a().call({
      operationId: 'updateServiceRegionCoverage',
      method: 'POST',
      path: `/api/v1/manage/service-regions/${REGION}/coverage`,
      principal: admin,
      key,
      body: { expected_version: version, postal_codes: list },
    });
    expect([replay.status, replay.data]).toEqual([200, replaced.data]);
    const stale = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${REGION}/coverage`,
      { expected_version: version, postal_codes: list },
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await recordsOf(early)).toHaveLength(1);
    expect(await regionVersion()).toBe(version + 1);
  });

  test('amendment of 2026-11-26 (plan M5): re-applying the current list reaches a home whose ZIP was already covered when the fix shipped; a second re-application records nothing', async () => {
    const created = await createPropertyCall(a(), resident.principal, resident.householdId, {
      address: { ...ADDRESS, postal_code: COVERED },
    });
    const stuck = created.data.property_id as string;
    // the state a home created before its ZIP was covered is left in by the code before this fix
    // (FIX-VS-004 finding 1): simulated here, the one direct write of the suite
    await a().admin.rows('UPDATE home.properties SET market_id = NULL WHERE id = $1', [stuck]);
    expect((await geographyOf(stuck)).service_region_id).toBeNull();
    const list = await regionCoverage();
    expect(list).toContain(COVERED);
    const version = await regionVersion();
    const first = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${REGION}/coverage`,
      { expected_version: version, postal_codes: list },
    );
    expect(first.status).toBe(200);
    expect(first.data.postal_codes).toEqual(list);
    expect(await geographyOf(stuck)).toMatchObject({
      market_id: MARKET,
      service_region_id: REGION,
    });
    expect(await recordsOf(stuck)).toHaveLength(1);
    const second = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${REGION}/coverage`,
      { expected_version: version + 1, postal_codes: list },
    );
    expect(second.status).toBe(200);
    expect(await recordsOf(stuck)).toHaveLength(1);
    // the first re-application's version is stale now
    const stale = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${REGION}/coverage`,
      { expected_version: version, postal_codes: list },
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
  });

  test('a ZIP another region covers is refused for a second region (HOME_POSTAL_CODE_COVERED), without echoing it', async () => {
    const second = '6c8f0b6a-6c58-4e4b-9a5c-2f0d6a9c4e21';
    await a().admin.rows(
      `INSERT INTO home.service_regions (id, market_id, display_name, status) VALUES ($1, $2, 'Fixture second region', 'CLOSED')`,
      [second, MARKET],
    );
    const refused = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${second}/coverage`,
      {
        expected_version: 1,
        postal_codes: [COVERED],
      },
    );
    expect(refused.status).toBe(409);
    expect(refused.code).toBe('HOME_POSTAL_CODE_COVERED');
    expect(withoutRequestIds(refused)).not.toContain(COVERED);
    const invalid = await manage(
      admin,
      'updateServiceRegionCoverage',
      `/service-regions/${second}/coverage`,
      {
        expected_version: 1,
        postal_codes: ['1234'],
      },
    );
    expect(invalid.status).toBe(400);
  });
});
