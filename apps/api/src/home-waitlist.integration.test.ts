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

/**
 * Identifiers a log line, an audit row or an idempotency record carries by design: uuids and long
 * hex digests (migration checksums). A random uuid holds a given five-digit run about once in
 * 30,000 draws, so a plain substring check over hundreds of them fails at random (about 1% of runs
 * of this suite); they are masked first, and every other character is still searched, so a ZIP in
 * any text, field or number is still found.
 */
const IDENTIFIER = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi;

/** The text with its identifiers masked holds the ZIP code. */
function holdsZip(text: string, zip: string): boolean {
  return text.replace(IDENTIFIER, '<id>').includes(zip);
}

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
      {
        principal: admin,
        keys: [...WAITLIST_KEYS, 'waitlist.read-demand', 'geography.read', 'geography.manage'],
      },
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
    expect(joined.data).toMatchObject({ market_id: MARKET });
    // R1: identifiers only; the ZIP is in the row, never in the response or its idempotency snapshot
    expect(Object.keys(joined.data).sort()).toEqual([
      'created_at',
      'market_id',
      'waitlist_entry_id',
    ]);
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

  test('R1: no idempotency record of a join holds the ZIP code, so leaving or withdrawing consent leaves no user-to-ZIP link behind', async () => {
    const { principal, userId } = await user();
    await consent(userId, 'grantConsent');
    const joined = await join(principal, ZIP_IN_CLOSED);
    expect(joined.status).toBe(201);
    const records = await a().admin.rows<{ snapshot: string | null; reference: string | null }>(
      "SELECT response_snapshot_or_hash AS snapshot, result_reference AS reference FROM platform.idempotency_records WHERE operation LIKE '%joinWaitlist'",
    );
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      const text = `${record.snapshot ?? ''}${record.reference ?? ''}`;
      expect(holdsZip(text, ZIP_IN_CLOSED), text).toBe(false);
      expect(holdsZip(text, ZIP_IN_NONE), text).toBe(false);
    }
    // the ZIP is still read from current data, which the deletion path removes
    expect(await mine(principal)).toMatchObject([{ postal_code: ZIP_IN_CLOSED }]);
    await leave(principal, joined.data.waitlist_entry_id as string);
    expect(await mine(principal)).toEqual([]);
  });

  test('R3: a repeat join after the region opened returns the existing entry; a new join of the now-served ZIP is refused', async () => {
    const earlier = await user();
    await consent(earlier.userId, 'grantConsent');
    const joined = await join(earlier.principal, ZIP_IN_CLOSED);
    expect(joined.status).toBe(201);
    await a().admin.rows("UPDATE home.service_regions SET status = 'OPEN' WHERE id = $1", [REGION]);
    try {
      const again = await join(earlier.principal, ZIP_IN_CLOSED);
      expect(again.status).toBe(200);
      expect(again.data).toEqual(joined.data);
      const later = await user();
      await consent(later.userId, 'grantConsent');
      const refused = await join(later.principal, ZIP_IN_CLOSED);
      expect(refused.status).toBe(409);
      expect(refused.code).toBe('HOME_WAITLIST_AREA_SERVED');
      expect(await entriesOf(later.userId)).toEqual([]);
    } finally {
      await a().admin.rows("UPDATE home.service_regions SET status = 'CLOSED' WHERE id = $1", [
        REGION,
      ]);
    }
  });

  test('R2: the waitlist size gauge is set from committed rows after the commit, and not at all when the transaction rolls back', async () => {
    const { principal, userId } = await user();
    await consent(userId, 'grantConsent');
    const committed = async () =>
      Number(
        (
          await a().admin.rows<{ n: string }>(
            'SELECT count(*)::text AS n FROM home.waitlist_entries WHERE market_id IS NOT NULL',
          )
        )[0]?.n ?? '0',
      );
    const gauges = (from: number) =>
      a()
        .metrics.slice(from)
        .filter(
          (record) =>
            record.kind === 'metric' &&
            record.name === 'home.waitlist.size' &&
            record.labels.market_known === 'yes',
        )
        .map((record) => (record.kind === 'metric' ? record.value : -1));
    const before = await committed();
    let mark = a().metrics.length;
    a().faults.beforeCommit(() => {
      throw new Error('fixture: the request transaction fails at commit');
    });
    try {
      const failed = await join(principal, ZIP_IN_CLOSED);
      expect(failed.status).toBe(500);
    } finally {
      a().faults.beforeCommit(undefined);
    }
    expect(await committed()).toBe(before);
    // the hook runs after the response is written, so the gauge is awaited, never read at once
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(gauges(mark)).toEqual([]); // nothing committed, so nothing observed
    mark = a().metrics.length;
    const joined = await join(principal, ZIP_IN_CLOSED);
    expect(joined.status).toBe(201);
    expect(await committed()).toBe(before + 1);
    await expect.poll(() => gauges(mark), { timeout: 3000 }).toEqual([before + 1]);
    mark = a().metrics.length;
    await leave(principal, joined.data.waitlist_entry_id as string);
    await expect.poll(() => gauges(mark), { timeout: 3000 }).toEqual([before]);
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

  test('AC-13: the ZIP check masks identifiers only: a uuid holding the digits passes, the ZIP in any text or number does not', () => {
    // a uuid whose last group holds the fixture ZIP, as a random one does about once in 30,000
    const uuid = `0b8c0b1e-6c2a-4c55-9a43-5f1f${ZIP_IN_CLOSED}0a8`;
    expect(uuid).toContain(ZIP_IN_CLOSED);
    expect(
      holdsZip(
        JSON.stringify({ request_id: uuid, checksum: `ab${ZIP_IN_CLOSED}`.padEnd(64, 'c') }),
        ZIP_IN_CLOSED,
      ),
    ).toBe(false);
    for (const leak of [
      { postal_code: ZIP_IN_CLOSED },
      { message: `joined ${ZIP_IN_CLOSED}` },
      { zip: Number(ZIP_IN_CLOSED) },
      { reference: `zip${ZIP_IN_CLOSED}x` },
      { request_id: uuid, detail: `Key (postal_code)=(${ZIP_IN_CLOSED})` },
    ]) {
      expect(holdsZip(JSON.stringify(leak), ZIP_IN_CLOSED), JSON.stringify(leak)).toBe(true);
    }
  });

  test('AC-13: no log line and no audit row of a waitlist action carries a ZIP code', async () => {
    const audits = await a().admin.rows(
      "SELECT before_summary, after_summary, reason FROM platform.audit_events WHERE resource_type = 'waitlist_entry'",
    );
    expect(audits.length).toBeGreaterThan(0);
    // one record at a time, so a failure names the line or row that carries the ZIP
    for (const zip of [ZIP_IN_CLOSED, ZIP_IN_NONE, ZIP_SERVED]) {
      for (const record of [...a().sink.records, ...audits]) {
        const text = JSON.stringify(record);
        expect(holdsZip(text, zip), text).toBe(false);
      }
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
