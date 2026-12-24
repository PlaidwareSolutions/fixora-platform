import { randomUUID } from 'node:crypto';

import { AUTH_AUTHORIZER_UNAVAILABLE } from '@fixora/platform-auth';
import type { Authorizer } from '@fixora/platform-auth';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { homeRoutes } from './routes/home.js';
import { stubApiDomains } from './test-support/domains.js';
import {
  ACTOR_KINDS,
  ALL_HOME_KEYS,
  type ActorKind,
  type HomeActor,
  type HomeActors,
} from './test-support/home-actors.js';
import { HOME_ACTOR_PROVIDERS } from './test-support/home-actor-providers.js';
import {
  ADDRESS,
  type HomeRowCounts,
  allowanceAuthorizer,
  homeRowCounts,
} from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  requestLines,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-005 part A: the authorization matrix (plan decisions D2, D3, D7, D11; section 1.2.1),
 * route-table driven, through the real pipeline and PostgreSQL. Every one of the 34 Home
 * Intelligence routes is called by every actor kind of `test-support/home-actors.ts`, and each cell
 * asserts its status and code, and for every non-2xx cell that nothing was written: no `home` row,
 * audit row, outbox row or idempotency record. The suite runs once per actor provider: provider A
 * (the test authoriser built from the permission declarations), provider B (the composed
 * Customer & Identity `Authorizer`, FIX-ID-005), which proves the household-role and `market`-scope
 * mechanics behind the `member`, `owner`, `admin` and `marketOnly` cells. Open decisions kept, not decided: OD-HOME-002-01 (a member is refused
 * create, activate and archive: 403) and OD-HOME-002-02 (read routes answer 404, never 403).
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const COMMUNITY = '4d91008d-9742-4c88-b259-c1b701ff7f1b';
/** Fixture ZIP codes, never launch data (FD-01 F-1, F-4). */
const COVERED = '99731';
const WAITLIST_ZIP = '99742';
const DECOY_ZIP = '99743';

/** A property with a system, its category fact and an equipment item, owned by the owner. */
interface Fixture {
  propertyId: string;
  systemId: string;
  equipmentId: string;
  systemFactId: string;
  equipmentFactId: string;
  version: number;
  /** FIX-HOME-009: the entries a correction names (an unrecorded id until the record route answers). */
  warrantyId: string;
  maintenanceRecordId: string;
}

/** What a cell's request is built from. */
interface Context {
  readonly fixture: Fixture;
  readonly householdId: string;
  /** The entry `leaveWaitlist` names. */
  readonly entryId: string;
}

type Group =
  | 'list'
  | 'create'
  | 'read'
  | 'command'
  | 'record'
  | 'serviceability'
  | 'join'
  | 'myEntries'
  | 'leave'
  | 'manageRead'
  | 'manage';

interface MatrixRoute {
  readonly operationId: string;
  readonly method: 'GET' | 'POST';
  readonly group: Group;
  /** The route's own permission key. */
  readonly permission: string;
  /** The status of an allowed call. */
  readonly success: number;
  readonly path: (context: Context) => string;
  readonly body?: (context: Context) => Record<string, unknown>;
  /** The geography record whose version an allowed `manage` call steps. */
  readonly versionOf?: 'market' | 'region' | 'community';
}

const P = '/api/v1/properties';
const M = '/api/v1/manage';
const at = (context: Context): string => `${P}/${context.fixture.propertyId}`;
const v = (context: Context) => ({ expected_version: context.fixture.version });

/** Geography versions an allowed `manage` call sends; stepped from each 200. */
const geography = { market: 1, region: 1, community: 1 };

/**
 * The 34 routes (FIX-HOME-009 added six, FIX-HO-015 one). Property commands run in this order on one fixture, so activation and archiving
 * come last; the set is held equal to the contract's Home operations below.
 */
