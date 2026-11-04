import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type HomeActors, allowanceActorProvider } from './test-support/home-actors.js';
import { ADDRESS, auditRows } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-005 part A: concurrency (plan decision D10; requirement, Concurrency) through the real
 * pipeline and PostgreSQL. Two requests race on one aggregate at the same `expected_version`, each
 * with its own idempotency key; the row lock of the repository decides, so the outcome set is closed:
 * exactly one commits (one version step, one audit row) and the other answers 409. Two joins for one
 * user and ZIP code are FIX-HOME-006's `home-waitlist` AC-05; replays and key reuse are
 * `home-commands` AC-02 and `home-failures`.
 */

const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';

describe('FIX-HOME-005 concurrency through the API', () => {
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
  const principalOf = (kind: 'owner' | 'admin'): Principal => {
    const found = h().actors[kind].principal;
    if (found === undefined) throw new Error(`${kind} has no principal`);
    return found;
  };

  beforeAll(async () => {
    api = await startIdentityApi();
    home = await allowanceActorProvider.setUp(a());
  });

  afterAll(async () => {
    await api?.close();
  });

  async function property(): Promise<string> {
    const created = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      principal: principalOf('owner'),
      body: { household_id: h().householdId, address: ADDRESS },
    });
    expect(created.status).toBe(201);
    const id = created.data.property_id as string;
    await h().relate(id);
    return id;
  }

  const onProperty = (
    id: string,
    operationId: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<CallResult> =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1/properties/${id}${path}`,
      principal: principalOf('owner'),
      body,
    });

  const versionOf = async (id: string): Promise<number> => {
    const [row] = await a().admin.rows<{ version: number }>(
      'SELECT version FROM home.properties WHERE id = $1',
      [id],
    );
    return row?.version ?? -1;
  };

  test('two commands at the same expected_version: one commits, the other answers 409 VERSION_CONFLICT; one version step, one audit row', async () => {
    const id = await property();
    const results = await Promise.all([
      onProperty(id, 'addPropertySystem', '/systems', {
        expected_version: 1,
        category_key: 'heating_cooling',
      }),
      onProperty(id, 'updatePropertyAddress', '/address', {
        expected_version: 1,
        address: { ...ADDRESS, line1: '12 Racing Plover Way' },
      }),
    ]);
    const outcomes = results.map((result) => [result.status < 300, result.code ?? null]);
    expect(outcomes.filter(([ok]) => ok)).toHaveLength(1);
    expect(outcomes.filter(([ok]) => !ok)).toEqual([[false, 'VERSION_CONFLICT']]);
    expect(await versionOf(id)).toBe(2);
    // the creation and the one committed command
    expect((await auditRows(a(), id)).map((row) => row.action)).toHaveLength(2);
    const loser = results.find((result) => result.status >= 300);
    expect(loser?.body.error).toMatchObject({ details: { current_version: 2 } });
  });

  test('two archive commands at once: one archives, the other is refused, never two audit rows', async () => {
    const id = await property();
    const results = await Promise.all([
      onProperty(id, 'archiveProperty', '/archive', { expected_version: 1 }),
      onProperty(id, 'archiveProperty', '/archive', { expected_version: 1 }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const refused = results.find((result) => result.status === 409);
    expect(['VERSION_CONFLICT', 'HOME_PROPERTY_ARCHIVED']).toContain(refused?.code);
    expect(await versionOf(id)).toBe(2);
    const actions = (await auditRows(a(), id)).map((row) => row.action);
    expect(actions).toEqual(['home.property.create', 'home.property.archive']);
  });

  test('two coverage replacements at the same version: one commits, one 409; one coverage_version step and one audit row', async () => {
    const listed = await a().call({
      operationId: 'listMarkets',
      method: 'GET',
      path: '/api/v1/manage/markets',
      principal: principalOf('admin'),
    });
    const [market] = listed.data.markets as {
      service_regions: { version: number; coverage_version: number }[];
    }[];
    const region = market?.service_regions[0];
    if (region === undefined) throw new Error('no seeded region');
    const replace = (postalCodes: string[]): Promise<CallResult> =>
      a().call({
        operationId: 'updateServiceRegionCoverage',
        method: 'POST',
        path: `/api/v1/manage/service-regions/${REGION}/coverage`,
        principal: principalOf('admin'),
        body: { expected_version: region.version, postal_codes: postalCodes },
      });
    const results = await Promise.all([replace(['99771']), replace(['99772', '99773'])]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const winner = results.find((result) => result.status === 200);
    expect(results.find((result) => result.status === 409)?.code).toBe('VERSION_CONFLICT');
    expect(winner?.data).toMatchObject({
      version: region.version + 1,
      coverage_version: region.coverage_version + 1,
    });
    const [stored] = await a().admin.rows<{ version: number; coverage_version: number }>(
      'SELECT version, coverage_version FROM home.service_regions WHERE id = $1',
      [REGION],
    );
    expect(stored).toEqual({
      version: region.version + 1,
      coverage_version: region.coverage_version + 1,
    });
    const codes = await a().admin.rows<{ postal_code: string }>(
      'SELECT postal_code FROM home.service_region_postal_codes WHERE service_region_id = $1 ORDER BY postal_code COLLATE "C"',
      [REGION],
    );
    expect(codes.map((row) => row.postal_code)).toEqual(winner?.data.postal_codes);
    const audit = await a().admin.rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE action = 'home.service_region.coverage.replace' AND resource_id = $1",
      [REGION],
    );
    expect(audit).toEqual([{ n: '1' }]);
    // one coverage history row for the step, holding the winner's ZIP codes
    const history = await a().admin.rows<{ coverage_version: number; postal_codes: string[] }>(
      'SELECT coverage_version, postal_codes FROM home.service_region_coverage_versions WHERE service_region_id = $1 ORDER BY coverage_version',
      [REGION],
    );
    expect(history).toEqual([
      { coverage_version: region.coverage_version + 1, postal_codes: winner?.data.postal_codes },
    ]);
  });
});
