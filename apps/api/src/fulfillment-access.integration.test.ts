import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-FUL-002 Part A through the real pipeline, PostgreSQL and the composed Customer & Identity
 * `Authorizer` (no fake authoriser): a homeowner route authorises `property:<the request's
 * property>`; a stranger and an unknown request answer the same 403 (the withheld-key precedent,
 * nothing about existence leaks); the owner reads and cancels their own request; nothing is written
 * by a refused call. With no policy and no candidate pool composed, booking is refused and nothing
 * is written (fail closed).
 */
describe('FIX-FUL-002: Fulfillment homeowner routes with the real Authorizer', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let owner: { principal: Principal; userId: string; householdId: string };
  let stranger: Principal;
  let propertyId = '';
  let requestId = '';

  const requestCount = async (): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*) AS n FROM fulfillment.service_requests',
        )
      )[0]?.n,
    );

  beforeAll(async () => {
    api = await startIdentityApi({});
    a().authorizer.useReal();
    owner = await homeowner(a());
    stranger = (await activeUser(a())).principal;
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    expect(created.status).toBe(201);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    requestId = randomUUID();
    await a().admin.rows(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
  });
  afterAll(async () => {
    await api?.close();
  });

  const create = (principal?: Principal) =>
    a().call({
      operationId: 'createServiceRequest',
      method: 'POST',
      path: '/api/v1/service-requests',
      ...(principal === undefined ? {} : { principal }),
      key: randomUUID(),
      body: {
        property_id: propertyId,
        diagnostic_case_id: randomUUID(),
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [
          { starts_at: '2026-12-01T09:00:00Z', ends_at: '2026-12-01T17:00:00Z' },
        ],
      },
    });
  const read = (id: string, principal?: Principal) =>
    a().call({
      operationId: 'getServiceRequest',
      method: 'GET',
      path: `/api/v1/service-requests/${id}`,
      ...(principal === undefined ? {} : { principal }),
    });
  const cancel = (id: string, principal: Principal | undefined, reason = 'NO_LONGER_NEEDED') =>
    a().call({
      operationId: 'cancelServiceRequest',
      method: 'POST',
      path: `/api/v1/service-requests/${id}/cancel`,
      ...(principal === undefined ? {} : { principal }),
      key: randomUUID(),
      body: { reason_code: reason },
    });

  test('anonymous is 401 and a stranger 403, with nothing written', async () => {
    const before = await requestCount();
    expect((await create()).status).toBe(401);
    expect((await create(stranger)).status).toBe(403);
    expect(await requestCount()).toBe(before);
  });

  test('the owner with no policy composed is refused booking and nothing is written (fail closed)', async () => {
    const before = await requestCount();
    const refused = await create(owner.principal);
    // the case is unknown to Diagnosis here, so the request cannot be made from it: never a created request
    expect([404, 422, 503]).toContain(refused.status);
    expect(await requestCount()).toBe(before);
  });

  test('a stranger and an unknown request are both 403; the owner reads their own', async () => {
    expect((await read(requestId, stranger)).status).toBe(403);
    expect((await read(randomUUID(), owner.principal)).status).toBe(403);
    expect((await read(randomUUID(), stranger)).status).toBe(403);
    expect((await read(requestId)).status).toBe(401);
    const mine = await read(requestId, owner.principal);
    expect(mine.status).toBe(200);
    expect(mine.data).toMatchObject({ id: requestId, state: 'CREATED', trade_code: 'PLUMBING' });
    // no requester or address in the body; the home and the case it names are the household's own.
    // FIX-FUL-007 adds the request's current appointment id (none yet)
    expect(mine.data.current_appointment_id).toBeNull();
    expect(mine.data.allowed_actions).toEqual({
      cancel: {
        reason_codes: [
          'NO_LONGER_NEEDED',
          'FOUND_ANOTHER_PROVIDER',
          'SCHEDULING_CONFLICT',
          'OTHER',
        ],
      },
    });
    expect(Object.keys(mine.data).sort()).toEqual([
      'allowed_actions',
      'current_appointment_id',
      'diagnostic_case_id',
      'id',
      'postal_code',
      'property_id',
      'state',
      'state_changed_at',
      'trade_code',
      'version',
    ]);
  });

  test('a stranger cannot cancel; the owner cancels, once, with a reason from the list', async () => {
    expect((await cancel(requestId, stranger)).status).toBe(403);
    expect((await cancel(requestId, owner.principal, 'free text')).status).toBe(400);
    const done = await cancel(requestId, owner.principal);
    expect(done.status).toBe(200);
    expect(done.data).toMatchObject({ request: { state: 'CANCELLED' } });
    // a second cancel is an invalid transition, never a silent success
    expect((await cancel(requestId, owner.principal)).status).toBe(409);
    const rows = await a().admin.rows<{ reason_codes: string[] }>(
      "SELECT reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'REQUEST_CANCELLED'",
      [requestId],
    );
    expect(rows).toEqual([{ reason_codes: ['NO_LONGER_NEEDED'] }]);
  });
});
