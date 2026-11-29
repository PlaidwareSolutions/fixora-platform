import { randomUUID } from 'node:crypto';

import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { publishedCase, setUpDiagnosisActors } from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SVC-008 Part A over HTTP, the real pipeline, PostgreSQL and the real `Authorizer` (plan D-1,
 * D-2, D-11): the technician's equipment list under the diagnostic brief's access rule, and the
 * equipment reference on `recordInstalledPart`, checked against the work order's property as read
 * from the owners (Fulfillment's request property, Home's equipment).
 */
describe('FIX-SVC-008: the equipment a part was fitted to, over HTTP', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let outsider: Company;
  let colleague: Person;
  let staff: Person;
  let technicianId = '';
  let ownerUserId = '';
  let owner: Awaited<ReturnType<typeof homeowner>> | undefined;
  let propertyId = '';
  let furnaceId = '';
  let coilId = '';
  let foreignEquipmentId = '';
  /** A published case whose equipment is the furnace (the brief names it). */
  let furnaceCaseId = '';
  /** A published case of the furnace that a safety escalation stops (review MINOR-A). */
  let stoppedCaseId = '';
  /** A published case that names no equipment (G-SVC-008-1 option A: every category still shows). */
  let noEquipmentCaseId = '';
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const DEADLINE_MS = 4000;

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  /** A property with one system and the given equipment items, built through the Home routes. */
  async function homeWith(
    who: { principal: Principal; householdId: string },
    categories: readonly string[],
  ): Promise<{ propertyId: string; equipment: string[] }> {
    const created = await createPropertyCall(a(), who.principal, who.householdId);
    const id = String(created.data.property_id);
    await grantHousehold(a(), id, who.householdId);
    const post = (operationId: string, path: string, body: Record<string, unknown>) =>
      a().call({
        operationId,
        method: 'POST',
        path: `/api/v1/properties/${id}${path}`,
        principal: who.principal,
        body,
      });
    const system = await post('addPropertySystem', '/systems', {
      expected_version: 1,
      category_key: 'heating_cooling',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const equipment: string[] = [];
    for (const [index, category] of categories.entries()) {
      const item = await post('addEquipment', '/equipment', {
        expected_version: 2 + index,
        system_id: systemId,
        category_key: category,
      });
      equipment.push((item.data.equipment as { equipment_id: string }).equipment_id);
    }
    await post('identifyEquipment', `/equipment/${equipment[0] ?? ''}/identification`, {
      expected_version: 2 + categories.length,
      identifier_type: 'serial',
      value: 'BRIEF-SERIAL-NEEDLE',
    });
    return { propertyId: id, equipment };
  }

  let seedDay = 0;
  /** A request of the owner's property assigned to `technicianRow`, with an ARRIVED visit. */
  async function seedAssigned(
    technicianRow: string = technicianId,
    caseId: string = randomUUID(),
    requestPropertyId: string = propertyId,
  ) {
    const requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, ownerUserId, requestPropertyId, caseId],
    );
    const candidateId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianRow],
    );
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianRow],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + make_interval(days => $5::int),
               now() + make_interval(days => $5::int, hours => 2), now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianRow, String((seedDay += 1))],
    );
    return { requestId, assignmentId };
  }

  beforeAll(async () => {
    // review MAJOR-1 (ADR-0011 P1): a request pool of two, so a test can hold one connection and
    // leave the record exactly its own; a read on the request pool would wait to the deadline
    api = await startIdentityApi({
      requestPool: { max: 2 },
      requestTimeoutMs: DEADLINE_MS,
      serviceExecution: {
        objectStore: store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
        // the command's own ports on the decision pool, as the bootstrap (P1)
        portsOnDecisionPool: true,
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    company = await world.company();
    outsider = await world.company();
    colleague = await world.member(company.id, 'technician');
    technicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, company.tech, company.id],
      [randomUUID(), colleague, company.id],
      [randomUUID(), outsider.tech, outsider.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    owner = await homeowner(a());
    ownerUserId = owner.userId;
    const home = await homeWith(owner, ['furnace', 'heat_pump']);
    propertyId = home.propertyId;
    [furnaceId = '', coilId = ''] = home.equipment;
    const neighbour = await homeowner(a());
    [foreignEquipmentId = ''] = (await homeWith(neighbour, ['furnace'])).equipment;
    const fixtures = await setUpDiagnosisActors(a());
    furnaceCaseId = (await publishedCase(a(), fixtures)).caseId;
    stoppedCaseId = (await publishedCase(a(), fixtures)).caseId;
    noEquipmentCaseId = (await publishedCase(a(), fixtures)).caseId;
    for (const id of [furnaceCaseId, stoppedCaseId]) {
      await sql('UPDATE diagnosis.diagnostic_cases SET equipment_id = $2 WHERE id = $1', [
        id,
        furnaceId,
      ]);
    }
    await sql(
      "UPDATE diagnosis.human_reviews SET outcome = 'SAFETY_ESCALATION' WHERE diagnostic_case_id = $1",
      [stoppedCaseId],
    );
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
  ): Promise<CallResult> =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
    });
  const equipmentList = (requestId: string, who?: Person) =>
    call(
      'listTechnicianPropertyEquipment',
      'GET',
      `/technician/service-requests/${requestId}/equipment`,
      who?.principal,
    );
  const refusalBytes = (got: CallResult): string => {
    const rest = Object.fromEntries(Object.entries(got.body).filter(([key]) => key !== 'meta'));
    return JSON.stringify([got.status, rest]);
  };

  /** A work order of a fresh request, IN_PROGRESS, with its version. */
  async function inProgress(): Promise<{ id: string; version: number; requestId: string }> {
    const seeded = await seedAssigned();
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: seeded.assignmentId,
    });
    let order = (made.body as { data: { work_order: { id: string; version: number } } }).data
      .work_order;
    const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
    for (const [operationId, suffix, body] of [
      ['acceptWorkOrder', '/accept', {}],
      [
        'confirmScopeV2',
        '/scope/confirm/v2',
        {
          work_description: 'Replace the igniter.',
          price: { total: usd(9000), lines: [{ kind: 'LABOR', amount: usd(9000) }] },
        },
      ],
      ['startWork', '/start', {}],
    ] as const) {
      const moved = await call(
        operationId,
        'POST',
        `/technician/work-orders/${order.id}${suffix}`,
        company.tech.principal,
        { expected_version: order.version, ...body },
      );
      expect(moved.status, `${operationId} ${JSON.stringify(moved.body)}`).toBeLessThan(300);
      order = (moved.body as { data: { work_order: { id: string; version: number } } }).data
        .work_order;
    }
    return { ...order, requestId: seeded.requestId };
  }

  test('D-11, G-SVC-008-1 option A (founder round 31): the assigned technician lists every equipment item by id and category key, and the system categories, nothing else', async () => {
    const { requestId } = await seedAssigned(technicianId, furnaceCaseId);
    const got = await equipmentList(requestId, company.tech);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.data).toEqual({
      request_id: requestId,
      equipment: [
        { equipment_id: furnaceId, category_key: 'furnace' },
        { equipment_id: coilId, category_key: 'heat_pump' },
      ],
      systems: [{ category_key: 'heating_cooling' }],
    });
    // privacy: exactly these keys, no model, serial, fact, provenance or actor
    expect(Object.keys(got.data).sort()).toEqual(['equipment', 'request_id', 'systems']);
    for (const item of got.data.equipment as Record<string, unknown>[]) {
      expect(Object.keys(item).sort()).toEqual(['category_key', 'equipment_id']);
    }
    const text = JSON.stringify(got.body);
    for (const secret of [
      propertyId,
      ownerUserId,
      ADDRESS.line1,
      'BRIEF-SERIAL-NEEDLE',
      'serial',
      'model',
      'provenance',
      'created_by',
      foreignEquipmentId,
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    // a case that names no equipment of the property still shows every item's category
    const bare = await seedAssigned(technicianId, noEquipmentCaseId);
    const all = await equipmentList(bare.requestId, company.tech);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.data.equipment).toEqual([
      { equipment_id: furnaceId, category_key: 'furnace' },
      { equipment_id: coilId, category_key: 'heat_pump' },
    ]);
    expect(all.data.systems).toEqual([{ category_key: 'heating_cooling' }]);
    // review MINOR-A: an unknown case shows no property context, as the brief: ids only
    const other = await seedAssigned();
    const none = await equipmentList(other.requestId, company.tech);
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect(none.data.equipment).toEqual([
      { equipment_id: furnaceId, category_key: null },
      { equipment_id: coilId, category_key: null },
    ]);
    expect(none.data.systems).toEqual([]);
  });

  test('review MINOR-A: a stopped case shows the equipment ids (the record check needs them) and no category or system, as the brief', async () => {
    const { requestId } = await seedAssigned(technicianId, stoppedCaseId);
    const got = await equipmentList(requestId, company.tech);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.data).toEqual({
      request_id: requestId,
      equipment: [
        { equipment_id: furnaceId, category_key: null },
        { equipment_id: coilId, category_key: null },
      ],
      systems: [],
    });
  });

  test('D-11: an archived property answers the same 403 as an unknown request, with nothing of the property', async () => {
    if (owner === undefined) throw new Error('no owner');
    const archived = await homeWith(owner, ['furnace']);
    // version 1, then the system, the equipment item and its identification: 4
    const done = await a().call({
      operationId: 'archiveProperty',
      method: 'POST',
      path: `/api/v1/properties/${archived.propertyId}/archive`,
      principal: owner.principal,
      key: randomUUID(),
      body: { expected_version: 4 },
    });
    expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
    const { requestId } = await seedAssigned(technicianId, furnaceCaseId, archived.propertyId);
    const got = await equipmentList(requestId, company.tech);
    const unknown = await equipmentList(randomUUID(), company.tech);
    expect([got.status, unknown.status]).toEqual([403, 403]);
    expect((got.body as { error?: { code?: string } }).error?.code).toBe(
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    );
    expect(refusalBytes(got)).toBe(refusalBytes(unknown));
    expect(JSON.stringify(got.body)).not.toContain(archived.equipment[0] ?? 'none');
  });

  test('D-11: anyone but the live assignee answers the same 403: a colleague, another company, an unknown request, an ended assignment', async () => {
    const mine = await seedAssigned();
    const ended = await seedAssigned();
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE service_request_id = $1",
      [ended.requestId],
    );
    const answers = [
      await equipmentList(mine.requestId, colleague),
      await equipmentList(mine.requestId, outsider.tech),
      await equipmentList(randomUUID(), company.tech),
      await equipmentList(ended.requestId, company.tech),
    ];
    expect(answers.map((r) => r.status)).toEqual([403, 403, 403, 403]);
    expect(new Set(answers.map(refusalBytes)).size).toBe(1);
    expect((await equipmentList(mine.requestId)).status).toBe(401);
  });

  test("D-1, D-2: a part records the equipment of the work order's property; another property's equipment is SERVICE_REQUEST_INVALID and writes nothing", async () => {
    const order = await inProgress();
    const base = `/technician/work-orders/${order.id}`;
    const parts = async () =>
      Number(
        (
          await sql<{ n: string }>(
            'SELECT count(*)::text AS n FROM service.installed_parts WHERE work_order_id = $1',
            [order.id],
          )
        )[0]?.n,
      );
    for (const equipmentId of [foreignEquipmentId, randomUUID()]) {
      const refused = await call(
        'recordInstalledPart',
        'POST',
        `${base}/parts`,
        company.tech.principal,
        {
          expected_version: order.version,
          description: 'Igniter',
          quantity: 1,
          installed_at: new Date().toISOString(),
          serial_number: 'PART-SERIAL-NEEDLE',
          equipment_id: equipmentId,
        },
      );
      expect(refused.status).toBe(400);
      expect(refused.body.error).toMatchObject({
        code: 'SERVICE_REQUEST_INVALID',
        details: { fields: ['equipment_id'] },
      });
      expect(JSON.stringify(refused.body)).not.toContain('PART-SERIAL-NEEDLE');
      expect(await parts()).toBe(0);
    }
    const recorded = await call(
      'recordInstalledPart',
      'POST',
      `${base}/parts`,
      company.tech.principal,
      {
        expected_version: order.version,
        description: 'Igniter',
        quantity: 1,
        installed_at: new Date().toISOString(),
        manufacturer: 'Example Heating Co',
        model_number: 'EXM-40-T',
        serial_number: 'PART-SERIAL-NEEDLE',
        equipment_id: coilId,
      },
    );
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
    const part = recorded.data.installed_part as { id: string; equipment_id: string };
    expect(part.equipment_id).toBe(coilId);
    const read = await call(
      'getInstalledPartsAsTechnician',
      'GET',
      `${base}/parts`,
      company.tech.principal,
    );
    expect((read.data.parts as { equipment_id: string }[]).map((p) => p.equipment_id)).toEqual([
      coilId,
    ]);
    // the event carries the request, the equipment and the identifiers (CONFIDENTIAL, version 2)
    const events = await sql<{ event_version: number; payload: Record<string, unknown> }>(
      `SELECT event_version, payload_json AS payload FROM platform.outbox_events
        WHERE aggregate_id = $1 AND event_type = 'fixora.service_execution.part_installed'`,
      [part.id],
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.event_version).toBe(2);
    expect(events[0]?.payload).toMatchObject({
      service_request_id: order.requestId,
      equipment_id: coilId,
      serial_number: 'PART-SERIAL-NEEDLE',
    });
  });

  test('review MAJOR-1 (ADR-0011 P1): with the request pool held but for the record own connection, a part naming an equipment is recorded well before the deadline (every equipment read is on the decision pool)', async () => {
    const order = await inProgress();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding!: () => void;
    const taken = new Promise<void>((resolve) => {
      holding = resolve;
    });
    const holder = a().database.transaction(async () => {
      holding();
      await held;
    });
    await taken;
    try {
      const started = performance.now();
      const recorded = await call(
        'recordInstalledPart',
        'POST',
        `/technician/work-orders/${order.id}/parts`,
        company.tech.principal,
        {
          expected_version: order.version,
          description: 'Flame sensor',
          quantity: 1,
          installed_at: new Date().toISOString(),
          equipment_id: furnaceId,
        },
      );
      expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
      expect(performance.now() - started).toBeLessThan(DEADLINE_MS / 2);
    } finally {
      release();
      await holder;
    }
  });
});