const ROUTES: readonly MatrixRoute[] = [
  {
    operationId: 'listProperties',
    method: 'GET',
    group: 'list',
    permission: 'property.list',
    success: 200,
    path: () => P,
  },
  {
    operationId: 'createProperty',
    method: 'POST',
    group: 'create',
    permission: 'property.create',
    success: 201,
    path: () => P,
    body: (context) => ({ household_id: context.householdId, address: ADDRESS }),
  },
  ...(
    [
      ['getProperty', (context: Context) => at(context)],
      ['getPropertyTwin', (context: Context) => `${at(context)}/twin`],
      ['listEquipment', (context: Context) => `${at(context)}/equipment`],
      [
        'getEquipment',
        (context: Context) => `${at(context)}/equipment/${context.fixture.equipmentId}`,
      ],
      [
        'getProvenanceHistory',
        (context: Context) => `${at(context)}/facts/${context.fixture.systemFactId}/provenance`,
      ],
    ] as const
  ).map(([operationId, path]): MatrixRoute => ({
    operationId,
    method: 'GET',
    group: 'read',
    permission: 'property.read',
    success: 200,
    path,
  })),
  {
    operationId: 'updatePropertyAddress',
    method: 'POST',
    group: 'command',
    permission: 'property.update',
    success: 200,
    path: (context) => `${at(context)}/address`,
    body: (context) => ({ ...v(context), address: ADDRESS }),
  },
  {
    operationId: 'addPropertySystem',
    method: 'POST',
    group: 'command',
    permission: 'property.update',
    success: 201,
    path: (context) => `${at(context)}/systems`,
    body: (context) => ({ ...v(context), category_key: 'roofing' }),
  },
  {
    operationId: 'addEquipment',
    method: 'POST',
    group: 'command',
    permission: 'equipment.write',
    success: 201,
    path: (context) => `${at(context)}/equipment`,
    body: (context) => ({
      ...v(context),
      system_id: context.fixture.systemId,
      category_key: 'thermostat',
    }),
  },
  {
    operationId: 'identifyEquipment',
    method: 'POST',
    group: 'command',
    permission: 'equipment.write',
    success: 201,
    path: (context) => `${at(context)}/equipment/${context.fixture.equipmentId}/identification`,
    body: (context) => ({ ...v(context), identifier_type: 'serial', value: 'MATRIX-SERIAL-7741' }),
  },
  {
    operationId: 'disputePropertyFact',
    method: 'POST',
    group: 'command',
    permission: 'fact.dispute',
    success: 200,
    path: (context) => `${at(context)}/facts/${context.fixture.systemFactId}/dispute`,
    body: v,
  },
  {
    operationId: 'supersedePropertyFact',
    method: 'POST',
    group: 'command',
    permission: 'property.update',
    success: 201,
    path: (context) => `${at(context)}/facts/${context.fixture.equipmentFactId}/supersede`,
    body: (context) => ({ ...v(context), value: 'air_handler' }),
  },
  // FIX-HOME-009 (plan D-8, D-13, D-14): no expected version; a correction names the entry just recorded
  ...(
    [
      ['listWarranties', (context: Context) => `${at(context)}/warranties`],
      ['listMaintenanceRecords', (context: Context) => `${at(context)}/maintenance-records`],
      // FIX-HO-015 (plan D-3): the history read, property.read through the D5 check
      ['listServiceHistory', (context: Context) => `${at(context)}/service-history`],
    ] as const
  ).map(([operationId, path]): MatrixRoute => ({
    operationId,
    method: 'GET',
    group: 'read',
    permission: 'property.read',
    success: 200,
    path,
  })),
  {
    operationId: 'recordWarranty',
    method: 'POST',
    group: 'record',
    permission: 'property.update',
    success: 201,
    path: (context) => `${at(context)}/warranties`,
    body: (context) => ({
      subject: { type: 'equipment', id: context.fixture.equipmentId },
      provider_name: 'Matrix warranty provider',
      start_date: '2025-01-01',
    }),
  },
  {
    operationId: 'correctWarranty',
    method: 'POST',
    group: 'record',
    permission: 'property.update',
    success: 201,
    path: (context) => `${at(context)}/warranties/${context.fixture.warrantyId}/correction`,
    body: () => ({ subject: { type: 'property', id: null }, provider_name: 'Matrix corrected' }),
  },
  {
    operationId: 'recordMaintenanceCompletion',
    method: 'POST',
    group: 'record',
    permission: 'property.update',
    success: 201,
    path: (context) => `${at(context)}/maintenance-records`,
    body: (context) => ({
      subject: { type: 'system', id: context.fixture.systemId },
      performed_on: '2025-06-01',
      description: 'Matrix maintenance entry',
    }),
  },
  {
    operationId: 'correctMaintenanceRecord',
    method: 'POST',
    group: 'record',
    permission: 'property.update',
    success: 201,
    path: (context) =>
      `${at(context)}/maintenance-records/${context.fixture.maintenanceRecordId}/correction`,
    body: () => ({
      subject: { type: 'property', id: null },
      performed_on: '2025-06-02',
      description: 'Matrix maintenance corrected',
    }),
  },
  {
    operationId: 'activateProperty',
    method: 'POST',
    group: 'command',
    permission: 'property.activate',
    success: 200,
    path: (context) => `${at(context)}/activate`,
    body: v,
  },
  {
    operationId: 'archiveProperty',
    method: 'POST',
    group: 'command',
    permission: 'property.archive',
    success: 200,
    path: (context) => `${at(context)}/archive`,
    body: v,
  },
  {
    operationId: 'checkServiceability',
    method: 'GET',
    group: 'serviceability',
    permission: 'serviceability.check',
    success: 200,
    path: () => `/api/v1/serviceability?postal_code=${WAITLIST_ZIP}`,
  },
  {
    operationId: 'joinWaitlist',
    method: 'POST',
    group: 'join',
    permission: 'waitlist.join',
    success: 201,
    path: () => '/api/v1/waitlist-entries',
    body: () => ({ postal_code: WAITLIST_ZIP }),
  },
  {
    operationId: 'listMyWaitlistEntries',
    method: 'GET',
    group: 'myEntries',
    permission: 'waitlist.read',
    success: 200,
    path: () => '/api/v1/waitlist-entries',
  },
  {
    operationId: 'leaveWaitlist',
    method: 'POST',
    group: 'leave',
    permission: 'waitlist.leave',
    success: 200,
    path: (context) => `/api/v1/waitlist-entries/${context.entryId}/leave`,
  },
  {
    operationId: 'listMarkets',
    method: 'GET',
    group: 'manageRead',
    permission: 'geography.read',
    success: 200,
    path: () => `${M}/markets`,
  },
  {
    operationId: 'getWaitlistDemand',
    method: 'GET',
    group: 'manageRead',
    permission: 'waitlist.read-demand',
    success: 200,
    path: () => `${M}/waitlist-demand`,
  },
  {
    operationId: 'updateMarket',
    method: 'POST',
    group: 'manage',
    permission: 'geography.manage',
    success: 200,
    versionOf: 'market',
    path: () => `${M}/markets/${MARKET}`,
    body: () => ({ expected_version: geography.market, display_name: 'Matrix market name' }),
  },
  {
    operationId: 'renameServiceRegion',
    method: 'POST',
    group: 'manage',
    permission: 'geography.manage',
    success: 200,
    versionOf: 'region',
    path: () => `${M}/service-regions/${REGION}`,
    body: () => ({ expected_version: geography.region, display_name: 'Matrix region name' }),
  },
  {
    operationId: 'renameCommunity',
    method: 'POST',
    group: 'manage',
    permission: 'geography.manage',
    success: 200,
    versionOf: 'community',
    path: () => `${M}/communities/${COMMUNITY}`,
    body: () => ({ expected_version: geography.community, display_name: 'Matrix community name' }),
  },
  {
    operationId: 'updateServiceRegionCoverage',
    method: 'POST',
    group: 'manage',
    permission: 'geography.manage',
    success: 200,
    versionOf: 'region',
    path: () => `${M}/service-regions/${REGION}/coverage`,
    body: () => ({ expected_version: geography.region, postal_codes: [COVERED] }),
  },
  {
    operationId: 'openServiceRegion',
    method: 'POST',
    group: 'manage',
    permission: 'geography.manage',
    success: 200,
    versionOf: 'region',
    path: () => `${M}/service-regions/${REGION}/open`,
    body: () => ({ expected_version: geography.region }),
  },
  {
    operationId: 'closeServiceRegion',
    method: 'POST',
    group: 'manage',
    permission: 'geography.manage',
    success: 200,
    versionOf: 'region',
    path: () => `${M}/service-regions/${REGION}/close`,
    body: () => ({ expected_version: geography.region }),
  },
];

