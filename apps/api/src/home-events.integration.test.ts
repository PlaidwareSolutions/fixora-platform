import { randomUUID } from 'node:crypto';

import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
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
  requestLines,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-004 AC-02, AC-03, AC-04 and AC-08 through the real pipeline and PostgreSQL (decisions D3,
 * D5, D6, D11): every property command appends one event in the request transaction with the
 * response's correlation and the acting user's internal id; the request log line, the audit row and
 * the outbox row of one `CreateProperty` share that correlation; an idempotent replay appends no
 * second event; a failure after the append or a failing outbox statement leaves nothing; a refused
 * command appends nothing. The API composes the outbox over the repository's contracts exactly as
 * the bootstrap does (`identity-api.ts`).
 */
describe('FIX-HOME-004 events through the API', () => {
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

  const correlationOf = (result: CallResult): string =>
    (result.body.meta as { correlation_id: string }).correlation_id;
  const events = (propertyId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(a().database, { aggregateId: propertyId });
  const outboxCount = async (): Promise<number> => {
    const [row] = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.outbox_events',
    );
    return Number(row?.n ?? '0');
  };

  test('AC-02: one event per command, with the request correlation, the acting user and the property aggregate', async () => {
    const { principal, userId, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    expect(created.status).toBe(201);
    const id = created.data.property_id as string;
    const expected: [string, string][] = [
      ['fixora.home_intelligence.property_created', correlationOf(created)],
    ];
    const run = async (
      operationId: string,
      path: string,
      body: Record<string, unknown>,
      status: number,
      type: string,
    ): Promise<CallResult> => {
      const result = await command(principal, operationId, path, body);
      expect([operationId, result.status, result.code]).toEqual([operationId, status, undefined]);
      expected.push([type, correlationOf(result)]);
      return result;
    };
    await run(
      'updatePropertyAddress',
      `/${id}/address`,
      { expected_version: 1, address: ADDRESS },
      200,
      'fixora.home_intelligence.property_updated',
    );
    await run(
      'activateProperty',
      `/${id}/activate`,
      { expected_version: 2 },
      200,
      'fixora.home_intelligence.property_updated',
    );
    const system = await run(
      'addPropertySystem',
      `/${id}/systems`,
      { expected_version: 3, category_key: 'heating_cooling' },
      201,
      'fixora.home_intelligence.property_system_added',
    );
    const systemId = (system.data.system as { system_id: string }).system_id;
    const systemFact = (system.data.fact as { fact_id: string }).fact_id;
    const equipment = await run(
      'addEquipment',
      `/${id}/equipment`,
      { expected_version: 4, system_id: systemId, category_key: 'furnace' },
      201,
      'fixora.home_intelligence.equipment_added',
    );
    const equipmentId = (equipment.data.equipment as { equipment_id: string }).equipment_id;
    const equipmentFact = (equipment.data.fact as { fact_id: string }).fact_id;
    await run(
      'identifyEquipment',
      `/${id}/equipment/${equipmentId}/identification`,
      { expected_version: 5, identifier_type: 'serial', value: 'SN-WH-0042-ZX' },
      201,
      'fixora.home_intelligence.equipment_identified',
    );
    await run(
      'disputePropertyFact',
      `/${id}/facts/${systemFact}/dispute`,
      { expected_version: 6 },
      200,
      'fixora.home_intelligence.property_fact_disputed',
    );
    await run(
      'supersedePropertyFact',
      `/${id}/facts/${equipmentFact}/supersede`,
      { expected_version: 7, value: 'air_handler' },
      201,
      'fixora.home_intelligence.property_fact_superseded',
    );
    await run(
      'archiveProperty',
      `/${id}/archive`,
      { expected_version: 8 },
      200,
      'fixora.home_intelligence.property_updated',
    );

    const rows = await events(id);
    expect(rows.map((row) => [row.event_type, row.correlation_id])).toEqual(expected);
    for (const row of rows) {
      expect(row).toMatchObject({
        aggregate_type: 'Property',
        aggregate_id: id,
        actor_type: 'user',
        actor_id: userId,
        market_id: null,
        causation_id: null,
        published_at: null,
      });
      expect(row.payload_json).toMatchObject({ property_id: id });
    }
    expect(
      rows.map((row) => (row.payload_json as { property_version: number }).property_version),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // a random identifier can hold the same five digits by chance, so identifiers are taken out first
    const text = JSON.stringify(rows.map((row) => row.payload_json)).replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi,
      '<id>',
    );
    for (const needle of [
      ADDRESS.line1,
      ADDRESS.city,
      ADDRESS.postal_code,
      'SN-WH-0042-ZX',
      'furnace',
      'air_handler',
    ]) {
      expect(text).not.toContain(needle);
    }
  });

  test('AC-08: the request log line, the audit row and the outbox row of one CreateProperty share one correlation; the event instant is the row instant', async () => {
    const { principal, userId, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    expect(created.status).toBe(201);
    const id = created.data.property_id as string;
    const correlation = correlationOf(created);
    const line = requestLines(a().sink).find((record) => record.correlation_id === correlation);
    expect(line).toMatchObject({ status: 201, correlation_id: correlation });
    const audit = await auditRows(a(), id);
    expect(audit.map((row) => row.correlation_id)).toEqual([correlation]);
    const [event] = await events(id);
    expect(event).toMatchObject({
      event_type: 'fixora.home_intelligence.property_created',
      correlation_id: correlation,
      actor_id: userId,
      payload_json: { property_id: id, household_id: householdId, created_by_user_id: userId },
    });
    const [property] = await a().admin.rows<{ created_at: Date }>(
      'SELECT created_at FROM home.properties WHERE id = $1',
      [id],
    );
    expect(event?.occurred_at.getTime()).toBe(
      Math.floor((property?.created_at.getTime() ?? 0) / 1) -
        ((property?.created_at.getTime() ?? 0) % 1),
    );
    // the domain log line says an event was appended: its type and count, never the payload
    const domainLine = a()
      .sink.records.filter((record) => record.message === 'home command')
      .find((record) => record.aggregate_id === id);
    expect(domainLine).toMatchObject({
      operation: 'CreateProperty',
      event_type: 'fixora.home_intelligence.property_created',
      event_count: 1,
    });
    expect(JSON.stringify(domainLine)).not.toContain(householdId);
  });

  test('AC-04: an idempotent replay appends no second event', async () => {
    const { principal, householdId } = await owner();
    const key = `create-${randomUUID()}`;
    const first = await createPropertyCall(a(), principal, householdId, { key });
    expect(first.status).toBe(201);
    const id = first.data.property_id as string;
    const replay = await createPropertyCall(a(), principal, householdId, { key });
    expect([replay.status, replay.headers.get('idempotency-replayed')]).toEqual([201, 'true']);
    expect((await events(id)).map((row) => row.event_type)).toEqual([
      'fixora.home_intelligence.property_created',
    ]);
    const activateKey = `activate-${randomUUID()}`;
    const activated = await command(
      principal,
      'activateProperty',
      `/${id}/activate`,
      { expected_version: 1 },
      activateKey,
    );
    expect(activated.status).toBe(200);
    const replayed = await command(
      principal,
      'activateProperty',
      `/${id}/activate`,
      { expected_version: 1 },
      activateKey,
    );
    expect([replayed.status, replayed.headers.get('idempotency-replayed')]).toEqual([200, 'true']);
    expect((await events(id)).map((row) => row.event_type)).toEqual([
      'fixora.home_intelligence.property_created',
      'fixora.home_intelligence.property_updated',
    ]);
  });

  test('AC-03: a failure after the append leaves no property, audit or outbox row', async () => {
    const { principal, householdId } = await owner();
    const before = await homeRowCounts(a().admin);
    const outboxBefore = await outboxCount();
    a().faults.beforeCommit(() => {
      throw new Error('the request failed after the append');
    });
    const failed = await createPropertyCall(a(), principal, householdId);
    expect(failed.status).toBe(500);
    a().faults.beforeCommit(undefined);
    expect(await homeRowCounts(a().admin)).toEqual({ ...before, idempotency: before.idempotency });
    expect(await outboxCount()).toBe(outboxBefore);
  });

  test('AC-03: a failing outbox statement fails the command and commits no state change', async () => {
    const { principal, householdId } = await owner();
    const before = await homeRowCounts(a().admin);
    const outboxBefore = await outboxCount();
    a().faults.onStatement((sql) => {
      if (sql.includes('platform.outbox_events')) throw new Error('outbox statement failed');
    });
    const failed = await createPropertyCall(a(), principal, householdId);
    expect(failed.status).toBe(500);
    a().faults.onStatement(undefined);
    expect((await homeRowCounts(a().admin)).home).toBe(before.home);
    expect(await outboxCount()).toBe(outboxBefore);
    const [count] = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM home.properties WHERE household_id = $1',
      [householdId],
    );
    expect(count?.n).toBe('0');
  });

  test('a refused command appends nothing', async () => {
    const { principal, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    const stale = await command(principal, 'activateProperty', `/${id}/activate`, {
      expected_version: 7,
    });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect((await events(id)).map((row) => row.event_type)).toEqual([
      'fixora.home_intelligence.property_created',
    ]);
  });
});
