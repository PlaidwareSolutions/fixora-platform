import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createDiagnosisBookingReader } from './composition/diagnosis.js';
import { readBookingCase } from './composition/diagnosis-booking.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Company, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SUP-007 over HTTP, the real pipeline, PostgreSQL and the real Customer & Identity `Authorizer`
 * (plan section 3). The allow and deny cases of the four routes are the Supply matrix's; this suite
 * proves what the answers carry: the evidence read's short-lived links, its audit row and the absence
 * of any link in a log line; the queue's parameters; retirement's reason, idempotency and effect on
 * the choices; and that Diagnosis refuses a new result naming a retired trade while an earlier result
 * keeps it.
 */
describe('FIX-SUP-007: the reviewer reads and retirement over HTTP', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;

  beforeAll(async () => {
    api = await startIdentityApi({});
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
  });

  const linkLines = (needle: string) =>
    a().sink.records.filter((record) => JSON.stringify(record).includes(needle));

  test('a reviewer reads a credential evidence through a link of at most 300 seconds; the read is audited and no link is logged', async () => {
    const technician = await world.invite(company);
    const credential = await world.credential(company, technician.id);
    const { evidenceId } = await world.evidence(company, credential.id);
    const started = Date.now();
    const read = await world.get(
      world.reviewer,
      'getCredentialEvidence',
      `/manage/credentials/${credential.id}/evidence`,
    );
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    const evidence = read.data.evidence as {
      evidence_id: string;
      read_url: string;
      expires_at: string;
    }[];
    expect(evidence.map((e) => e.evidence_id)).toEqual([evidenceId]);
    const link = evidence[0];
    if (link === undefined) throw new Error('no link');
    expect(new Date(link.expires_at).getTime() - started).toBeLessThanOrEqual(301_000);
    expect(Object.keys(read.data.credential as object).sort()).toEqual([
      'contractor_id',
      'credential_code',
      'decision_reason_code',
      'expires_at',
      'id',
      'kind',
      'status',
      'technician_id',
      'version',
    ]);
    // the audit row names the credential and a count, never the link or the key
    const audits = await world.sql<{ actor_id: string; after_summary: unknown }>(
      `SELECT actor_id, after_summary FROM platform.audit_events
        WHERE action = 'credential-evidence.read' AND resource_id = $1`,
      [credential.id],
    );
    expect(audits).toEqual([
      {
        actor_id: world.reviewer.userId,
        after_summary: { status: 'SUBMITTED', evidence_count: 1 },
      },
    ]);
    // the link appears in no log line
    expect(linkLines(link.read_url)).toEqual([]);
    expect(linkLines(evidenceId).every((r) => !JSON.stringify(r).includes('read_url'))).toBe(true);

    // a contractor administrator holds no reviewer key
    const admin = await world.get(
      company.admin,
      'getCredentialEvidence',
      `/manage/credentials/${credential.id}/evidence`,
    );
    expect([admin.status, admin.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(
      await world.sql(
        "SELECT 1 FROM platform.audit_events WHERE action = 'credential-evidence.read' AND resource_id = $1",
        [credential.id],
      ),
    ).toHaveLength(1);
  });

  test('the queue refuses a malformed limit, cursor or status with 400', async () => {
    for (const query of ['limit=0', 'limit=51', 'after=nope', 'status=ACTIVE', 'status=INVITED']) {
      const refused = await world.get(
        world.reviewer,
        'listTechnicianActivationReview',
        `/manage/technician-activation-reviews?${query}`,
      );
      expect([query, refused.status, refused.code]).toEqual([query, 400, 'SUPPLY_REQUEST_INVALID']);
    }
    const page = await world.get(
      world.reviewer,
      'listTechnicianActivationReview',
      '/manage/technician-activation-reviews?limit=1',
    );
    expect(page.status).toBe(200);
    expect((page.data.items as unknown[]).length).toBeLessThanOrEqual(1);
  });

  test('retiring a trade: refused without a reason, then hidden from the zone options, kept in the staff list, idempotent', async () => {
    const tradeCode = `RETIRE_${randomUUID()
      .slice(0, 6)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, 'X')}`;
    const made = await world.post(world.reviewer, 'createTrade', '/manage/trades', {
      trade_code: tradeCode,
    });
    expect(made.status).toBe(201);
    const tradeId = String(made.data.id);
    const retire = (body: unknown) =>
      world.post(world.reviewer, 'retireTrade', `/manage/trades/${tradeId}/retire`, body);
    const audits = () =>
      world.sql(
        "SELECT 1 FROM platform.audit_events WHERE action = 'trade.retire' AND resource_id = $1",
        [tradeId],
      );

    for (const body of [{}, { reason_code: '' }, { reason_code: 'not upper' }]) {
      const refused = await retire(body);
      expect([refused.status, refused.code]).toEqual([400, 'SUPPLY_REQUEST_INVALID']);
    }
    expect(await audits()).toEqual([]);
    const options = () =>
      world.get(
        company.admin,
        'getServiceZoneOptions',
        `/contractors/${company.id}/service-zone-options`,
      );
    expect(
      ((await options()).data.trades as { trade_code: string }[]).map((t) => t.trade_code),
    ).toContain(tradeCode);

    const first = await retire({ reason_code: 'FIXTURE_MISTYPED' });
    expect([first.status, first.data.trade_code]).toEqual([200, tradeCode]);
    expect(typeof first.data.retired_at).toBe('string');
    const again = await retire({ reason_code: 'FIXTURE_MISTYPED' });
    expect([again.status, again.data.retired_at]).toEqual([200, first.data.retired_at]);
    expect(await audits()).toHaveLength(1);

    expect(
      ((await options()).data.trades as { trade_code: string }[]).map((t) => t.trade_code),
    ).not.toContain(tradeCode);
    const staffList = await world.get(world.reviewer, 'listTradesWithSkills', '/manage/trades');
    const row = (staffList.data.trades as { id: string; retired_at: string | null }[]).find(
      (t) => t.id === tradeId,
    );
    expect(row?.retired_at).toBe(first.data.retired_at);
    // a zone naming it is refused as a new choice
    const zones = await world.get(
      company.admin,
      'getContractorServiceZones',
      `/contractors/${company.id}/service-zones`,
    );
    const set = await world.post(
      company.admin,
      'setContractorServiceZones',
      `/contractors/${company.id}/service-zones`,
      {
        expected_version: zones.data.version,
        zones: [{ trade_id: tradeId, postal_code: '77406' }],
      },
    );
    expect([set.status, set.code]).toEqual([422, 'SUPPLY_REFERENCE_RETIRED']);
  });

  test('a zone the company held before the retirement stays, and the options name its trade as held, never as a choice', async () => {
    const other = await world.company();
    const tradeCode = `HELD_${randomUUID()
      .slice(0, 6)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, 'X')}`;
    const made = await world.post(world.reviewer, 'createTrade', '/manage/trades', {
      trade_code: tradeCode,
    });
    const tradeId = String(made.data.id);
    const zonesPath = `/contractors/${other.id}/service-zones`;
    const version = async () =>
      (await world.get(other.admin, 'getContractorServiceZones', zonesPath)).data.version;
    const held = { trade_id: tradeId, service_region_id: null, postal_code: '77406' };
    const before = await world.post(other.admin, 'setContractorServiceZones', zonesPath, {
      expected_version: await version(),
      zones: [held],
    });
    expect(before.status).toBe(200);
    const retired = await world.post(
      world.reviewer,
      'retireTrade',
      `/manage/trades/${tradeId}/retire`,
      {
        reason_code: 'FIXTURE_OBSOLETE',
      },
    );
    expect(retired.status).toBe(200);
    const options = await world.get(
      other.admin,
      'getServiceZoneOptions',
      `/contractors/${other.id}/service-zone-options`,
    );
    expect(options.data.held_retired_trades).toEqual([{ id: tradeId, trade_code: tradeCode }]);
    expect((options.data.trades as { id: string }[]).some((t) => t.id === tradeId)).toBe(false);
    // another company holds no zone on it, so its options name none
    const elsewhere = await world.get(
      company.admin,
      'getServiceZoneOptions',
      `/contractors/${company.id}/service-zone-options`,
    );
    expect(
      (elsewhere.data.held_retired_trades as { id: string }[]).some((t) => t.id === tradeId),
    ).toBe(false);
    // the whole set written again with one more area keeps the held zone
    const again = await world.post(other.admin, 'setContractorServiceZones', zonesPath, {
      expected_version: await version(),
      zones: [held, { trade_id: null, service_region_id: null, postal_code: '77407' }],
    });
    expect(again.status).toBe(200);
    expect(again.data.zones).toHaveLength(2);
  });
});

/**
 * FIX-DIAG-010 H-3 closed by FIX-SUP-007: a retired trade is refused for a new Diagnosis result
 * through Diagnosis's own port (Supply's facade lists active trades only), and a result published
 * before the retirement keeps its trade (immutable), which the booking read still answers.
 */
describe('FIX-SUP-007: a retired trade and Diagnosis results', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let fixtures!: DiagnosisActors;
  const principal = (): Principal => {
    const found = fixtures.actors.reviewer.principal;
    if (found === undefined) throw new Error('no reviewer');
    return found;
  };

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
  });
  afterAll(async () => {
    await api?.close();
  });

  test('a new result naming a retired trade is refused and writes nothing; the earlier result keeps it', async () => {
    const created = await a().call({
      operationId: 'createTrade',
      method: 'POST',
      path: '/api/v1/manage/trades',
      principal: principal(),
      key: randomUUID(),
      body: { trade_code: 'ROOFING_OLD' },
    });
    expect(created.status).toBe(201);
    const earlier = await publishedCase(a(), fixtures, undefined, 'ROOFING_OLD');

    const retired = await a().call({
      operationId: 'retireTrade',
      method: 'POST',
      path: `/api/v1/manage/trades/${String(created.data.id)}/retire`,
      principal: principal(),
      key: randomUUID(),
      body: { reason_code: 'FIXTURE_OBSOLETE' },
    });
    expect(retired.status).toBe(200);

    const count = async () =>
      Number(
        (
          await a().admin.rows<{ n: string }>(
            'SELECT count(*)::text AS n FROM diagnosis.recommendations',
            [],
          )
        )[0]?.n,
      );
    const before = await count();
    await expect(publishedCase(a(), fixtures, undefined, 'ROOFING_OLD')).rejects.toThrow(
      'conclude answered 422',
    );
    expect(await count()).toBe(before);

    const booking = createDiagnosisBookingReader({ database: a().decision });
    expect((await readBookingCase(booking, earlier.caseId, fixtures.propertyId))?.tradeCode).toBe(
      'ROOFING_OLD',
    );
  });
});
