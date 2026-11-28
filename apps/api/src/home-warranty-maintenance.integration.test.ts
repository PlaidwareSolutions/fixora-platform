import { randomUUID } from 'node:crypto';

import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  CUSTOMER_GRANT,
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
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-009 through the real pipeline and PostgreSQL (plan D-8, D-10, D-13, D-14): the six
 * record routes. A write runs in the request transaction and writes `home.warranties` or
 * `home.maintenance_records` plus the platform audit, idempotency and outbox rows only (ADR-0011 T1);
 * a retry with the same key replays and writes nothing; a correction supersedes and the list shows
 * both; a refusal writes nothing. The member, stranger and archived cells are the matrix's
 * (`home-matrix.integration.test.ts`).
 */
describe('FIX-HOME-009 warranty and maintenance routes', () => {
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

  async function property(): Promise<{ principal: Principal; userId: string; id: string }> {
    const found = await homeowner(a());
    // review m-4: the record writes need an allow naming a household grant
    allow(a(), [{ principal: found.principal, keys: HOME_KEYS, allowedBy: CUSTOMER_GRANT }]);
    const created = await createPropertyCall(a(), found.principal, found.householdId);
    expect(created.status).toBe(201);
    return {
      principal: found.principal,
      userId: found.userId,
      id: created.data.property_id as string,
    };
  }

  function call(
    principal: Principal,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    key?: string,
  ): Promise<CallResult> {
    return a().call({
      operationId,
      method,
      path: `/api/v1/properties${path}`,
      principal,
      ...(body === undefined ? {} : { body }),
      ...(key === undefined ? {} : { key }),
    });
  }

  function lastWrites(table: string): void {
    const writes = a().recording.writes.at(-1);
    expect(writes).toBeDefined();
    if (writes !== undefined) {
      assertSingleDomainWrites(writes, { domain: 'home' });
      expect(writes.tables).toEqual([
        table,
        'platform.audit_events',
        'platform.idempotency_records',
        'platform.outbox_events',
      ]);
    }
  }

  test('recordWarranty answers 201 with the entry as entered; a replay with the key writes nothing; another body is refused', async () => {
    const { principal, userId, id } = await property();
    const key = `warranty-${randomUUID()}`;
    const body = {
      subject: { type: 'property', id: null },
      provider_name: 'Route Test Home Shield',
      start_date: '2024-05-01',
      end_date: '2029-04-30',
    };
    a().recording.clearWrites();
    const first = await call(principal, 'recordWarranty', 'POST', `/${id}/warranties`, body, key);
    expect([first.status, first.code]).toEqual([201, undefined]);
    lastWrites('home.warranties');
    expect(first.data).toMatchObject({
      property_id: id,
      provider_name: 'Route Test Home Shield',
      start_date: '2024-05-01',
      end_date: '2029-04-30',
      source_type: 'USER_PROVIDED',
      status: 'REPORTED',
    });
    const before = await homeRowCounts(a().admin);
    const replay = await call(principal, 'recordWarranty', 'POST', `/${id}/warranties`, body, key);
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    expect(await homeRowCounts(a().admin)).toEqual(before);
    const reused = await call(
      principal,
      'recordWarranty',
      'POST',
      `/${id}/warranties`,
      { ...body, provider_name: 'Another' },
      key,
    );
    expect([reused.status, reused.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    expect(await homeRowCounts(a().admin)).toEqual(before);
    const [audit] = (await auditRows(a(), id)).filter(
      (row) => row.action === 'home.warranty.record',
    );
    expect(audit).toMatchObject({ actor_type: 'user', actor_id: userId, resource_id: id });
    expect(JSON.stringify(audit)).not.toContain('Route Test Home Shield');
  });

  test('correctWarranty supersedes; the list shows the correction and the kept predecessor; a second correction is 409', async () => {
    const { principal, id } = await property();
    const recorded = await call(principal, 'recordWarranty', 'POST', `/${id}/warranties`, {
      subject: { type: 'property', id: null },
      provider_name: 'First entry',
    });
    const warrantyId = recorded.data.warranty_id as string;
    a().recording.clearWrites();
    const corrected = await call(
      principal,
      'correctWarranty',
      'POST',
      `/${id}/warranties/${warrantyId}/correction`,
      { subject: { type: 'property', id: null }, provider_name: 'Corrected entry' },
    );
    expect(corrected.status).toBe(201);
    lastWrites('home.warranties');
    expect(corrected.data.supersedes_warranty_id).toBe(warrantyId);
    const list = await call(principal, 'listWarranties', 'GET', `/${id}/warranties`);
    expect(list.status).toBe(200);
    const entries = list.data.warranties as { warranty_id: string; status: string }[];
    expect(entries.map((entry) => [entry.warranty_id, entry.status])).toEqual([
      [corrected.data.warranty_id, 'REPORTED'],
      [warrantyId, 'SUPERSEDED'],
    ]);
    const before = await homeRowCounts(a().admin);
    const again = await call(
      principal,
      'correctWarranty',
      'POST',
      `/${id}/warranties/${warrantyId}/correction`,
      { subject: { type: 'property', id: null }, provider_name: 'Third' },
    );
    expect([again.status, again.code]).toEqual([409, 'HOME_RECORD_SUPERSEDED']);
    const unknown = await call(
      principal,
      'correctWarranty',
      'POST',
      `/${id}/warranties/${randomUUID()}/correction`,
      { subject: { type: 'property', id: null }, provider_name: 'Third' },
    );
    expect([unknown.status, unknown.code]).toEqual([404, 'HOME_RECORD_NOT_FOUND']);
    const badPath = await call(
      principal,
      'correctWarranty',
      'POST',
      `/${id}/warranties/not-a-uuid/correction`,
      { subject: { type: 'property', id: null }, provider_name: 'Third' },
    );
    expect([badPath.status, badPath.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('maintenance: record, correct and list; an unknown field, a subject of nowhere and a bad cursor are refused and write nothing', async () => {
    const { principal, id } = await property();
    a().recording.clearWrites();
    const recorded = await call(
      principal,
      'recordMaintenanceCompletion',
      'POST',
      `/${id}/maintenance-records`,
      {
        subject: { type: 'property', id: null },
        performed_on: '2025-10-04',
        description: 'Flushed the water heater tank',
      },
    );
    expect(recorded.status).toBe(201);
    lastWrites('home.maintenance_records');
    const recordId = recorded.data.maintenance_record_id as string;
    const corrected = await call(
      principal,
      'correctMaintenanceRecord',
      'POST',
      `/${id}/maintenance-records/${recordId}/correction`,
      {
        subject: { type: 'property', id: null },
        performed_on: '2025-10-05',
        description: 'Flushed the water heater tank',
      },
    );
    expect(corrected.status).toBe(201);
    const list = await call(
      principal,
      'listMaintenanceRecords',
      'GET',
      `/${id}/maintenance-records`,
    );
    expect(
      (list.data.maintenance_records as { maintenance_record_id: string; status: string }[]).map(
        (entry) => [entry.maintenance_record_id, entry.status],
      ),
    ).toEqual([
      [corrected.data.maintenance_record_id, 'REPORTED'],
      [recordId, 'SUPERSEDED'],
    ]);
    expect(list.data.next_after).toBeNull();
    const before = await homeRowCounts(a().admin);
    const extra = await call(
      principal,
      'recordMaintenanceCompletion',
      'POST',
      `/${id}/maintenance-records`,
      {
        subject: { type: 'property', id: null },
        performed_on: '2025-10-04',
        description: 'x',
        next_due_on: '2026-10-04',
      },
    );
    expect([extra.status, extra.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    const nowhere = await call(
      principal,
      'recordMaintenanceCompletion',
      'POST',
      `/${id}/maintenance-records`,
      {
        subject: { type: 'equipment', id: randomUUID() },
        performed_on: '2025-10-04',
        description: 'x',
      },
    );
    expect([nowhere.status, nowhere.code]).toEqual([404, 'HOME_SUBJECT_NOT_FOUND']);
    const cursor = await call(
      principal,
      'listMaintenanceRecords',
      'GET',
      `/${id}/maintenance-records?after=${randomUUID()}`,
    );
    expect([cursor.status, cursor.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });
});