const PROPERTY_GROUPS: ReadonlySet<Group> = new Set(['read', 'command', 'record']);
const SELF_SERVICE_GROUPS: ReadonlySet<Group> = new Set([
  'serviceability',
  'join',
  'myEntries',
  'leave',
]);

interface Cell {
  readonly status: number;
  readonly code?: string;
}

const UNAUTHENTICATED: Cell = { status: 401, code: 'AUTH_REQUIRED' };
const FORBIDDEN: Cell = { status: 403, code: 'AUTH_FORBIDDEN' };
const HIDDEN: Cell = { status: 404, code: 'HOME_PROPERTY_NOT_FOUND' };

/** OD-HOME-002-01 (open; deny kept): what a household member is refused. */
const MEMBER_REFUSED: ReadonlySet<string> = new Set([
  'property.create',
  'property.activate',
  'property.archive',
]);

/**
 * The expected cell of the plan's section 1.2.1 on a fresh (not archived) property. The `marketOnly`
 * holder holds only a `market` assignment (R9), so under both providers the property list answers 403
 * to it as every other route does (the plan's first "200 empty" cell assumed a homeowner role beside
 * the assignment; the test of deviation 1 shows that actor answers 200).
 */
function expectedCell(route: MatrixRoute, kind: ActorKind): Cell {
  if (kind === 'anonymous') return UNAUTHENTICATED;
  const allowed: Cell = { status: route.success };
  switch (route.group) {
    case 'list':
      return kind === 'marketOnly' ? FORBIDDEN : allowed;
    case 'create':
      return kind === 'owner' || kind === 'admin' ? allowed : FORBIDDEN;
    case 'read':
      return kind === 'stranger' || kind === 'marketOnly' ? HIDDEN : allowed;
    case 'record':
      // FIX-HOME-009 review M-1 (FD-13 statement 1): the household's own entries are never
      // written through a staff grant (ADR-0012 R17 (b)); only the household path (R17 (a))
      if (kind === 'stranger' || kind === 'marketOnly') return HIDDEN;
      if (kind === 'admin') return FORBIDDEN;
      return allowed;
    case 'command':
      if (kind === 'stranger' || kind === 'marketOnly') return HIDDEN;
      if (kind === 'member' && MEMBER_REFUSED.has(route.permission)) return FORBIDDEN;
      return allowed;
    case 'serviceability':
    case 'join':
    case 'myEntries':
    case 'leave':
      return kind === 'marketOnly' ? FORBIDDEN : allowed;
    case 'manageRead':
    case 'manage':
      return kind === 'admin' ? allowed : FORBIDDEN;
  }
}

/** The cell on an `ARCHIVED` property: every allowed command is refused with 409, the history read 404. */
function archivedCell(route: MatrixRoute, kind: ActorKind): Cell {
  const fresh = expectedCell(route, kind);
  // FIX-HO-015: ListServiceHistory reads no archived property (FIX-HOME-008 D-10, specification
  // section 18): every reader the pipeline admits gets the unknown property's answer
  if (route.operationId === 'listServiceHistory' && fresh.status < 400) return HIDDEN;
  if ((route.group !== 'command' && route.group !== 'record') || fresh.status >= 400) return fresh;
  return { status: 409, code: 'HOME_PROPERTY_ARCHIVED' };
}

const PATH_PREFIXES = [
  '/api/v1/properties',
  '/api/v1/serviceability',
  '/api/v1/waitlist-entries',
  '/api/v1/manage/markets',
  '/api/v1/manage/service-regions',
  '/api/v1/manage/communities',
  '/api/v1/manage/waitlist-demand',
];

