import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  register,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-008 through the real pipeline, the real Customer & Identity authoriser and PostgreSQL (plan
 * D-6, D-11): the homeowner sets and reads their own address; the set answer and the stored
 * idempotency record carry no address, and neither does any log line; a replay answers the stored
 * result; another person reads only their own; a caller without the homeowner role, an unverified
 * and a suspended account are refused and nothing is written.
 */

describe('FIX-ID-008 contact-address routes', () => {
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
  beforeEach(() => {
    a().authorizer.useReal();
  });

  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => a().database.transaction(async (tx) => [...(await tx.query<Row>(text, params)).rows]);
  const newAddress = () => `route-${randomUUID()}@example.test`;
  const put = (principal: Principal, address: unknown, key?: string, channel = 'email') =>
    a().call({
      operationId: 'setContactAddress',
      method: 'PUT',
      path: `/api/v1/me/contact-addresses/${channel}`,
      principal,
      body: { address },
      ...(key === undefined ? {} : { key }),
    });
  const get = (principal: Principal): Promise<CallResult> =>
    a().call({
      operationId: 'getContactAddresses',
      method: 'GET',
      path: '/api/v1/me/contact-addresses',
      principal,
    });
  const rowsHolding = async (address: string) => {
    const pattern = `%${address}%`;
    const [idempotency] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.idempotency_records r WHERE row_to_json(r)::text LIKE $1',
      [pattern],
    );
    const [audit] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.audit_events r WHERE row_to_json(r)::text LIKE $1',
      [pattern],
    );
    const [outbox] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.outbox_events r WHERE row_to_json(r)::text LIKE $1',
      [pattern],
    );
    return {
      idempotency: Number(idempotency?.n),
      audit: Number(audit?.n),
      outbox: Number(outbox?.n),
    };
  };

  test('a homeowner sets and reads their own address; the answer, the stored record and the logs hold no address', async () => {
    const owner = await activeUser(a());
    const address = newAddress();
    const key = `key-${randomUUID()}`;
    const created = await put(owner.principal, address, key);
    expect(created.status).toBe(201);
    expect(created.data).toEqual({
      channel: 'email',
      state: 'UNVERIFIED',
      verified_at: null,
      version: 1,
      updated_at: expect.any(String) as unknown,
    });
    expect(JSON.stringify(created.body)).not.toContain(address);
    // a replay of the same key answers the stored result and writes nothing more
    const replay = await put(owner.principal, address, key);
    expect([replay.status, replay.data]).toEqual([201, created.data]);
    // the same address under a new key is unchanged
    expect((await put(owner.principal, address)).status).toBe(200);
    const own = await get(owner.principal);
    expect(own.status).toBe(200);
    expect(own.data).toEqual({
      contact_addresses: [
        {
          channel: 'email',
          address,
          state: 'UNVERIFIED',
          verified_at: null,
          version: 1,
          updated_at: expect.any(String) as unknown,
        },
      ],
    });
    expect(await rowsHolding(address)).toEqual({ idempotency: 0, audit: 0, outbox: 0 });
    expect(JSON.stringify(a().sink.records)).not.toContain(address);
    // another homeowner reads only their own
    const other = await activeUser(a());
    expect((await get(other.principal)).data).toEqual({ contact_addresses: [] });
  });

  test('a bad address or channel is refused by field, never by value, and writes nothing', async () => {
    const owner = await activeUser(a());
    const bad = `bad ${randomUUID()}`;
    const refused = await put(owner.principal, bad);
    expect([refused.status, refused.code]).toEqual([400, 'IDENTITY_REQUEST_INVALID']);
    expect(JSON.stringify(refused.body)).not.toContain(bad);
    const channel = await put(owner.principal, newAddress(), undefined, 'sms');
    expect(channel.code).toBe('IDENTITY_REQUEST_INVALID');
    expect(
      await sql('SELECT 1 FROM identity.contact_addresses WHERE user_id = $1', [owner.userId]),
    ).toEqual([]);
    expect(JSON.stringify(a().sink.records)).not.toContain(bad);
  });

  test('no homeowner role, an unverified and a suspended account are refused; nothing is written', async () => {
    const noRole = await activeUser(a());
    await sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
      noRole.userId,
    ]);
    const pending = await register(a());
    const suspended = await activeUser(a());
    await sql(
      "UPDATE identity.users SET status = 'SUSPENDED', status_changed_at = now(), version = version + 1 WHERE id = $1",
      [suspended.userId],
    );
    for (const [name, account, status, code] of [
      ['no role', noRole, 403, 'AUTH_FORBIDDEN'],
      ['pending', pending, 422, 'IDENTITY_ACCOUNT_RESTRICTED'],
      ['suspended', suspended, 403, 'AUTH_FORBIDDEN'],
    ] as const) {
      const address = newAddress();
      const refused = await put(account.principal, address);
      expect([refused.status, refused.code], name).toEqual([status, code]);
      expect(
        await sql('SELECT 1 FROM identity.contact_addresses WHERE user_id = $1', [account.userId]),
        name,
      ).toEqual([]);
    }
    expect((await get(noRole.principal)).code).toBe('AUTH_FORBIDDEN');
  });
});
