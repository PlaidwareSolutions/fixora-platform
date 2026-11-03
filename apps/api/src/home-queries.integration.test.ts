import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  HOME_KEYS,
  allow,
  createPropertyCall,
  grantHousehold,
  homeowner,
} from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-002 queries through the real pipeline and PostgreSQL (AC-07, AC-08; plan decision D10):
 * the Digital Twin with each fact's provenance and category, the provenance history with superseded
 * and disputed facts in order, the equipment reads, and the property list composed in the API
 * layer from the Customer & Identity facade's property ids and the Home by-ids read.
 */
describe('FIX-HOME-002 queries through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  beforeAll(async () => {
    api = await startIdentityApi();
  });

  afterAll(async () => {
    await api?.close();
  });

  function get(principal: Principal, operationId: string, path: string): Promise<CallResult> {
    return a().call({ operationId, method: 'GET', path: `/api/v1/properties${path}`, principal });
  }

  function post(
    principal: Principal,
    operationId: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<CallResult> {
    return a().call({
      operationId,
      method: 'POST',
      path: `/api/v1/properties${path}`,
      principal,
      body,
    });
  }

  /** A fact recorded by another source, as a later wave would (FIX-HOME-001 storage, by SQL). */
  async function sourceFact(
    propertyId: string,
    attribute: string,
    sourceType: string,
    status: string,
    actor: { type: string; id: string },
  ): Promise<string> {
    const id = randomUUID();
    await a().database.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, source_reference,
           observed_at, recorded_at, confidence, status, created_by_type, created_by_id, supersedes_fact_id)
         VALUES ($1, $2, $3, NULL, now(), now(), NULL, $4, $5, $6, NULL)`,
        [id, propertyId, sourceType, status, actor.type, actor.id],
      );
      await tx.query(
        `INSERT INTO home.facts (id, property_id, subject_type, system_id, equipment_id, attribute, value, status)
         VALUES ($1, $2, 'property', NULL, NULL, $3, '1'::jsonb, $4)`,
        [id, propertyId, attribute, status],
      );
    });
    return id;
  }

  test('AC-07: the twin shows systems, equipment with current identifiers and current facts, each with its provenance category; the history lists superseded and disputed facts in order', async () => {
    const { principal, userId, householdId } = await homeowner(a());
    allow(a(), [{ principal, keys: HOME_KEYS }]);
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const system = await post(principal, 'addPropertySystem', `/${id}/systems`, {
      expected_version: 1,
      category_key: 'heating_cooling',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const systemFact = (system.data.fact as { fact_id: string }).fact_id;
    const item = await post(principal, 'addEquipment', `/${id}/equipment`, {
      expected_version: 2,
      system_id: systemId,
      category_key: 'heat_pump',
    });
    const equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    const equipmentFact = (item.data.fact as { fact_id: string }).fact_id;
    await post(principal, 'identifyEquipment', `/${id}/equipment/${equipmentId}/identification`, {
      expected_version: 3,
      identifier_type: 'serial',
      value: 'HP-SERIAL-1',
    });
    await post(principal, 'identifyEquipment', `/${id}/equipment/${equipmentId}/identification`, {
      expected_version: 4,
      identifier_type: 'model',
      value: 'HP-MODEL-2',
    });
    const corrected = await post(
      principal,
      'supersedePropertyFact',
      `/${id}/facts/${equipmentFact}/supersede`,
      { expected_version: 5, value: 'air_conditioner' },
    );
    const correction = (corrected.data.fact as { fact_id: string }).fact_id;
    await post(principal, 'disputePropertyFact', `/${id}/facts/${systemFact}/dispute`, {
      expected_version: 6,
    });
    const inferred = await sourceFact(id, 'stories', 'AI_INFERRED', 'INFERRED', {
      type: 'user',
      id: userId,
    });
    const template = await sourceFact(id, 'roof_type', 'BUILDER_TEMPLATE', 'EXPECTED_TEMPLATE', {
      type: 'user',
      id: userId,
    });
    const reviewed = await sourceFact(id, 'year_built', 'HUMAN_REVIEWED', 'HUMAN_REVIEWED', {
      type: 'user',
      id: userId,
    });

    const twin = await get(principal, 'getPropertyTwin', `/${id}/twin`);
    expect(twin.status).toBe(200);
    expect(twin.data.property).toMatchObject({ property_id: id, status: 'DRAFT', version: 7 });
    expect(twin.data.systems).toEqual([
      expect.objectContaining({ system_id: systemId, category_key: 'heating_cooling' }),
    ]);
    expect(twin.data.equipment).toEqual([
      expect.objectContaining({
        equipment_id: equipmentId,
        category_key: 'heat_pump',
        identifiers: { model: 'HP-MODEL-2', serial: 'HP-SERIAL-1' },
      }),
    ]);
    const facts = twin.data.facts as {
      fact_id: string;
      status: string;
      category: string;
      attribute: string;
    }[];
    expect(facts.map((fact) => [fact.attribute, fact.status, fact.category])).toEqual([
      ['category', 'DISPUTED', 'USER_PROVIDED'],
      ['identifier.serial', 'REPORTED', 'USER_PROVIDED'],
      ['identifier.model', 'REPORTED', 'USER_PROVIDED'],
      ['category', 'REPORTED', 'USER_PROVIDED'],
      ['stories', 'INFERRED', 'INFERRED'],
      ['roof_type', 'EXPECTED_TEMPLATE', 'TEMPLATE_DERIVED'],
      ['year_built', 'HUMAN_REVIEWED', 'CONFIRMED'],
    ]);
    expect(facts.map((fact) => fact.fact_id)).not.toContain(equipmentFact);
    expect(facts.slice(-3).map((fact) => fact.fact_id)).toEqual([inferred, template, reviewed]);

    const history = await get(
      principal,
      'getProvenanceHistory',
      `/${id}/facts/${correction}/provenance`,
    );
    expect(history.status).toBe(200);
    expect(history.data).toMatchObject({
      property_id: id,
      fact_id: correction,
      attribute: 'category',
      subject: { type: 'equipment', equipment_id: equipmentId, system_id: null },
    });
    expect(
      (history.data.facts as { fact_id: string; status: string; value: unknown }[]).map((fact) => [
        fact.fact_id,
        fact.status,
        fact.value,
      ]),
    ).toEqual([
      [equipmentFact, 'SUPERSEDED', 'heat_pump'],
      [correction, 'REPORTED', 'air_conditioner'],
    ]);
    const disputedHistory = await get(
      principal,
      'getProvenanceHistory',
      `/${id}/facts/${systemFact}/provenance`,
    );
    const disputed = (disputedHistory.data.facts as { status: string; dispute: unknown }[])[0];
    expect(disputed).toMatchObject({
      status: 'DISPUTED',
      dispute: { disputed_by: { type: 'user', id: userId }, reason_code: null },
    });

    const list = await get(principal, 'listEquipment', `/${id}/equipment`);
    expect((list.data.equipment as unknown[]).length).toBe(1);
    const one = await get(principal, 'getEquipment', `/${id}/equipment/${equipmentId}`);
    expect(
      (one.data.facts as { attribute: string }[]).map((fact) => fact.attribute).sort(),
    ).toEqual(['category', 'identifier.model', 'identifier.serial']);
    const unknownItem = await get(principal, 'getEquipment', `/${id}/equipment/${randomUUID()}`);
    expect([unknownItem.status, unknownItem.code]).toEqual([404, 'HOME_SUBJECT_NOT_FOUND']);
    const unknownFact = await get(
      principal,
      'getProvenanceHistory',
      `/${id}/facts/${randomUUID()}/provenance`,
    );
    expect([unknownFact.status, unknownFact.code]).toEqual([404, 'HOME_FACT_NOT_FOUND']);
    const property = await get(principal, 'getProperty', `/${id}`);
    expect(property.data).toEqual(twin.data.property);
  });

  test('AC-08: the list is exactly the properties Customer & Identity reports for the caller, composed in the API layer', async () => {
    const first = await homeowner(a());
    const second = await homeowner(a());
    allow(a(), [
      { principal: first.principal, keys: HOME_KEYS },
      { principal: second.principal, keys: HOME_KEYS },
    ]);
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const created = await createPropertyCall(a(), first.principal, first.householdId);
      ids.push(created.data.property_id as string);
    }
    const [firstId, secondId, thirdId] = ids;
    if (firstId === undefined || secondId === undefined || thirdId === undefined) {
      throw new Error('three properties were not created');
    }
    const others = await createPropertyCall(a(), second.principal, second.householdId);
    const otherId = others.data.property_id as string;
    // before Customer & Identity grants anything, the list is empty (FIX-HOME-004 window)
    const empty = await a().call({
      operationId: 'listProperties',
      method: 'GET',
      path: '/api/v1/properties',
      principal: first.principal,
    });
    expect([empty.status, empty.data.properties]).toEqual([200, []]);
    // the household is granted two of its three properties, the other household its own
    await grantHousehold(a(), firstId, first.householdId);
    await grantHousehold(a(), thirdId, first.householdId);
    await grantHousehold(a(), otherId, second.householdId);
    // and a grant to a property id with no Home row is left out
    await grantHousehold(a(), randomUUID(), first.householdId);
    const listed = await a().call({
      operationId: 'listProperties',
      method: 'GET',
      path: '/api/v1/properties',
      principal: first.principal,
    });
    expect(listed.status).toBe(200);
    expect((listed.data.properties as { property_id: string }[]).map((p) => p.property_id)).toEqual(
      [firstId, thirdId],
    );
    // Customer & Identity reports three ids; the list holds those Home Intelligence has a property for
    const access = await a().application.queries.getPropertyAccess(first.userId);
    expect(access.property_ids).toHaveLength(3);
    expect(access.property_ids.filter((pid) => ids.includes(pid)).sort()).toEqual(
      [firstId, thirdId].sort(),
    );
    const theirs = await a().call({
      operationId: 'listProperties',
      method: 'GET',
      path: '/api/v1/properties',
      principal: second.principal,
    });
    expect((theirs.data.properties as { property_id: string }[]).map((p) => p.property_id)).toEqual(
      [otherId],
    );
  });

  /**
   * Review R2: a query reads the aggregate in several statements; a writer committing between them
   * must not show through. The read stalls after its first statement while a writer runs; the
   * answer must be one committed state, never a mix.
   */
  async function interleave(
    marker: string,
    read: () => Promise<CallResult>,
    write: () => Promise<CallResult>,
  ): Promise<{ readonly read: CallResult; readonly write: CallResult }> {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const reaching = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let armed = true;
    a().faults.onStatement(async (sql) => {
      if (armed && sql.includes(marker)) {
        armed = false;
        reached();
        await held;
      }
    });
    try {
      const reading = read();
      await reaching;
      const writing = write();
      // give the writer time to commit if nothing holds it back
      await new Promise((resolve) => setTimeout(resolve, 400));
      release();
      return { read: await reading, write: await writing };
    } finally {
      a().faults.onStatement(undefined);
    }
  }

  test('review R2: the twin is one committed state while an identification commits concurrently', async () => {
    const { principal, householdId } = await homeowner(a());
    allow(a(), [{ principal, keys: HOME_KEYS }]);
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const system = await post(principal, 'addPropertySystem', `/${id}/systems`, {
      expected_version: 1,
      category_key: 'water_heating',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const item = await post(principal, 'addEquipment', `/${id}/equipment`, {
      expected_version: 2,
      system_id: systemId,
      category_key: 'tank_water_heater',
    });
    const equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    const outcome = await interleave(
      'FROM home.property_systems WHERE property_id',
      () => get(principal, 'getPropertyTwin', `/${id}/twin`),
      () =>
        post(principal, 'identifyEquipment', `/${id}/equipment/${equipmentId}/identification`, {
          expected_version: 3,
          identifier_type: 'serial',
          value: 'RACE-SERIAL-1',
        }),
    );
    expect(outcome.write.status).toBe(201);
    const twin = outcome.read.data;
    const version = (twin.property as { version: number }).version;
    const serialFacts = (twin.facts as { attribute: string }[]).filter(
      (fact) => fact.attribute === 'identifier.serial',
    );
    const serial = (twin.equipment as { identifiers: { serial: string | null } }[])[0]?.identifiers
      .serial;
    // the state before the identification (version 3) or after it (version 4), never a mix
    expect([version, serialFacts.length, serial]).toEqual([3, 0, null]);
  });

  test('review R2: the property list is one committed state while an address update commits concurrently', async () => {
    const { principal, householdId } = await homeowner(a());
    allow(a(), [{ principal, keys: HOME_KEYS }]);
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    await grantHousehold(a(), id, householdId);
    const outcome = await interleave(
      'FROM home.property_addresses WHERE property_id = ANY',
      () =>
        a().call({
          operationId: 'listProperties',
          method: 'GET',
          path: '/api/v1/properties',
          principal,
        }),
      () =>
        post(principal, 'updatePropertyAddress', `/${id}/address`, {
          expected_version: 1,
          address: {
            line1: '9 Race Condition Court',
            city: 'Sugarbrook',
            region_code: 'TX',
            postal_code: '77479',
            country_code: 'US',
          },
        }),
    );
    expect(outcome.write.status).toBe(200);
    const [listed] = outcome.read.data.properties as {
      version: number;
      address: { line1: string } | null;
    }[];
    expect([listed?.version, listed?.address?.line1]).toEqual([
      1,
      created.data.address === null ? undefined : (created.data.address as { line1: string }).line1,
    ]);
  });
});