describe.each(HOME_ACTOR_PROVIDERS)('FIX-HOME-005 authorization matrix, $name', (provider) => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let home: HomeActors | undefined;
  const h = (): HomeActors => {
    if (home === undefined) throw new Error('actors not set up');
    return home;
  };
  /** A user who holds every Home key except the route's own (the precise-deny cases of AC-02). */
  let partial: Principal;
  /** An entry of the admin's, which no other actor may leave. */
  let decoyEntryId = '';

  const actor = (kind: ActorKind): HomeActor => h().actors[kind];
  const principalOf = (kind: ActorKind): Principal => {
    const found = actor(kind).principal;
    if (found === undefined) throw new Error(`${kind} has no principal`);
    return found;
  };

  function send(
    route: MatrixRoute,
    principal: Principal | undefined,
    context: Context,
  ): Promise<CallResult> {
    return a().call({
      operationId: route.operationId,
      method: route.method,
      path: route.path(context),
      ...(principal === undefined ? {} : { principal }),
      ...(route.body === undefined ? {} : { body: route.body(context) }),
    });
  }

  const correlationOf = (result: CallResult): string =>
    (result.body.meta as { correlation_id: string }).correlation_id;

  async function grantWaitlistConsent(userId: string): Promise<void> {
    await runWithContext({ correlation_id: randomUUID() }, () =>
      a().faults.transaction((tx) =>
        a().application.commands.grantConsent(tx, {
          actor: { type: 'user', userId },
          consentType: 'waitlist',
        }),
      ),
    );
  }

  /** A fresh property of the owner's household (version 3), related to it. */
  async function propertyFixture(): Promise<Fixture> {
    const owner = principalOf('owner');
    const created = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: P,
      principal: owner,
      body: { household_id: h().householdId, address: ADDRESS },
    });
    expect(created.status).toBe(201);
    const propertyId = created.data.property_id as string;
    await h().relate(propertyId);
    const system = await a().call({
      operationId: 'addPropertySystem',
      method: 'POST',
      path: `${P}/${propertyId}/systems`,
      principal: owner,
      body: { expected_version: 1, category_key: 'heating_cooling' },
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const item = await a().call({
      operationId: 'addEquipment',
      method: 'POST',
      path: `${P}/${propertyId}/equipment`,
      principal: owner,
      body: { expected_version: 2, system_id: systemId, category_key: 'furnace' },
    });
    expect(item.status).toBe(201);
    return {
      propertyId,
      systemId,
      equipmentId: (item.data.equipment as { equipment_id: string }).equipment_id,
      systemFactId: (system.data.fact as { fact_id: string }).fact_id,
      equipmentFactId: (item.data.fact as { fact_id: string }).fact_id,
      version: item.data.version as number,
      warrantyId: randomUUID(),
      maintenanceRecordId: randomUUID(),
    };
  }

  /** A 200 read body is the fixture's own: its property, equipment and fact (AC-01, AC-14). */
  function expectOwnBody(route: MatrixRoute, result: CallResult, fixture: Fixture): void {
    const data = result.data;
    const label = route.operationId;
    switch (route.operationId) {
      case 'getProperty':
        expect(data.property_id, label).toBe(fixture.propertyId);
        break;
      case 'getPropertyTwin': {
        expect((data.property as { property_id: string }).property_id, label).toBe(
          fixture.propertyId,
        );
        const ids = (data.equipment as { equipment_id: string }[]).map((item) => item.equipment_id);
        expect(ids, label).toContain(fixture.equipmentId);
        break;
      }
      case 'listEquipment': {
        const items = data.equipment as { equipment_id: string; system_id?: string }[];
        expect(items.length, label).toBeGreaterThan(0);
        expect(
          items.map((item) => item.equipment_id),
          label,
        ).toContain(fixture.equipmentId);
        for (const item of items) {
          if (item.system_id !== undefined) expect(item.system_id, label).toBe(fixture.systemId);
        }
        break;
      }
      case 'getEquipment':
        expect(JSON.stringify(data), label).toContain(fixture.equipmentId);
        expect(JSON.stringify(data), label).toContain(fixture.equipmentFactId);
        break;
      case 'getProvenanceHistory':
        expect([data.property_id, data.fact_id], label).toEqual([
          fixture.propertyId,
          fixture.systemFactId,
        ]);
        break;
      // FIX-HOME-009: the fixture's own (empty at this point of the sequence) lists
      case 'listWarranties':
        expect([data.property_id, data.warranties], label).toEqual([fixture.propertyId, []]);
        break;
      case 'listMaintenanceRecords':
        expect([data.property_id, data.maintenance_records], label).toEqual([
          fixture.propertyId,
          [],
        ]);
        break;
      // FIX-HO-015: no completed work on the fixture (and placeholder C: only the caller's own)
      case 'listServiceHistory':
        expect([data.property_id, data.entries, data.next_after], label).toEqual([
          fixture.propertyId,
          [],
          null,
        ]);
        break;
      default:
        throw new Error(`no body check for ${label}`);
    }
  }

  async function entriesOf(userId: string): Promise<string[]> {
    const rows = await a().admin.rows<{ id: string }>(
      'SELECT id::text AS id FROM home.waitlist_entries WHERE user_id = $1 ORDER BY id',
      [userId],
    );
    return rows.map((row) => row.id);
  }

  /** Sends a cell and asserts it; a refused cell must leave every row count unchanged. */
  async function assertCell(
    route: MatrixRoute,
    kind: ActorKind,
    context: Context,
    expected: Cell,
  ): Promise<CallResult> {
    const before: HomeRowCounts | undefined =
      expected.status >= 400 ? await homeRowCounts(a().admin) : undefined;
    const result = await send(route, actor(kind).principal, context);
    expect([kind, route.operationId, result.status, result.code]).toEqual([
      kind,
      route.operationId,
      expected.status,
      expected.code,
    ]);
    if (before !== undefined) {
      expect(await homeRowCounts(a().admin), `${kind} ${route.operationId} wrote`).toEqual(before);
    }
    return result;
  }

  beforeAll(async () => {
    api = await startIdentityApi();
    // each provider starts on a fresh database, so the geography records are back at version 1
    Object.assign(geography, { market: 1, region: 1, community: 1 });
    // registration switches the authoriser, so every user exists before the provider installs its own
    partial = (await activeUser(a())).principal;
    home = await provider.setUp(a());
    for (const kind of ACTOR_KINDS) {
      const userId = actor(kind).userId;
      if (userId !== undefined) await grantWaitlistConsent(userId);
    }
    const decoy = await a().call({
      operationId: 'joinWaitlist',
      method: 'POST',
      path: '/api/v1/waitlist-entries',
      principal: principalOf('admin'),
      body: { postal_code: DECOY_ZIP },
    });
    expect(decoy.status).toBe(201);
    decoyEntryId = decoy.data.waitlist_entry_id as string;
  });

  afterAll(async () => {
    await api?.close();
  });

  test('AC-01: the table is the 34 Home Intelligence routes, the composed ones and the contract operations alike', () => {
    const operationIds = ROUTES.map((route) => route.operationId).sort();
    const published = a()
      .contract.operations.filter((operation) =>
        PATH_PREFIXES.some((prefix) => operation.path.startsWith(prefix)),
      )
      // FIX-DIAG-013: a Diagnosis & AI route on a property; its cells are in the Diagnosis matrix
      .filter((operation) => operation.operationId !== 'readEquipmentLabel')
      .map((operation) => operation.operationId)
      .sort();
    expect(operationIds).toEqual(published);
    expect(
      homeRoutes(stubApiDomains().homeIntelligence)
        .map((route) => route.operationId)
        .sort(),
    ).toEqual(operationIds);
    // FIX-HOME-009 adds six; FIX-HO-015 the history read
    expect(operationIds).toHaveLength(34);
    // each row names the permission its composed route declares
    const declared = new Map(
      homeRoutes(stubApiDomains().homeIntelligence).map((route) => [
        route.operationId,
        route.access?.permission.key,
      ]),
    );
    for (const route of ROUTES) {
      expect(declared.get(route.operationId), route.operationId).toBe(route.permission);
    }
  });

  test.each(ACTOR_KINDS)(
    'AC-01, AC-02, AC-03, AC-04, AC-14: every route answers %s its cell, and a refused cell writes nothing',
    async (kind) => {
      const fixture = await propertyFixture();
      const own = actor(kind).userId;
      // a self-service actor leaves the entry its own join created; any other the decoy
      let entryId = decoyEntryId;
      for (const route of ROUTES) {
        const context: Context = { fixture, householdId: h().householdId, entryId };
        const expected = expectedCell(route, kind);
        const result = await assertCell(route, kind, context, expected);
        if (result.status >= 400) continue;
        if (route.group === 'command') fixture.version = result.data.version as number;
        if (route.operationId === 'recordWarranty') {
          fixture.warrantyId = result.data.warranty_id as string;
        }
        if (route.operationId === 'recordMaintenanceCompletion') {
          fixture.maintenanceRecordId = result.data.maintenance_record_id as string;
        }
        if (route.versionOf !== undefined) {
          geography[route.versionOf] = result.data.version as number;
        }
        if (route.group === 'join') entryId = result.data.waitlist_entry_id as string;
        if (route.group === 'myEntries' && own !== undefined) {
          // a user sees only their own entries
          const listed = (result.data.entries as { waitlist_entry_id: string }[])
            .map((entry) => entry.waitlist_entry_id)
            .sort();
          expect(listed).toEqual(await entriesOf(own));
          expect(listed).toContain(entryId);
        }
        if (route.group === 'read') expectOwnBody(route, result, fixture);
        if (route.group === 'list') {
          const ids = (result.data.properties as { property_id: string }[]).map(
            (property) => property.property_id,
          );
          if (kind === 'owner') expect(ids).toContain(fixture.propertyId);
          // the stranger relates to no property: its 200 is an empty list, never the fixture's
          if (kind === 'stranger') expect(ids).toEqual([]);
        }
        if (route.operationId === 'getWaitlistDemand') {
          // the demand query carries no user id (AC-04)
          const text = JSON.stringify(result.body);
          for (const other of ACTOR_KINDS) {
            const userId = actor(other).userId;
            if (userId !== undefined) expect(text).not.toContain(userId);
          }
        }
      }
      // the decoy entry was left by no one
      const admin = actor('admin').userId;
      if (admin !== undefined) expect(await entriesOf(admin)).toContain(decoyEntryId);
      if (kind === 'admin') {
        // the manage sequence left the region closed with the fixture coverage
        const [market] = (
          await a().call({
            operationId: 'listMarkets',
            method: 'GET',
            path: `${M}/markets`,
            principal: principalOf('admin'),
          })
        ).data.markets as { service_regions: { status: string }[] }[];
        expect(market?.service_regions[0]?.status).toBe('CLOSED');
      }
    },
  );

  test('AC-01, AC-14: on an ARCHIVED property every allowed command answers 409 HOME_PROPERTY_ARCHIVED and the reads still answer; nothing is written', async () => {
    const fixture = await propertyFixture();
    const archived = await a().call({
      operationId: 'archiveProperty',
      method: 'POST',
      path: `${P}/${fixture.propertyId}/archive`,
      principal: principalOf('owner'),
      body: { expected_version: fixture.version },
    });
    expect(archived.status).toBe(200);
    fixture.version = archived.data.version as number;
    const context: Context = { fixture, householdId: h().householdId, entryId: decoyEntryId };
    for (const kind of ACTOR_KINDS) {
      for (const route of ROUTES.filter((candidate) => PROPERTY_GROUPS.has(candidate.group))) {
        await assertCell(route, kind, context, archivedCell(route, kind));
      }
    }
  });

  test('AC-02: a caller without the route permission answers 403 (404 on the five reads, reading R-1, OD-HOME-002-02); nothing is written', async () => {
    const fixture = await propertyFixture();
    const context: Context = { fixture, householdId: h().householdId, entryId: decoyEntryId };
    try {
      for (const route of ROUTES) {
        // every Home key but the route's own, on this property and this household
        a().authorizer.use(
          allowanceAuthorizer([
            {
              principal: partial,
              keys: ALL_HOME_KEYS.filter((key) => key !== route.permission),
              resources: [fixture.propertyId, h().householdId],
            },
          ]),
        );
        const before = await homeRowCounts(a().admin);
        const refused = await send(route, partial, context);
        const expected = route.group === 'read' ? HIDDEN : FORBIDDEN;
        expect([route.operationId, refused.status, refused.code]).toEqual([
          route.operationId,
          expected.status,
          expected.code,
        ]);
        expect(await homeRowCounts(a().admin), route.operationId).toEqual(before);
      }
    } finally {
      h().apply();
    }
  });

  test('AC-03: a hidden property answers every property route exactly as an unknown id does, and an allowed id with no row the same', async () => {
    const fixture = await propertyFixture();
    const unknown: Fixture = { ...fixture, propertyId: randomUUID() };
    const context = (of: Fixture): Context => ({
      fixture: of,
      householdId: h().householdId,
      entryId: decoyEntryId,
    });
    const before = await homeRowCounts(a().admin);
    for (const route of ROUTES.filter((candidate) => PROPERTY_GROUPS.has(candidate.group))) {
      for (const kind of ['stranger', 'marketOnly'] as const) {
        const hidden = await send(route, principalOf(kind), context(fixture));
        const missing = await send(route, principalOf(kind), context(unknown));
        expect([kind, route.operationId, hidden.status, hidden.code]).toEqual([
          kind,
          route.operationId,
          404,
          'HOME_PROPERTY_NOT_FOUND',
        ]);
        expect([missing.status, missing.body.error]).toEqual([hidden.status, hidden.body.error]);
        expect(Object.keys(missing.body).sort()).toEqual(Object.keys(hidden.body).sort());
      }
      const hidden = await send(route, principalOf('stranger'), context(fixture));
      const absent = await send(route, principalOf('admin'), context(unknown));
      if (route.group === 'record') {
        // FIX-HOME-009 review M-1: the staff grant is refused before the property is looked up, so
        // the admin gets the same 403 on an id with no row as on the fixture (no existence oracle)
        const present = await send(route, principalOf('admin'), context(fixture));
        expect([route.operationId, absent.status, absent.code]).toEqual([
          route.operationId,
          403,
          'AUTH_FORBIDDEN',
        ]);
        expect([present.status, present.body.error]).toEqual([absent.status, absent.body.error]);
        continue;
      }
      // the admin may reach any property: an id with no row is the same 404 (failure inventory)
      expect([route.operationId, absent.status, absent.body.error]).toEqual([
        route.operationId,
        hidden.status,
        hidden.body.error,
      ]);
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('FIX-HOME-009 review m-5 (provider B): a staff member who is also a household member records and corrects entries as a member (201)', async () => {
    const setUp = h().staffHouseholdMember;
    if (setUp === undefined) return; // provider A holds no real staff assignment
    const both = await setUp();
    const fixture = await propertyFixture();
    const context: Context = { fixture, householdId: h().householdId, entryId: decoyEntryId };
    for (const operationId of [
      'recordWarranty',
      'correctWarranty',
      'recordMaintenanceCompletion',
      'correctMaintenanceRecord',
    ]) {
      const route = ROUTES.find((candidate) => candidate.operationId === operationId);
      if (route === undefined) throw new Error(`no route ${operationId}`);
      const result = await send(route, both.principal, context);
      expect([operationId, result.status, result.code]).toEqual([operationId, 201, undefined]);
      if (operationId === 'recordWarranty') fixture.warrantyId = result.data.warranty_id as string;
      if (operationId === 'recordMaintenanceCompletion') {
        fixture.maintenanceRecordId = result.data.maintenance_record_id as string;
      }
    }
    // the same person's staff grant alone, on a property outside the household, is still refused
    const outside = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: P,
      principal: principalOf('owner'),
      body: { household_id: h().householdId, address: ADDRESS },
    });
    expect(outside.status).toBe(201);
    const foreign: Context = {
      ...context,
      fixture: { ...fixture, propertyId: outside.data.property_id as string },
    };
    const route = ROUTES.find((candidate) => candidate.operationId === 'recordWarranty');
    if (route === undefined) throw new Error('no route recordWarranty');
    const refused = await send(route, both.principal, foreign);
    expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  test("AC-03: another property's system, equipment and fact ids under a property the caller may reach answer exactly as an unknown id does, and write nothing", async () => {
    const own = await propertyFixture();
    const other = await propertyFixture();
    const names = [
      'getEquipment',
      'getProvenanceHistory',
      'identifyEquipment',
      'disputePropertyFact',
      'supersedePropertyFact',
      'addEquipment',
    ];
    // the same route on the owner's property A, naming B's ids, and naming ids that exist nowhere
    const foreign: Fixture = {
      ...own,
      systemId: other.systemId,
      equipmentId: other.equipmentId,
      systemFactId: other.systemFactId,
      equipmentFactId: other.equipmentFactId,
    };
    const nowhere: Fixture = {
      ...own,
      systemId: randomUUID(),
      equipmentId: randomUUID(),
      systemFactId: randomUUID(),
      equipmentFactId: randomUUID(),
    };
    const context = (fixture: Fixture): Context => ({
      fixture,
      householdId: h().householdId,
      entryId: decoyEntryId,
    });
    for (const operationId of names) {
      const route = ROUTES.find((candidate) => candidate.operationId === operationId);
      if (route === undefined) throw new Error(`no route ${operationId}`);
      const before = await homeRowCounts(a().admin);
      const absent = await send(route, principalOf('owner'), context(nowhere));
      expect(absent.status, `${operationId} unknown id`).toBe(404);
      const refused = await send(route, principalOf('owner'), context(foreign));
      expect([operationId, refused.status, refused.code]).toEqual([
        operationId,
        absent.status,
        absent.code,
      ]);
      expect(Object.keys(refused.body).sort(), operationId).toEqual(
        Object.keys(absent.body).sort(),
      );
      expect(await homeRowCounts(a().admin), operationId).toEqual(before);
    }
  });

  test("AC-04: another user's waitlist entry answers 404 to every actor allowed to leave, and is kept", async () => {
    const leave = ROUTES.find((route) => route.operationId === 'leaveWaitlist');
    if (leave === undefined) throw new Error('no leave route');
    const fixture = await propertyFixture();
    const owner = actor('owner').userId ?? '';
    const joined = await a().call({
      operationId: 'joinWaitlist',
      method: 'POST',
      path: '/api/v1/waitlist-entries',
      principal: principalOf('owner'),
      body: { postal_code: DECOY_ZIP },
    });
    expect(joined.status).toBe(201);
    const entryId = joined.data.waitlist_entry_id as string;
    const context: Context = { fixture, householdId: h().householdId, entryId };
    for (const kind of ['stranger', 'member', 'admin'] as const) {
      await assertCell(leave, kind, context, {
        status: 404,
        code: 'HOME_WAITLIST_ENTRY_NOT_FOUND',
      });
    }
    expect(await entriesOf(owner)).toContain(entryId);
  });

  test('AC-05: the authoriser unavailable, or answering a malformed decision, fails closed with 503 AUTH_AUTHORIZER_UNAVAILABLE on every route; nothing is written', async () => {
    const fixture = await propertyFixture();
    const context: Context = { fixture, householdId: h().householdId, entryId: decoyEntryId };
    const malformed: Authorizer = {
      name: 'malformed-test-authorizer',
      decide: () => Promise.resolve('yes' as never),
    };
    try {
      for (const fault of ['unavailable', 'malformed'] as const) {
        if (fault === 'unavailable') a().authorizer.fail(new Error('authoriser down'));
        else a().authorizer.use(malformed);
        const before = await homeRowCounts(a().admin);
        for (const route of ROUTES) {
          for (const kind of ['owner', 'admin'] as const) {
            const refused = await send(route, principalOf(kind), context);
            expect([fault, kind, route.operationId, refused.status, refused.code]).toEqual([
              fault,
              kind,
              route.operationId,
              503,
              AUTH_AUTHORIZER_UNAVAILABLE.code,
            ]);
            expect((refused.body.error as { retryable: boolean }).retryable).toBe(true);
          }
        }
        expect(await homeRowCounts(a().admin), fault).toEqual(before);
      }
      if (h().provesRoles) {
        // the real authoriser's own outage: it cannot read its permission data
        h().apply();
        expect(a().authorizer.real).toBe(true);
        a().faults.onStatement((sql) => {
          if (sql.includes('FROM identity.permissions WHERE key = $1')) {
            throw new Error('injected permission lookup failure');
          }
        });
        const before = await homeRowCounts(a().admin);
        for (const route of ROUTES) {
          for (const kind of ['owner', 'admin'] as const) {
            const refused = await send(route, principalOf(kind), context);
            expect([kind, route.operationId, refused.status, refused.code]).toEqual([
              kind,
              route.operationId,
              503,
              AUTH_AUTHORIZER_UNAVAILABLE.code,
            ]);
          }
        }
        expect(await homeRowCounts(a().admin), 'real outage').toEqual(before);
      }
    } finally {
      a().faults.onStatement(undefined);
      h().apply();
    }
  });

  test('D11: a denial is a request log line with its code, operation and internal actor, never a home.commands count; a domain refusal is counted by code; no line carries the address', async () => {
    const fixture = await propertyFixture();
    const context: Context = { fixture, householdId: h().householdId, entryId: decoyEntryId };
    const route = (operationId: string): MatrixRoute => {
      const found = ROUTES.find((candidate) => candidate.operationId === operationId);
      if (found === undefined) throw new Error(`no route ${operationId}`);
      return found;
    };
    const commandCounts = (from: number) =>
      a()
        .metrics.slice(from)
        .filter((record) => record.kind === 'metric' && record.name === 'home.commands');
    a().sink.clear();
    let mark = a().metrics.length;
    const forbidden = await send(route('archiveProperty'), principalOf('member'), context);
    const hidden = await send(route('updatePropertyAddress'), principalOf('stranger'), context);
    const anonymous = await send(route('getProperty'), undefined, context);
    expect([forbidden.status, hidden.status, anonymous.status]).toEqual([403, 404, 401]);
    // the pipeline refused before any command ran
    expect(commandCounts(mark)).toEqual([]);
    const lines = requestLines(a().sink);
    const lineOf = (result: CallResult) =>
      lines.find((line) => line.correlation_id === correlationOf(result));
    expect(lineOf(forbidden)).toMatchObject({
      operation_id: 'archiveProperty',
      status: 403,
      error_code: 'AUTH_FORBIDDEN',
      actor_id: actor('member').userId,
    });
    expect(lineOf(hidden)).toMatchObject({
      operation_id: 'updatePropertyAddress',
      status: 404,
      error_code: 'HOME_PROPERTY_NOT_FOUND',
      actor_id: actor('stranger').userId,
    });
    expect(lineOf(anonymous)).toMatchObject({
      operation_id: 'getProperty',
      status: 401,
      error_code: 'AUTH_REQUIRED',
    });
    // a refusal inside the command is counted with its code
    mark = a().metrics.length;
    const stale = await send(route('addPropertySystem'), principalOf('owner'), {
      ...context,
      fixture: { ...fixture, version: fixture.version + 5 },
    });
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(commandCounts(mark)).toEqual([
      expect.objectContaining({
        labels: {
          operation: 'AddPropertySystem',
          result: 'refused',
          error_code: 'VERSION_CONFLICT',
        },
      }),
    ]);
    // the calls that carry the other values the tests send: a serial number and a waitlist ZIP code
    const identified = await send(route('identifyEquipment'), principalOf('owner'), context);
    const joined = await send(route('joinWaitlist'), principalOf('owner'), context);
    const checked = await send(route('checkServiceability'), principalOf('owner'), context);
    expect([identified.status, joined.status, checked.status]).toEqual([201, 201, 200]);
    // each of them has its request line in the sink, so the scan below covers them
    const sentLines = requestLines(a().sink);
    for (const result of [identified, joined, checked]) {
      expect(
        sentLines.some((line) => line.correlation_id === correlationOf(result)),
        'request line',
      ).toBe(true);
    }
    const text = JSON.stringify(a().sink.records).replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi,
      '<id>',
    );
    for (const secret of [
      ADDRESS.line1,
      ADDRESS.line2,
      ADDRESS.city,
      ADDRESS.postal_code,
      'MATRIX-SERIAL-7741',
      WAITLIST_ZIP,
    ]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  test('AC-04, R9: a real market-scoped assignment grants no Home key; with the automatic homeowner assignment beside it the property list answers 200 empty (deviation 1)', async () => {
    if (!h().provesRoles) return;
    const list = ROUTES.find((route) => route.operationId === 'listProperties');
    if (list === undefined) throw new Error('no list route');
    const fixture = await propertyFixture();
    const context: Context = { fixture, householdId: h().householdId, entryId: decoyEntryId };
    const market = h().market;
    if (market === undefined) throw new Error('provider B offers the market probe');
    // the fixture is what it claims: one active market assignment, no other active assignment
    expect(await market.activeScopes()).toEqual(['market']);
    const alone = await send(list, principalOf('marketOnly'), context);
    expect([alone.status, alone.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    // a second user with the same kind of market assignment AND the homeowner assignment every
    // registration gives (OD-ID-002-03): the homeowner's property.list key answers, the market adds nothing
    const both = await market.withHomeowner();
    const withHomeowner = await send(list, both.principal, context);
    expect(withHomeowner.status).toBe(200);
    expect(withHomeowner.data.properties).toEqual([]);
    // and the market assignment still reaches no property
    const hidden = await send(
      ROUTES.find((route) => route.operationId === 'getProperty') ?? list,
      both.principal,
      context,
    );
    expect([hidden.status, hidden.code]).toEqual([404, 'HOME_PROPERTY_NOT_FOUND']);
  });

  test('the self-service groups and the management groups are the routes FIX-HOME-006 declares with no resource', () => {
    const composed = new Map(
      homeRoutes(stubApiDomains().homeIntelligence).map((route) => [route.operationId, route]),
    );
    for (const route of ROUTES) {
      const resource = composed.get(route.operationId)?.access?.resource;
      const unbound =
        SELF_SERVICE_GROUPS.has(route.group) ||
        route.group === 'manage' ||
        route.group === 'manageRead' ||
        route.group === 'list';
      expect(resource === undefined, route.operationId).toBe(unbound);
    }
  });
});
