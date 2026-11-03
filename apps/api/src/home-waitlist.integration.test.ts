import { randomUUID } from 'node:crypto';

import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { allow, homeRowCounts } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  TEST_SYSTEM_ACTOR_ID,
  TEST_UNNAMED_SYSTEM_ACTOR_ID,
  activeUser,
  rowCounts,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-006 waitlist through the real pipeline and PostgreSQL (plan section 1.5: AC-05 to AC-08,
 * AC-13 and the failure tests). Consent is granted and withdrawn through the Customer & Identity
 * application, as a homeowner would through its routes, and read by the real consent adapter over
 * the decision pool. Every join and leave writes `home` plus platform rows only (ADR-0011 T1) and
 * never an `identity` row; no audit row, log line or error carries the ZIP code.
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const ZIP_IN_CLOSED = '99811';
const ZIP_IN_NONE = '99812';
const ZIP_SERVED = '99813';
const WAITLIST_KEYS = ['serviceability.check', 'waitlist.join', 'waitlist.leave', 'waitlist.read'];

describe('FIX-HOME-006 waitlist through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  const users: { principal: Principal; userId: string }[] = [];

  beforeAll(async () => {
    api = await startIdentityApi();
    admin = (await activeUser(a())).principal;
    permit();
    // fixture coverage: one ZIP in the closed seeded region, one in a second, open region
    await a().admin.rows(
      `INSERT INTO home.service_regions (id, market_id, display_name, status)
       VALUES ('2a6e1f3c-7d4b-4c9e-8f1a-5b3c2d1e0f9a', $1, 'Fixture open region', 'OPEN')`,
      [MARKET],
    );
    await a().admin.rows(
      `INSERT INTO home.service_region_postal_codes (postal_code, service_region_id) VALUES
       ($1, $2), ($3, '2a6e1f3c-7d4b-4c9e-8f1a-5b3c2d1e0f9a')`,
      [ZIP_IN_CLOSED, REGION, ZIP_SERVED],
    );
  });

  afterAll(async () => {
    await api?.close();
  });

  afterEach(() => {
    a().consent.fail(undefined);
  });

  function permit(): void {
    allow(a(), [
      { principal: admin, keys: [...WAITLIST_KEYS, 'waitlist.read-demand', 'geography.read'] },
      ...users.map((user) => ({ principal: user.principal, keys: WAITLIST_KEYS })),
    ]);
  }

  async function user(): Promise<{ principal: Principal; userId: string }> {
    const created = await activeUser(a());
    const found = { principal: created.principal, userId: created.userId };
    users.push(found);
    permit();
    return found;
  }

  const consent = (userId: string, command: 'grantConsent' | 'withdrawConsent') =>
    runWithContext({ correlation_id: `fixture-consent-${randomUUID()}` }, () =>
      a().faults.transaction((tx) =>
        a().application.commands[command](tx, {
          actor: { type: 'user', userId },
          consentType: 'waitlist',
        }),
      ),
    );

  const join = (principal: Principal, postal: string, key?: string): Promise<CallResult> =>
    a().call({
      operationId: 'joinWaitlist',
      method: 'POST',
      path: '/api/v1/waitlist-entries',
      principal,
      body: { postal_code: postal },
      ...(key === undefined ? {} : { key }),
    });
  const leave = (principal: Principal, entryId: string): Promise<CallResult> =>
    a().call({
      operationId: 'leaveWaitlist',
      method: 'POST',
      path: `/api/v1/waitlist-entries/${entryId}/leave`,
      principal,
    });
  const mine = async (principal: Principal): Promise<Record<string, unknown>[]> => {
    const listed = await a().call({
      operationId: 'listMyWaitlistEntries',
      method: 'GET',
      path: '/api/v1/waitlist-entries',
      principal,
    });
    expect(listed.status).toBe(200);
    return listed.data.entries as Record<string, unknown>[];
  };
  const entryAudit = (entryId: string) =>
    a().admin.rows<{
      actor_type: string;
      actor_id: string;
      action: string;
      before_summary: unknown;
      after_summary: unknown;
      correlation_id: string | null;
      request_id: string | null;
    }>(
      `SELECT actor_type, actor_id, action, before_summary, after_summary, correlation_id, request_id
       FROM platform.audit_events WHERE resource_type = 'waitlist_entry' AND resource_id = $1
       ORDER BY occurred_at, audit_id`,
      [entryId],
    );
  const entriesOf = (userId: string) =>
    a().admin.rows<{ postal_code: string }>(
      'SELECT postal_code FROM home.waitlist_entries WHERE user_id = $1 ORDER BY postal_code COLLATE "C"',
      [userId],
    );

  test('AC-05: with the consent, a join creates one entry with the market; a second join for the ZIP returns it; nothing else is kept', async () => {
    const { principal, userId } = await user();
    await consent(userId, 'grantConsent');
    const reads = a().consent.reads;
    a().recording.clearWrites();
    const joined = await join(principal, ZIP_IN_CLOSED);
    expect(joined.status).toBe(201);
    expect(joined.data).toMatchObject({ postal_code: ZIP_IN_CLOSED, market_id: MARKET });
    expect(a().consent.reads).toBe(reads + 1);
    const writes = a().recording.writes.at(-1);
    if (writes === undefined) throw new Error('no writes recorded');
    assertSingleDomainWrites(writes, { domain: 'home' });
    expect(writes.tables).toEqual([
      'home.waitlist_entries',
      'platform.audit_events',
      'platform.idempotency_records',
    ]);
    const again = await join(principal, `${ZIP_IN_CLOSED}-4321`);
    expect(again.status).toBe(200);
    expect(again.data).toEqual(joined.data);
    expect(await entriesOf(userId)).toEqual([{ postal_code: ZIP_IN_CLOSED }]);
    const unknown = await join(principal, ZIP_IN_NONE);
    expect(unknown.status).toBe(201);
    expect(unknown.data).toMatchObject({ market_id: null });
    expect(await mine(principal)).toHaveLength(2);
    const audit = await entryAudit(joined.data.waitlist_entry_id as string);
    expect(audit).toEqual([
      {
        actor_type: 'user',
        actor_id: userId,
        action: 'home.waitlist_entry.join',
        before_summary: null,
        after_summary: { waitlist_entry_id: joined.data.waitlist_entry_id, market_id: MARKET },
        correlation_id: (joined.body.meta as { correlation_id: string }).correlation_id,
        request_id: (joined.body.meta as { request_id: string }).request_id,
      },
    ]);
  });

  test('AC-05: two concurrent joins for one ZIP leave one entry, both answering it', async () => {
    const { principal, userId } = await user();
    await consent(userId, 'grantConsent');
    const [first, second] = await Promise.all([
      join(principal, ZIP_IN_NONE),
      join(principal, ZIP_IN_NONE),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);
    expect(first.data.waitlist_entry_id).toBe(second.data.waitlist_entry_id);
    expect(await entriesOf(userId)).toEqual([{ postal_code: ZIP_IN_NONE }]);
  });

  test('AC-05: without the consent, or after withdrawing it, joining is HOME_WAITLIST_CONSENT_REQUIRED and writes nothing', async () => {
    const { principal, userId } = await user();
    const before = await homeRowCounts(a().admin);
    const never = await join(principal, ZIP_IN_NONE);
    expect(never.status).toBe(422);
    expect(never.code).toBe('HOME_WAITLIST_CONSENT_REQUIRED');
    await consent(userId, 'grantConsent');
    await consent(userId, 'withdrawConsent');
    const counts = await homeRowCounts(a().admin);
    const withdrawn = await join(principal, ZIP_IN_NONE);
    expect(withdrawn.code).toBe('HOME_WAITLIST_CONSENT_REQUIRED');
    expect(await homeRowCounts(a().admin)).toEqual({
      ...counts,
      idempotency: counts.idempotency,
    });
    expect(before.home).toBe(counts.home);
  });

  test('AC-05, S6: an unavailable consent query fails closed with the retryable code; nothing is written; a retry with the key succeeds once it answers', async () => {
    const { principal, userId } = await user();
    await consent(userId, 'grantConsent');
    const before = await homeRowCounts(a().admin);
    a().consent.fail(new Error('consent query unavailable'));
    const key = `join-${randomUUID()}`;
    const failed = await join(principal, ZIP_IN_NONE, key);
    expect(failed.status).toBe(503);
    expect(failed.code).toBe('HOME_WAITLIST_CONSENT_UNAVAILABLE');
    expect((failed.body.error as { retryable: boolean }).retryable).toBe(true);
    expect(await homeRowCounts(a().admin)).toEqual(before);
    a().consent.fail(undefined);
    const retried = await join(principal, ZIP_IN_NONE, key);
    expect(retried.status).toBe(201);
  });

  test('a ZIP an open region covers is served: joining is HOME_WAITLIST_AREA_SERVED; an invalid ZIP is 400 without the value', async () => {
    const { principal, userId } = await user();
    await consent(userId, 'grantConsent');
    const served = await join(principal, ZIP_SERVED);
    expect(served.status).toBe(409);
    expect(served.code).toBe('HOME_WAITLIST_AREA_SERVED');
    const invalid = await join(principal, '9981x');
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toMatchObject({ details: { fields: ['postal_code'] } });
    expect(JSON.stringify(invalid.body)).not.toContain('9981x');
    expect(await entriesOf(userId)).toEqual([]);
  });

  test('AC-06, AC-07: LeaveWaitlist deletes the entry, audited without the ZIP; it changes no consent and reads none; another user cannot reach it', async () => {
    const owner = await user();
    const other = await user();
    await consent(owner.userId, 'grantConsent');
    const joined = await join(owner.principal, ZIP_IN_CLOSED);
    const entryId = joined.data.waitlist_entry_id as string;
    const notMine = await leave(other.principal, entryId);
    expect(notMine.status).toBe(404);
    expect(notMine.code).toBe('HOME_WAITLIST_ENTRY_NOT_FOUND');
    const identityBefore = await rowCounts(a().admin);
    const reads = a().consent.reads;
    a().recording.clearWrites();
    const left = await leave(owner.principal, entryId);
    expect(left.status).toBe(200);
    expect(left.data).toEqual({ waitlist_entry_id: entryId, deleted: true });
    expect(a().consent.reads).toBe(reads);
    const writes = a().recording.writes.at(-1);
    if (writes === undefined) throw new Error('no writes recorded');
    assertSingleDomainWrites(writes, { domain: 'home' });
    expect(writes.schemas).toEqual(['home', 'platform']);
    expect((await rowCounts(a().admin)).identity).toBe(identityBefore.identity);
    expect(await entriesOf(owner.userId)).toEqual([]);
    const audit = await entryAudit(entryId);
    expect(audit.map((row) => row.action)).toEqual([
      'home.waitlist_entry.join',
      'home.waitlist_entry.leave',
    ]);
    expect(audit[1]).toMatchObject({
      actor_type: 'user',
      actor_id: owner.userId,
      before_summary: { waitlist_entry_id: entryId, market_id: MARKET },
      after_summary: null,
    });
    // the consent stands: a new join needs no new grant
    expect((await join(owner.principal, ZIP_IN_CLOSED)).status).toBe(201);
    expect((await leave(owner.principal, entryId)).code).toBe('HOME_WAITLIST_ENTRY_NOT_FOUND');
  });

  test("AC-07: the removal path deletes all of a user's entries for the user or a named system actor; an unnamed system actor and another user are refused", async () => {
    const owner = await user();
    await consent(owner.userId, 'grantConsent');
    await join(owner.principal, ZIP_IN_CLOSED);
    await join(owner.principal, ZIP_IN_NONE);
    const remove = (actor: { type: 'user'; userId: string } | { type: 'system'; id: string }) =>
      runWithContext({ correlation_id: `fixture-remove-${randomUUID()}` }, () =>
        a().faults.transaction((tx) =>
          a().home.commands.removeUserWaitlistEntries(tx, { actor, userId: owner.userId }),
        ),
      );
    await expect(remove({ type: 'system', id: TEST_UNNAMED_SYSTEM_ACTOR_ID })).rejects.toThrow(
      TypeError,
    );
    await expect(remove({ type: 'user', userId: randomUUID() })).rejects.toThrow(TypeError);
    expect(await entriesOf(owner.userId)).toHaveLength(2);
    const removed = await remove({ type: 'system', id: TEST_SYSTEM_ACTOR_ID });
    expect(removed.data).toEqual({ user_id: owner.userId, deleted: 2 });
    expect(await entriesOf(owner.userId)).toEqual([]);
    const rows = await a().admin.rows<{
      actor_type: string;
      actor_id: string;
      before_summary: unknown;
    }>(
      `SELECT actor_type, actor_id, before_summary FROM platform.audit_events
       WHERE action = 'home.waitlist_entry.remove' ORDER BY occurred_at, audit_id`,
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ actor_type: 'system', actor_id: TEST_SYSTEM_ACTOR_ID });
    }
    // the user may remove their own, through the same path
    await join(owner.principal, ZIP_IN_NONE);
    const own = await remove({ type: 'user', userId: owner.userId });
    expect(own.data).toEqual({ user_id: owner.userId, deleted: 1 });
  });

  test('AC-08: demand is counts by ZIP and market, never a user id', async () => {
    const demand = await a().call({
      operationId: 'getWaitlistDemand',
      method: 'GET',
      path: '/api/v1/manage/waitlist-demand',
      principal: admin,
    });
    expect(demand.status).toBe(200);
    const byZip = demand.data.by_postal_code as { postal_code: string; entries: number }[];
    const rows = await a().admin.rows<{
      postal_code: string;
      market_id: string | null;
      entries: number;
    }>(
      `SELECT postal_code, market_id, count(*)::int AS entries FROM home.waitlist_entries
       GROUP BY postal_code, market_id ORDER BY postal_code COLLATE "C", market_id NULLS FIRST`,
    );
    expect(byZip).toEqual(rows);
    const total = rows.reduce((sum, row) => sum + row.entries, 0);
    const byMarket = demand.data.by_market as { market_id: string | null; entries: number }[];
    expect(byMarket.reduce((sum, row) => sum + row.entries, 0)).toBe(total);
    const text = JSON.stringify(demand.body);
    for (const known of users) expect(text).not.toContain(known.userId);
    expect(Object.keys(demand.data).sort()).toEqual(['by_market', 'by_postal_code']);
  });

  test('AC-13: no log line and no audit row of a waitlist action carries a ZIP code', async () => {
    const lines = JSON.stringify(a().sink.records);
    const audits = JSON.stringify(
      await a().admin.rows(
        "SELECT before_summary, after_summary, reason FROM platform.audit_events WHERE resource_type = 'waitlist_entry'",
      ),
    );
    for (const zip of [ZIP_IN_CLOSED, ZIP_IN_NONE, ZIP_SERVED]) {
      expect(lines).not.toContain(zip);
      expect(audits).not.toContain(zip);
    }
    // the domain log line names the market when one is known (D12)
    expect(
      a().sink.records.some(
        (record) =>
          record.message === 'home command' &&
          record.operation === 'JoinWaitlist' &&
          record.market_id === MARKET,
      ),
    ).toBe(true);
  });
});
