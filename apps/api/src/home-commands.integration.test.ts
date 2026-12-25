import { randomUUID } from 'node:crypto';

import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  ADDRESS,
  HOME_KEYS,
  allow,
  auditRows,
  createPropertyCall,
  homeRowCounts,
  homeowner,
} from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  grant,
  requestLines,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-002 commands through the real pipeline and PostgreSQL (plan section 1.5: AC-01 to AC-04,
 * AC-09, AC-11 and the illegal-transition and archived-property failure tests). Every command runs
 * its FIX-HOME-003 operation in the request transaction, which writes `home` plus the platform
 * audit and idempotency rows only (ADR-0011 T1), with one audit row naming the internal user.
 */
describe('FIX-HOME-002 commands through the API', () => {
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

  afterEach(() => {
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
  });

  /** A homeowner allowed every Home key on any resource (the matrix is FIX-HOME-005's). */
  async function owner(): Promise<{ principal: Principal; userId: string; householdId: string }> {
    const found = await homeowner(a());
    allow(a(), [{ principal: found.principal, keys: HOME_KEYS }]);
    return found;
  }

  function command(
    principal: Principal,
    operationId: string,
    path: string,
    body: Record<string, unknown>,
    key?: string,
  ): Promise<CallResult> {
    return a().call({
      operationId,
      method: 'POST',
      path: `/api/v1/properties${path}`,
      principal,
      body,
      ...(key === undefined ? {} : { key }),
    });
  }

  /**
   * The last committed transaction wrote `home` plus platform audit, outbox (FIX-HOME-004) and
   * idempotency rows only.
   */
  function lastWritesAreHomeOnly(): void {
    const writes = a().recording.writes.at(-1);
    expect(writes).toBeDefined();
    if (writes !== undefined) {
      assertSingleDomainWrites(writes, { domain: 'home' });
      expect(writes.schemas).toEqual(['home', 'platform']);
    }
  }

  test('AC-01: CreateProperty answers 201 DRAFT with the address, and commits the property, its address and one audit row in one transaction', async () => {
    const { principal, userId, householdId } = await homeowner(a());
    // the test authoriser of @fixora/platform-auth/testing: property.create on this household only
    a().authorizer.allow([
      grant(principal, 'property.create', { type: 'household', id: householdId }),
    ]);
    const before = await homeRowCounts(a().admin);
    a().recording.clearWrites();
    const created = await createPropertyCall(a(), principal, householdId);
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({
      household_id: householdId,
      status: 'DRAFT',
      version: 1,
      address: ADDRESS,
    });
    lastWritesAreHomeOnly();
    expect(a().recording.writes.at(-1)?.tables).toEqual([
      'home.properties',
      'home.property_addresses',
      'platform.audit_events',
      'platform.idempotency_records',
      // FIX-HOME-004 D5: PROPERTY_CREATED in the same transaction
      'platform.outbox_events',
    ]);
    const after = await homeRowCounts(a().admin);
    expect(after).toEqual({
      home: before.home + 2,
      audit: before.audit + 1,
      idempotency: before.idempotency + 1,
      outbox: before.outbox + 1,
    });
    const propertyId = created.data.property_id as string;
    const audit = await auditRows(a(), propertyId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_type: 'user',
      actor_id: userId,
      action: 'home.property.create',
      resource_type: 'property',
      resource_id: propertyId,
      before_summary: null,
      after_summary: { status: 'DRAFT', version: 1, household_id: householdId },
    });
    expect(audit[0]?.correlation_id).toBe(
      (created.body.meta as { correlation_id: string }).correlation_id,
    );
  });

  test('AC-02: a replay with the same key returns the same body with Idempotency-Replayed and writes nothing; another body with the key is IDEMPOTENCY_KEY_REUSED', async () => {
    const { principal, householdId } = await owner();
    const key = `create-${randomUUID()}`;
    const first = await createPropertyCall(a(), principal, householdId, { key });
    expect(first.status).toBe(201);
    const before = await homeRowCounts(a().admin);
    const replay = await createPropertyCall(a(), principal, householdId, { key });
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    expect(await homeRowCounts(a().admin)).toEqual(before);
    const reused = await createPropertyCall(a(), principal, householdId, { key, address: null });
    expect([reused.status, reused.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    expect(await homeRowCounts(a().admin)).toEqual(before);
    const properties = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM home.properties WHERE household_id = $1',
      [householdId],
    );
    expect(properties[0]?.n).toBe('1');
  });

  test("AC-03: each command changes state through its operation, as the homeowner's statement, with one audit row each", async () => {
    const { principal, userId, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId, { address: null });
    expect([created.status, created.data.address]).toEqual([201, null]);
    const id = created.data.property_id as string;
    const steps: [string, CallResult][] = [];
    const run = async (
      operationId: string,
      path: string,
      body: Record<string, unknown>,
      status: number,
    ): Promise<CallResult> => {
      a().recording.clearWrites();
      const result = await command(principal, operationId, path, body);
      expect([operationId, result.status, result.code]).toEqual([operationId, status, undefined]);
      lastWritesAreHomeOnly();
      steps.push([operationId, result]);
      return result;
    };

    // UpdatePropertyAddress never activates (D8)
    const addressed = await run(
      'updatePropertyAddress',
      `/${id}/address`,
      { expected_version: 1, address: ADDRESS },
      200,
    );
    expect(addressed.data).toMatchObject({ status: 'DRAFT', version: 2, address: ADDRESS });
    const activated = await run(
      'activateProperty',
      `/${id}/activate`,
      { expected_version: 2 },
      200,
    );
    expect(activated.data).toMatchObject({ status: 'ACTIVE', version: 3 });

    const system = await run(
      'addPropertySystem',
      `/${id}/systems`,
      { expected_version: 3, category_key: 'heating_cooling' },
      201,
    );
    const systemId = (system.data.system as { system_id: string }).system_id;
    expect(system.data).toMatchObject({
      version: 4,
      system: { category_key: 'heating_cooling' },
      fact: {
        attribute: 'category',
        value: 'heating_cooling',
        status: 'REPORTED',
        category: 'USER_PROVIDED',
        subject: { type: 'system', system_id: systemId, equipment_id: null },
        provenance: {
          source_type: 'USER_PROVIDED',
          asserted_status: 'REPORTED',
          created_by: { type: 'user', id: userId },
        },
      },
    });

    const equipment = await run(
      'addEquipment',
      `/${id}/equipment`,
      { expected_version: 4, system_id: systemId, category_key: 'furnace' },
      201,
    );
    const equipmentId = (equipment.data.equipment as { equipment_id: string }).equipment_id;
    const equipmentFact = (equipment.data.fact as { fact_id: string }).fact_id;
    expect(equipment.data).toMatchObject({
      version: 5,
      equipment: {
        system_id: systemId,
        category_key: 'furnace',
        identifiers: { model: null, serial: null },
      },
    });

    const serial = 'SN-WH-0042-ZX';
    const identified = await run(
      'identifyEquipment',
      `/${id}/equipment/${equipmentId}/identification`,
      { expected_version: 5, identifier_type: 'serial', value: serial },
      201,
    );
    expect(identified.data).toMatchObject({
      version: 6,
      equipment_id: equipmentId,
      superseded_fact_id: null,
      fact: { attribute: 'identifier.serial', value: null, status: 'REPORTED' },
    });
    // a second identification supersedes the first; neither response echoes a serial
    const reidentified = await run(
      'identifyEquipment',
      `/${id}/equipment/${equipmentId}/identification`,
      { expected_version: 6, identifier_type: 'serial', value: `${serial}-R` },
      201,
    );
    const firstSerialFact = (identified.data.fact as { fact_id: string }).fact_id;
    expect(reidentified.data.superseded_fact_id).toBe(firstSerialFact);
    expect(JSON.stringify([identified.body, reidentified.body])).not.toContain(serial);

    const systemFact = (system.data.fact as { fact_id: string }).fact_id;
    const disputed = await run(
      'disputePropertyFact',
      `/${id}/facts/${systemFact}/dispute`,
      { expected_version: 7 },
      200,
    );
    expect(disputed.data).toMatchObject({
      version: 8,
      fact: {
        fact_id: systemFact,
        status: 'DISPUTED',
        dispute: { disputed_by: { type: 'user', id: userId }, reason_code: null },
      },
    });

    const corrected = await run(
      'supersedePropertyFact',
      `/${id}/facts/${equipmentFact}/supersede`,
      { expected_version: 8, value: 'air_handler' },
      201,
    );
    expect(corrected.data).toMatchObject({
      version: 9,
      superseded_fact_id: equipmentFact,
      fact: {
        attribute: 'category',
        value: 'air_handler',
        status: 'REPORTED',
        category: 'USER_PROVIDED',
        provenance: { source_type: 'USER_PROVIDED', supersedes_fact_id: equipmentFact },
      },
    });

    const archived = await run('archiveProperty', `/${id}/archive`, { expected_version: 9 }, 200);
    expect(archived.data).toMatchObject({ status: 'ARCHIVED', version: 10 });

    // the stored state: every fact the homeowner's statement, the superseded ones kept
    const facts = await a().admin.rows<{
      attribute: string;
      status: string;
      source_type: string;
      provenance_status: string;
      created_by_type: string;
      created_by_id: string;
    }>(
      `SELECT f.attribute, f.status, p.source_type, p.status AS provenance_status, p.created_by_type,
         p.created_by_id::text AS created_by_id
       FROM home.facts f JOIN home.fact_provenance p ON p.fact_id = f.id
       WHERE f.property_id = $1 ORDER BY p.seq`,
      [id],
    );
    expect(facts.map((fact) => [fact.attribute, fact.status])).toEqual([
      ['category', 'DISPUTED'],
      ['category', 'SUPERSEDED'],
      ['identifier.serial', 'SUPERSEDED'],
      ['identifier.serial', 'REPORTED'],
      ['category', 'REPORTED'],
    ]);
    for (const fact of facts) {
      expect([
        fact.source_type,
        fact.provenance_status,
        fact.created_by_type,
        fact.created_by_id,
      ]).toEqual(['USER_PROVIDED', 'REPORTED', 'user', userId]);
    }
    const audit = await auditRows(a(), id);
    expect(audit.map((row) => row.action)).toEqual([
      'home.property.create',
      'home.property.address.update',
      'home.property.activate',
      'home.property_system.add',
      'home.equipment.add',
      'home.equipment.identify',
      'home.equipment.identify',
      'home.fact.dispute',
      'home.fact.supersede',
      'home.property.archive',
    ]);
    expect(audit.at(-1)).toMatchObject({
      before_summary: { status: 'ACTIVE', version: 9 },
      after_summary: { status: 'ARCHIVED', version: 10 },
    });
    expect(steps).toHaveLength(9);
  });

  test('AC-04: a stale expected_version answers 409 VERSION_CONFLICT with details.current_version and writes nothing', async () => {
    const { principal, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    expect(
      (await command(principal, 'activateProperty', `/${id}/activate`, { expected_version: 1 }))
        .status,
    ).toBe(200);
    const before = await homeRowCounts(a().admin);
    for (const [operationId, path, body] of [
      ['archiveProperty', `/${id}/archive`, { expected_version: 1 }],
      ['updatePropertyAddress', `/${id}/address`, { expected_version: 1, address: ADDRESS }],
      ['addPropertySystem', `/${id}/systems`, { expected_version: 1, category_key: 'plumbing' }],
    ] as const) {
      const stale = await command(principal, operationId, path, body);
      expect([operationId, stale.status, stale.code]).toEqual([
        operationId,
        409,
        'VERSION_CONFLICT',
      ]);
      expect((stale.body.error as { details?: unknown }).details).toEqual({ current_version: 2 });
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('illegal transitions keep FIX-HOME-003 codes: activation without an address, activation twice', async () => {
    const { principal, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId, { address: null });
    const id = created.data.property_id as string;
    const unaddressed = await command(principal, 'activateProperty', `/${id}/activate`, {
      expected_version: 1,
    });
    expect([unaddressed.status, unaddressed.code]).toEqual([409, 'HOME_PROPERTY_ADDRESS_REQUIRED']);
    await command(principal, 'updatePropertyAddress', `/${id}/address`, {
      expected_version: 1,
      address: ADDRESS,
    });
    expect(
      (await command(principal, 'activateProperty', `/${id}/activate`, { expected_version: 2 }))
        .status,
    ).toBe(200);
    const twice = await command(principal, 'activateProperty', `/${id}/activate`, {
      expected_version: 3,
    });
    expect([twice.status, twice.code]).toEqual([409, 'HOME_PROPERTY_TRANSITION_INVALID']);
    expect((twice.body.error as { details?: unknown }).details).toEqual({
      current_status: 'ACTIVE',
      target_status: 'ACTIVE',
    });
  });

  test('an archived property refuses every mutation with HOME_PROPERTY_ARCHIVED, and reads still succeed', async () => {
    const { principal, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const system = await command(principal, 'addPropertySystem', `/${id}/systems`, {
      expected_version: 1,
      category_key: 'plumbing',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const factId = (system.data.fact as { fact_id: string }).fact_id;
    expect(
      (await command(principal, 'archiveProperty', `/${id}/archive`, { expected_version: 2 }))
        .status,
    ).toBe(200);
    const before = await homeRowCounts(a().admin);
    const attempts = [
      ['updatePropertyAddress', `/${id}/address`, { expected_version: 3, address: ADDRESS }],
      ['activateProperty', `/${id}/activate`, { expected_version: 3 }],
      ['archiveProperty', `/${id}/archive`, { expected_version: 3 }],
      ['addPropertySystem', `/${id}/systems`, { expected_version: 3, category_key: 'roofing' }],
      [
        'addEquipment',
        `/${id}/equipment`,
        { expected_version: 3, system_id: systemId, category_key: 'water_softener' },
      ],
      ['disputePropertyFact', `/${id}/facts/${factId}/dispute`, { expected_version: 3 }],
      [
        'supersedePropertyFact',
        `/${id}/facts/${factId}/supersede`,
        { expected_version: 3, value: 'electrical' },
      ],
    ] as const;
    for (const [operationId, path, body] of attempts) {
      const refused = await command(principal, operationId, path, body);
      expect([operationId, refused.status, refused.code]).toEqual([
        operationId,
        409,
        'HOME_PROPERTY_ARCHIVED',
      ]);
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
    const read = await a().call({
      operationId: 'getPropertyTwin',
      method: 'GET',
      path: `/api/v1/properties/${id}/twin`,
      principal,
    });
    expect([read.status, (read.data.property as { status: string }).status]).toEqual([
      200,
      'ARCHIVED',
    ]);
  });

  test('AC-11: no request can choose a source or status; a confirmed fact cannot be corrected by a homeowner', async () => {
    const { principal, userId, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const before = await homeRowCounts(a().admin);
    for (const extra of [
      { source_type: 'TECHNICIAN_CONFIRMED' },
      { status: 'HUMAN_REVIEWED' },
      { created_by: userId },
    ]) {
      const refused = await command(principal, 'addPropertySystem', `/${id}/systems`, {
        expected_version: 1,
        category_key: 'plumbing',
        ...extra,
      });
      expect([refused.status, refused.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
      expect((refused.body.error as { details?: unknown }).details).toEqual({ fields: ['body'] });
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);

    // a reviewed fact of the property, as a later wave's reviewer would record it
    const reviewed = randomUUID();
    await a().database.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, source_reference,
           observed_at, recorded_at, confidence, status, created_by_type, created_by_id, supersedes_fact_id)
         VALUES ($1, $2, 'HUMAN_REVIEWED', NULL, now(), now(), NULL, 'HUMAN_REVIEWED', 'user', $3, NULL)`,
        [reviewed, id, userId],
      );
      await tx.query(
        `INSERT INTO home.facts (id, property_id, subject_type, system_id, equipment_id, attribute, value, status)
         VALUES ($1, $2, 'property', NULL, NULL, 'year_built', '1998'::jsonb, 'HUMAN_REVIEWED')`,
        [reviewed, id],
      );
    });
    const correction = await command(
      principal,
      'supersedePropertyFact',
      `/${id}/facts/${reviewed}/supersede`,
      {
        expected_version: 1,
        value: 2001,
      },
    );
    expect([correction.status, correction.code]).toEqual([409, 'HOME_FACT_TRANSITION_INVALID']);
    // the refused correction wrote nothing: the reviewed fact is the only confirmed one, still current
    const confirmed = await a().admin.rows<{ fact_id: string; status: string }>(
      "SELECT p.fact_id::text AS fact_id, f.status FROM home.fact_provenance p JOIN home.facts f ON f.id = p.fact_id WHERE p.property_id = $1 AND p.status IN ('HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED')",
      [id],
    );
    expect(confirmed).toEqual([{ fact_id: reviewed, status: 'HUMAN_REVIEWED' }]);
  });

  test('state-dependent input rules answer HOME_REQUEST_INVALID: an identifier fact is corrected through identification; a category correction keeps its kind', async () => {
    const { principal, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const system = await command(principal, 'addPropertySystem', `/${id}/systems`, {
      expected_version: 1,
      category_key: 'water_heating',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const systemFact = (system.data.fact as { fact_id: string }).fact_id;
    const item = await command(principal, 'addEquipment', `/${id}/equipment`, {
      expected_version: 2,
      system_id: systemId,
      category_key: 'tank_water_heater',
    });
    const equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    const identified = await command(
      principal,
      'identifyEquipment',
      `/${id}/equipment/${equipmentId}/identification`,
      {
        expected_version: 3,
        identifier_type: 'model',
        value: 'MODEL-77',
      },
    );
    const identifierFact = (identified.data.fact as { fact_id: string }).fact_id;
    const viaSupersede = await command(
      principal,
      'supersedePropertyFact',
      `/${id}/facts/${identifierFact}/supersede`,
      {
        expected_version: 4,
        value: 'MODEL-78',
      },
    );
    expect([viaSupersede.status, viaSupersede.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    expect((viaSupersede.body.error as { details?: unknown }).details).toEqual({
      fields: ['fact_id'],
    });
    const wrongKind = await command(
      principal,
      'supersedePropertyFact',
      `/${id}/facts/${systemFact}/supersede`,
      {
        expected_version: 4,
        value: 'furnace',
      },
    );
    expect([wrongKind.status, wrongKind.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    expect((wrongKind.body.error as { details?: unknown }).details).toEqual({ fields: ['value'] });
    const mismatch = await command(principal, 'addEquipment', `/${id}/equipment`, {
      expected_version: 4,
      system_id: systemId,
      category_key: 'refrigerator',
    });
    expect([mismatch.status, mismatch.code]).toEqual([422, 'HOME_EQUIPMENT_CATEGORY_MISMATCH']);
    const unknownSystem = await command(principal, 'addEquipment', `/${id}/equipment`, {
      expected_version: 4,
      system_id: randomUUID(),
      category_key: 'other',
    });
    expect([unknownSystem.status, unknownSystem.code]).toEqual([404, 'HOME_SUBJECT_NOT_FOUND']);
    const unknownFact = await command(
      principal,
      'disputePropertyFact',
      `/${id}/facts/${randomUUID()}/dispute`,
      {
        expected_version: 4,
      },
    );
    expect([unknownFact.status, unknownFact.code]).toEqual([404, 'HOME_FACT_NOT_FOUND']);
  });

  test('invalid input answers a stable 400 naming the field, never echoing the address or serial', async () => {
    const { principal, householdId } = await owner();
    const badAddress = await createPropertyCall(a(), principal, householdId, {
      address: { ...ADDRESS, postal_code: 'ZIP-WRONG-9999' },
    });
    expect([badAddress.status, badAddress.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    expect((badAddress.body.error as { details?: unknown }).details).toEqual({
      fields: ['address.postal_code'],
    });
    expect(JSON.stringify(badAddress.body)).not.toContain('ZIP-WRONG-9999');
    expect(JSON.stringify(badAddress.body)).not.toContain(ADDRESS.line1);
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const system = await command(principal, 'addPropertySystem', `/${id}/systems`, {
      expected_version: 1,
      category_key: 'appliances',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const item = await command(principal, 'addEquipment', `/${id}/equipment`, {
      expected_version: 2,
      system_id: systemId,
      category_key: 'dishwasher',
    });
    const equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    const longSerial = `SERIAL-${'9'.repeat(200)}`;
    const badSerial = await command(
      principal,
      'identifyEquipment',
      `/${id}/equipment/${equipmentId}/identification`,
      {
        expected_version: 3,
        identifier_type: 'serial',
        value: longSerial,
      },
    );
    expect([badSerial.status, badSerial.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    expect((badSerial.body.error as { details?: unknown }).details).toEqual({ fields: ['value'] });
    expect(JSON.stringify(badSerial.body)).not.toContain('SERIAL-');
    const badCategory = await command(principal, 'addPropertySystem', `/${id}/systems`, {
      expected_version: 3,
      category_key: 'Pool',
    });
    expect((badCategory.body.error as { details?: unknown }).details).toEqual({
      fields: ['category_key'],
    });
    const badHousehold = await a().call({
      operationId: 'createProperty',
      method: 'POST',
      path: '/api/v1/properties',
      principal,
      body: { household_id: 'not-a-uuid' },
    });
    expect([badHousehold.status, badHousehold.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
  });

  test('AC-09: audit rows and log lines hold no address line, serial, model or fact value, and name the actor by internal id only', async () => {
    const { principal, userId, householdId } = await owner();
    a().sink.clear();
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const system = await command(principal, 'addPropertySystem', `/${id}/systems`, {
      expected_version: 1,
      category_key: 'electrical',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const item = await command(principal, 'addEquipment', `/${id}/equipment`, {
      expected_version: 2,
      system_id: systemId,
      category_key: 'generator',
    });
    const equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    const serial = 'GEN-SERIAL-31337';
    const model = 'GEN-MODEL-PX9';
    await command(
      principal,
      'identifyEquipment',
      `/${id}/equipment/${equipmentId}/identification`,
      { expected_version: 3, identifier_type: 'serial', value: serial },
    );
    await command(
      principal,
      'identifyEquipment',
      `/${id}/equipment/${equipmentId}/identification`,
      { expected_version: 4, identifier_type: 'model', value: model },
    );
    const factId = (item.data.fact as { fact_id: string }).fact_id;
    await command(principal, 'supersedePropertyFact', `/${id}/facts/${factId}/supersede`, {
      expected_version: 5,
      value: 'electrical_panel',
    });
    await command(principal, 'updatePropertyAddress', `/${id}/address`, {
      expected_version: 6,
      address: { ...ADDRESS, line1: '77 Quiet Marsh Road' },
    });
    const secrets = [
      ADDRESS.line1,
      ADDRESS.line2,
      '77 Quiet Marsh Road',
      ADDRESS.city,
      ADDRESS.postal_code,
      serial,
      model,
      'electrical_panel',
      'generator',
    ];
    const audit = await auditRows(a(), id);
    expect(audit).toHaveLength(7);
    // a random identifier can hold the same five digits by chance, so identifiers are taken out first
    const withoutIds = (text: string): string =>
      text.replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi,
        '<id>',
      );
    const auditText = withoutIds(JSON.stringify(audit));
    for (const secret of secrets) expect(auditText, secret).not.toContain(secret);
    for (const row of audit) expect([row.actor_type, row.actor_id]).toEqual(['user', userId]);
    const logText = JSON.stringify(a().sink.records);
    for (const secret of secrets) expect(withoutIds(logText), secret).not.toContain(secret);
    expect(logText).not.toContain(principal.subject);
    // the request line names the operation and the internal actor; the domain line the aggregate
    const lines = requestLines(a().sink).filter(
      (line) => line.operation_id === 'identifyEquipment',
    );
    expect(lines.map((line) => line.actor_id)).toEqual([userId, userId]);
    const domainLines = a().sink.records.filter((record) => record.message === 'home command');
    expect(domainLines.length).toBe(7);
    expect(domainLines[0]).toMatchObject({
      domain: 'home-intelligence',
      operation: 'CreateProperty',
      aggregate_type: 'property',
      aggregate_id: id,
      result: 'created',
    });
  });
});
