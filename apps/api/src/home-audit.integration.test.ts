import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runWithContext } from '@fixora/platform-observability';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { type HomeActors, allowanceActorProvider } from './test-support/home-actors.js';
import { ADDRESS, homeRowCounts } from './test-support/home-api.js';
import {
  type CallInput,
  type CallResult,
  type IdentityApi,
  type Principal,
  TEST_SYSTEM_ACTOR_ID,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-005 part A: the audit inventory (plan decisions D4 and D8; section 1.2.2) through the
 * real pipeline and PostgreSQL. Every one of the 19 material Home Intelligence actions runs once and
 * leaves exactly one audit row of its action, with the internal actor id, the request and correlation ids of its
 * request and the resource, and with no address part, ZIP code, serial or model, fact or category
 * value, provider subject or e-mail address anywhere in the row (FD-14 statement 3). Queries and a
 * repeat join write none; refused and failed commands write none. AC-07's positive half: each
 * command FIX-HOME-004 maps to an event appends exactly one outbox row of the mapped type, and every
 * FIX-HOME-006 command appends none; the assertion enables itself once the seven Home events are
 * `registered` in `contracts/events/registry.json` (D8).
 */

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const COMMUNITY = '4d91008d-9742-4c88-b259-c1b701ff7f1b';

/** Fixture values whose presence in an audit row would be a leak; never launch data. */
const SERIAL = 'AUDIT-SERIAL-90211';
const MOVED = Object.freeze({
  ...ADDRESS,
  line1: '19 Lantern Egret Court',
  line2: 'Suite 44Q',
  city: 'Marrowfield',
  postal_code: '77461',
});
const COVERAGE = ['99751', '99752'];
const WAITLIST_ZIP = '99761';
/** A home created before its ZIP is covered (the amendment of 2026-11-26): no market until it is. */
const LATE_ZIP = '99753';
const CATEGORY_VALUES = ['heating_cooling', 'furnace', 'air_handler', 'plumbing'];

/** FIX-HOME-004 D1: the event each property command appends. */
const EVENT_OF: Readonly<Record<string, string>> = Object.freeze({
  'home.property.create': 'fixora.home_intelligence.property_created',
  'home.property.address.update': 'fixora.home_intelligence.property_updated',
  'home.property.activate': 'fixora.home_intelligence.property_updated',
  'home.property.archive': 'fixora.home_intelligence.property_updated',
  'home.property_system.add': 'fixora.home_intelligence.property_system_added',
  'home.equipment.add': 'fixora.home_intelligence.equipment_added',
  'home.equipment.identify': 'fixora.home_intelligence.equipment_identified',
  'home.fact.dispute': 'fixora.home_intelligence.property_fact_disputed',
  'home.fact.supersede': 'fixora.home_intelligence.property_fact_superseded',
});

/** D8: the guard reads the registry, the fact the positive half depends on. */
function homeEventsRegistered(): boolean {
  const registry = JSON.parse(
    readFileSync(resolve(repositoryRoot, 'contracts/events/registry.json'), 'utf8'),
  ) as
    | { events?: { event_type: string; status: string }[] }
    | { event_type: string; status: string }[];
  const events = Array.isArray(registry) ? registry : (registry.events ?? []);
  const wanted = new Set(Object.values(EVENT_OF));
  const registered = events.filter(
    (event) => wanted.has(event.event_type) && event.status === 'registered',
  );
  return registered.length === wanted.size;
}
const EVENTS_REGISTERED = homeEventsRegistered();

/** uuids and long hex digests are masked first: a random uuid can hold a fixture ZIP's digits. */
const IDENTIFIER = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi;
const EMAIL = /[^\s"@]+@[^\s"@]+\.[a-z]{2,}/i;

interface AuditRow extends Record<string, unknown> {
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string | null;
  readonly resource_id: string | null;
  readonly correlation_id: string | null;
  readonly request_id: string | null;
}

/** One inventory entry: what ran and what its row must say. */
interface Recorded {
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly actorType: 'user' | 'system';
  readonly actorId: string;
  readonly correlationId: string;
  /** None on the system removal path, which runs in a job's unit of work. */
  readonly requestId: string | null;
}

describe('FIX-HOME-005 audit inventory', () => {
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
  const inventory: Recorded[] = [];
  const principalOf = (kind: 'owner' | 'admin' | 'stranger'): Principal => {
    const found = h().actors[kind].principal;
    if (found === undefined) throw new Error(`${kind} has no principal`);
    return found;
  };
  const userOf = (kind: 'owner' | 'admin' | 'stranger'): string => h().actors[kind].userId ?? '';

  const meta = (result: CallResult) =>
    result.body.meta as { correlation_id: string; request_id: string };
  const auditCount = async (): Promise<number> => (await homeRowCounts(a().admin)).audit;
  const auditOf = (correlationId: string): Promise<AuditRow[]> =>
    a().admin.rows<AuditRow>(
      `SELECT actor_type, actor_id::text AS actor_id, action, resource_type, resource_id,
         before_summary, after_summary, reason, correlation_id, request_id
       FROM platform.audit_events WHERE correlation_id = $1 ORDER BY occurred_at, audit_id`,
      [correlationId],
    );
  const outboxOf = (correlationId: string) =>
    a().admin.rows<{ event_type: string; actor_id: string }>(
      'SELECT event_type, actor_id::text AS actor_id FROM platform.outbox_events WHERE correlation_id::text = $1',
      [correlationId],
    );

  /**
   * Runs one material action over HTTP: the response's status, exactly one more audit row, and the
   * inventory entry for the row checks below.
   */
  async function material(
    kind: 'owner' | 'admin' | 'stranger',
    input: Omit<CallInput, 'principal'>,
    status: number,
    action: string,
    resource: (result: CallResult) => [string, string],
  ): Promise<CallResult> {
    const before = await auditCount();
    const result = await a().call({ ...input, principal: principalOf(kind) });
    expect([action, result.status, result.code]).toEqual([action, status, undefined]);
    expect(await auditCount(), action).toBe(before + 1);
    const [resourceType, resourceId] = resource(result);
    inventory.push({
      action,
      resourceType,
      resourceId,
      actorType: 'user',
      actorId: userOf(kind),
      correlationId: meta(result).correlation_id,
      requestId: meta(result).request_id,
    });
    return result;
  }

  beforeAll(async () => {
    api = await startIdentityApi();
    home = await allowanceActorProvider.setUp(a());
    await runWithContext({ correlation_id: randomUUID() }, () =>
      a().faults.transaction((tx) =>
        a().application.commands.grantConsent(tx, {
          actor: { type: 'user', userId: userOf('stranger') },
          consentType: 'waitlist',
        }),
      ),
    );
  });

  afterAll(async () => {
    await api?.close();
  });

  afterEach(() => {
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
  });

  test('every material action leaves exactly one audit row (19 actions)', async () => {
    const onProperty = (id: string) => (): [string, string] => ['property', id];
    const created = await material(
      'owner',
      {
        operationId: 'createProperty',
        method: 'POST',
        path: '/api/v1/properties',
        body: { household_id: h().householdId, address: ADDRESS },
      },
      201,
      'home.property.create',
      (result) => ['property', result.data.property_id as string],
    );
    const id = created.data.property_id as string;
    await h().relate(id);
    let version = 1;
    const command = async (
      operationId: string,
      path: string,
      body: Record<string, unknown>,
      status: number,
      action: string,
    ): Promise<CallResult> => {
      const result = await material(
        'owner',
        {
          operationId,
          method: 'POST',
          path: `/api/v1/properties/${id}${path}`,
          body: { expected_version: version, ...body },
        },
        status,
        action,
        onProperty(id),
      );
      version = result.data.version as number;
      return result;
    };
    await command(
      'updatePropertyAddress',
      '/address',
      { address: MOVED },
      200,
      'home.property.address.update',
    );
    const system = await command(
      'addPropertySystem',
      '/systems',
      { category_key: 'heating_cooling' },
      201,
      'home.property_system.add',
    );
    const systemId = (system.data.system as { system_id: string }).system_id;
    const systemFact = (system.data.fact as { fact_id: string }).fact_id;
    const item = await command(
      'addEquipment',
      '/equipment',
      { system_id: systemId, category_key: 'furnace' },
      201,
      'home.equipment.add',
    );
    const equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    const equipmentFact = (item.data.fact as { fact_id: string }).fact_id;
    await command(
      'identifyEquipment',
      `/equipment/${equipmentId}/identification`,
      { identifier_type: 'serial', value: SERIAL },
      201,
      'home.equipment.identify',
    );
    await command(
      'disputePropertyFact',
      `/facts/${systemFact}/dispute`,
      {},
      200,
      'home.fact.dispute',
    );
    await command(
      'supersedePropertyFact',
      `/facts/${equipmentFact}/supersede`,
      { value: 'air_handler' },
      201,
      'home.fact.supersede',
    );
    await command('activateProperty', '/activate', {}, 200, 'home.property.activate');
    await command('archiveProperty', '/archive', {}, 200, 'home.property.archive');

    // FIX-HOME-006 privileged geography, as the admin
    const manage = (
      operationId: string,
      path: string,
      body: Record<string, unknown>,
      action: string,
      resource: [string, string],
    ) =>
      material(
        'admin',
        { operationId, method: 'POST', path: `/api/v1/manage${path}`, body },
        200,
        action,
        () => resource,
      );
    await manage(
      'updateMarket',
      `/markets/${MARKET}`,
      { expected_version: 1, display_name: 'Audit market name' },
      'home.market.update',
      ['market', MARKET],
    );
    let region = 1;
    const onRegion = async (
      operationId: string,
      path: string,
      body: Record<string, unknown>,
      action: string,
    ) => {
      const result = await manage(
        operationId,
        `/service-regions/${REGION}${path}`,
        { expected_version: region, ...body },
        action,
        ['service_region', REGION],
      );
      region = result.data.version as number;
    };
    await onRegion(
      'renameServiceRegion',
      '',
      { display_name: 'Audit region name' },
      'home.service_region.rename',
    );
    await manage(
      'renameCommunity',
      `/communities/${COMMUNITY}`,
      { expected_version: 1, display_name: 'Audit community name' },
      'home.community.rename',
      ['community', COMMUNITY],
    );
    await onRegion(
      'updateServiceRegionCoverage',
      '/coverage',
      { postal_codes: COVERAGE },
      'home.service_region.coverage.replace',
    );
    await onRegion('openServiceRegion', '/open', {}, 'home.service_region.open');
    await onRegion('closeServiceRegion', '/close', {}, 'home.service_region.close');

    // the amendment of 2026-11-26 (FIX-VS-004 finding 1): a coverage change records the market of a
    // home created before its ZIP was covered; that request writes two rows, the region's
    // coverage.replace and the home's market.record, so the step is counted by hand
    const late = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      principal: principalOf('owner'),
      body: { household_id: h().householdId, address: { ...ADDRESS, postal_code: LATE_ZIP } },
    });
    expect(late.status).toBe(201);
    const lateId = late.data.property_id as string;
    const beforeLate = await auditCount();
    const covered = await a().call({
      operationId: 'updateServiceRegionCoverage',
      method: 'POST',
      path: `/api/v1/manage/service-regions/${REGION}/coverage`,
      principal: principalOf('admin'),
      body: { expected_version: region, postal_codes: [...COVERAGE, LATE_ZIP] },
    });
    expect(covered.status).toBe(200);
    region = covered.data.version as number;
    expect(await auditCount()).toBe(beforeLate + 2);
    inventory.push({
      action: 'home.property.market.record',
      resourceType: 'property',
      resourceId: lateId,
      actorType: 'user',
      actorId: userOf('admin'),
      correlationId: meta(covered).correlation_id,
      requestId: meta(covered).request_id,
    });

    // the waitlist, as a homeowner; the removal path as the registered system actor
    const join = (): Promise<CallResult> =>
      a().call({
        operationId: 'joinWaitlist',
        method: 'POST',
        path: '/api/v1/waitlist-entries',
        principal: principalOf('stranger'),
        body: { postal_code: WAITLIST_ZIP },
      });
    const before = await auditCount();
    const joined = await join();
    expect(joined.status).toBe(201);
    const entryId = joined.data.waitlist_entry_id as string;
    expect(await auditCount()).toBe(before + 1);
    inventory.push({
      action: 'home.waitlist_entry.join',
      resourceType: 'waitlist_entry',
      resourceId: entryId,
      actorType: 'user',
      actorId: userOf('stranger'),
      correlationId: meta(joined).correlation_id,
      requestId: meta(joined).request_id,
    });
    // a repeat join answers the entry and is no material action
    const repeat = await join();
    expect(repeat.status).toBe(200);
    expect(await auditOf(meta(repeat).correlation_id)).toEqual([]);
    await material(
      'stranger',
      {
        operationId: 'leaveWaitlist',
        method: 'POST',
        path: `/api/v1/waitlist-entries/${entryId}/leave`,
      },
      200,
      'home.waitlist_entry.leave',
      () => ['waitlist_entry', entryId],
    );
    const rejoined = await join();
    expect(rejoined.status).toBe(201);
    const remaining = rejoined.data.waitlist_entry_id as string;
    const correlationId = randomUUID();
    const beforeRemoval = await auditCount();
    await runWithContext({ correlation_id: correlationId }, () =>
      a().faults.transaction((tx) =>
        a().home.commands.removeUserWaitlistEntries(tx, {
          actor: { type: 'system', id: TEST_SYSTEM_ACTOR_ID },
          userId: userOf('stranger'),
        }),
      ),
    );
    expect(await auditCount()).toBe(beforeRemoval + 1);
    inventory.push({
      action: 'home.waitlist_entry.remove',
      resourceType: 'waitlist_entry',
      resourceId: remaining,
      actorType: 'system',
      actorId: TEST_SYSTEM_ACTOR_ID,
      correlationId,
      requestId: null,
    });

    // the 18 actions of the plan's section 1.2.2 and the amendment's market.record, each once (the
    // rejoin is a second join)
    expect(new Set(inventory.map((entry) => entry.action)).size).toBe(19);
    expect(inventory).toHaveLength(19);
  });

  test('AC-06: each row names the internal actor, the request and correlation ids and the resource, exactly once', async () => {
    expect(inventory).toHaveLength(19);
    for (const entry of inventory) {
      // one row of the entry's action per request (the market.record request also holds its
      // coverage.replace row)
      const rows = (await auditOf(entry.correlationId)).filter(
        (row) => row.action === entry.action,
      );
      expect(rows, entry.action).toHaveLength(1);
      expect(rows[0], entry.action).toMatchObject({
        actor_type: entry.actorType,
        actor_id: entry.actorId,
        action: entry.action,
        resource_type: entry.resourceType,
        resource_id: entry.resourceId,
        correlation_id: entry.correlationId,
        request_id: entry.requestId,
      });
      // no privileged override exists in Wave 1, so no row carries a reason
      expect(rows[0]?.reason ?? null, entry.action).toBeNull();
    }
  });

  test('AC-06: no audit row carries an address part, ZIP code, serial, fact or category value, provider subject or e-mail address', async () => {
    const rows = await a().admin.rows<Record<string, unknown>>(
      'SELECT * FROM platform.audit_events ORDER BY occurred_at, audit_id',
    );
    const home = rows.filter((row) => String(row.action).startsWith('home.'));
    // the 19 of the inventory, the second join that the removal path then deleted, and the late
    // home's creation and its coverage replacement
    expect(home).toHaveLength(22);
    const forbidden = [
      ...[ADDRESS, MOVED].flatMap((address) => [
        address.line1,
        address.line2,
        address.city,
        address.postal_code,
      ]),
      ...COVERAGE,
      WAITLIST_ZIP,
      LATE_ZIP,
      SERIAL,
      ...CATEGORY_VALUES,
      ...(['owner', 'admin', 'stranger'] as const).map((kind) => principalOf(kind).subject),
    ];
    for (const row of home) {
      const text = JSON.stringify(row).replace(IDENTIFIER, '<id>');
      for (const value of forbidden) {
        expect(text.includes(value), `${String(row.action)} holds ${value}`).toBe(false);
      }
      expect(EMAIL.test(text), String(row.action)).toBe(false);
    }
  });

  test.skipIf(!EVENTS_REGISTERED)(
    'AC-07: each command FIX-HOME-004 maps appends exactly one outbox row of its type; each FIX-HOME-006 command appends none',
    async () => {
      expect(inventory).toHaveLength(19);
      for (const entry of inventory) {
        const events = await outboxOf(entry.correlationId);
        const expected = EVENT_OF[entry.action];
        if (expected === undefined) {
          expect(events, entry.action).toEqual([]);
        } else {
          expect(events, entry.action).toEqual([{ event_type: expected, actor_id: entry.actorId }]);
        }
      }
    },
  );

  test('D8: the guard is open on this branch: the seven Home events are registered', () => {
    // FIX-HOME-004 (#180) is on main; a registry without them would skip the AC-07 assertions above
    expect(EVENTS_REGISTERED).toBe(true);
  });

  test('queries write no audit row', async () => {
    const before = await homeRowCounts(a().admin);
    const property = inventory.find((entry) => entry.action === 'home.property.create');
    if (property === undefined) throw new Error('no property');
    const reads: [string, string, 'owner' | 'admin' | 'stranger'][] = [
      ['listProperties', '/api/v1/properties', 'owner'],
      ['getProperty', `/api/v1/properties/${property.resourceId}`, 'owner'],
      ['getPropertyTwin', `/api/v1/properties/${property.resourceId}/twin`, 'owner'],
      ['listEquipment', `/api/v1/properties/${property.resourceId}/equipment`, 'owner'],
      ['checkServiceability', `/api/v1/serviceability?postal_code=${WAITLIST_ZIP}`, 'stranger'],
      ['listMyWaitlistEntries', '/api/v1/waitlist-entries', 'stranger'],
      ['listMarkets', '/api/v1/manage/markets', 'admin'],
      ['getWaitlistDemand', '/api/v1/manage/waitlist-demand', 'admin'],
    ];
    for (const [operationId, path, kind] of reads) {
      const read = await a().call({
        operationId,
        method: 'GET',
        path,
        principal: principalOf(kind),
      });
      expect([operationId, read.status]).toEqual([operationId, 200]);
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('refused and failed commands write no audit row, outbox row or idempotency record', async () => {
    const created = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      principal: principalOf('owner'),
      body: { household_id: h().householdId, address: ADDRESS },
    });
    const id = created.data.property_id as string;
    await h().relate(id);
    const before = await homeRowCounts(a().admin);
    const stale = await a().call({
      operationId: 'addPropertySystem',
      method: 'POST',
      path: `/api/v1/properties/${id}/systems`,
      principal: principalOf('owner'),
      body: { expected_version: 9, category_key: 'plumbing' },
    });
    expect(stale.code).toBe('VERSION_CONFLICT');
    const invalid = await a().call({
      operationId: 'addPropertySystem',
      method: 'POST',
      path: `/api/v1/properties/${id}/systems`,
      principal: principalOf('owner'),
      body: { expected_version: 1, category_key: 'not-a-category' },
    });
    expect(invalid.status).toBe(400);
    const noConsent = await a().call({
      operationId: 'joinWaitlist',
      method: 'POST',
      path: '/api/v1/waitlist-entries',
      principal: principalOf('owner'),
      body: { postal_code: WAITLIST_ZIP },
    });
    expect(noConsent.code).toBe('HOME_WAITLIST_CONSENT_REQUIRED');
    let auditWritten = false;
    a().faults.onStatement((sql) => {
      if (sql.includes('INSERT INTO platform.audit_events')) auditWritten = true;
    });
    a().faults.beforeCommit(() => {
      if (auditWritten) throw new Error('injected failure after the audit write');
    });
    const failed = await a().call({
      operationId: 'addPropertySystem',
      method: 'POST',
      path: `/api/v1/properties/${id}/systems`,
      principal: principalOf('owner'),
      body: { expected_version: 1, category_key: 'plumbing' },
    });
    expect([failed.status, auditWritten]).toEqual([500, true]);
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });
});
