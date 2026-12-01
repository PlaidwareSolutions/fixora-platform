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
        after_summary: { status: 'SUBMITTED', evidence_count: 1, typed_detail_fields: [] },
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

  test('OD-SUP-007-01: a reviewer reads the typed licence and policy detail beside the documents; no other read, audit row or log line carries it, and a contractor administrator is still refused', async () => {
    const technician = await world.technicianAt(company, 'IDENTITY_PENDING');
    const person = technician.person;
    if (person === undefined) throw new Error('no technician person');
    const licence = await world.post(
      company.admin,
      'submitTechnicianCredential',
      `/technicians/${technician.id}/credentials`,
      {
        credential_code: 'FIXTURE_LICENSE',
        kind: 'LICENSE',
        expires_at: '2035-01-01T00:00:00Z',
        license: {
          license_number: 'needle-http-number-51',
          issuing_authority: 'needle-http-authority-51',
          jurisdiction: 'US-HTQ',
        },
      },
    );
    expect(licence.status).toBe(201);
    const insurance = await world.post(
      company.admin,
      'recordInsurance',
      `/contractors/${company.id}/insurance`,
      {
        credential_code: 'FIXTURE_INSURANCE',
        carrier_name: 'needle-http-carrier-52',
        policy_number: 'needle-http-policy-52',
        effective_at: '2026-01-01T00:00:00Z',
        expires_at: '2035-01-01T00:00:00Z',
      },
    );
    expect(insurance.status).toBe(201);
    const licenceId = licence.data.id as string;
    const insuranceId = insurance.data.id as string;
    await world.evidence(company, licenceId);
    await world.evidence(company, insuranceId);
    const needles =
      /needle-http-number-51|needle-http-authority-51|US-HTQ|needle-http-carrier-52|needle-http-policy-52/;
    const fieldNames =
      /license_number|issuing_authority|jurisdiction|carrier_name|policy_number|typed_detail/;

    // the reviewer's read (each answer is checked against the published schema by the harness)
    const readLicence = await world.get(
      world.reviewer,
      'getCredentialEvidence',
      `/manage/credentials/${licenceId}/evidence`,
    );
    expect(readLicence.status).toBe(200);
    expect(readLicence.data.typed_detail).toEqual({
      license_number: 'needle-http-number-51',
      issuing_authority: 'needle-http-authority-51',
      jurisdiction: 'US-HTQ',
      carrier_name: null,
      policy_number: null,
    });
    expect(JSON.stringify(readLicence.data.credential)).not.toMatch(needles);
    const readInsurance = await world.get(
      world.reviewer,
      'getCredentialEvidence',
      `/manage/credentials/${insuranceId}/evidence`,
    );
    expect(readInsurance.status).toBe(200);
    expect(readInsurance.data.typed_detail).toEqual({
      license_number: null,
      issuing_authority: null,
      jurisdiction: null,
      carrier_name: 'needle-http-carrier-52',
      policy_number: 'needle-http-policy-52',
    });
    expect(JSON.stringify(readInsurance.data.credential)).not.toMatch(needles);
    expect(JSON.stringify(readInsurance.data.credential)).not.toMatch(fieldNames);
    expect(JSON.stringify(readLicence.data.credential)).not.toMatch(fieldNames);

    // the audit rows name the fields shown, never a value
    const audits = await world.sql<{ resource_id: string; after_summary: unknown }>(
      `SELECT resource_id, after_summary FROM platform.audit_events
        WHERE action = 'credential-evidence.read' AND resource_id IN ($1, $2)
        ORDER BY occurred_at, audit_id`,
      [licenceId, insuranceId],
    );
    expect(audits).toEqual([
      {
        resource_id: licenceId,
        after_summary: {
          status: 'SUBMITTED',
          evidence_count: 1,
          typed_detail_fields: ['issuing_authority', 'jurisdiction', 'license_number'],
        },
      },
      {
        resource_id: insuranceId,
        after_summary: {
          status: 'SUBMITTED',
          evidence_count: 1,
          typed_detail_fields: ['carrier_name', 'policy_number'],
        },
      },
    ]);
    const everyAuditRow = await world.sql(
      'SELECT * FROM platform.audit_events WHERE resource_id IN ($1, $2)',
      [licenceId, insuranceId],
    );
    expect(everyAuditRow.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(everyAuditRow)).not.toMatch(needles);
    expect(JSON.stringify(a().sink.records)).not.toMatch(needles);

    // every other read of these credentials withholds each field, value and name
    const others = [
      await world.get(company.admin, 'getCredential', `/credentials/${licenceId}`),
      await world.get(company.admin, 'getCredential', `/credentials/${insuranceId}`),
      await world.get(
        company.admin,
        'listTechnicianCredentials',
        `/technicians/${technician.id}/credentials`,
      ),
      await world.get(
        company.admin,
        'listContractorCredentials',
        `/contractors/${company.id}/credentials`,
      ),
      await world.get(
        person,
        'getMyCredentialStatus',
        `/technicians/${technician.id}/my-credential-status`,
      ),
    ];
    expect(others.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200]);
    // the review queue, paged until the page that holds this technician
    let queued: unknown;
    let after = '';
    for (let guard = 0; guard < 100 && queued === undefined; guard += 1) {
      const page = await world.get(
        world.reviewer,
        'listTechnicianActivationReview',
        `/manage/technician-activation-reviews?status=IDENTITY_PENDING${after}`,
      );
      expect(page.status).toBe(200);
      const items = page.data.items as { technician_id: string }[];
      queued = items.find((item) => item.technician_id === technician.id);
      const next = page.data.next_after as string | null;
      if (next === null) break;
      after = `&after=${next}`;
    }
    expect(JSON.stringify(queued)).toContain(licenceId);
    const otherText = JSON.stringify([
      licence.body,
      insurance.body,
      ...others.map((o) => o.body),
      queued,
    ]);
    expect(otherText).toContain(licenceId);
    expect(otherText).toContain(insuranceId);
    expect(otherText).not.toMatch(needles);
    expect(otherText).not.toMatch(fieldNames);

    // a caller without the reviewer key is refused, with no typed value and no audit row
    const before = await world.sql(
      "SELECT 1 FROM platform.audit_events WHERE action = 'credential-evidence.read' AND resource_id = $1",
      [licenceId],
    );
    for (const who of [company.admin, person]) {
      const refused = await world.get(
        who,
        'getCredentialEvidence',
        `/manage/credentials/${licenceId}/evidence`,
      );
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect(JSON.stringify(refused.body)).not.toMatch(needles);
    }
    expect(
      await world.sql(
        "SELECT 1 FROM platform.audit_events WHERE action = 'credential-evidence.read' AND resource_id = $1",
        [licenceId],
      ),
    ).toHaveLength(before.length);

    // once the licence is decided, the read is refused (409) and the refusal carries no typed value
    const started = await world.post(
      world.reviewer,
      'startCredentialVerification',
      `/manage/credentials/${licenceId}/start-verification`,
      { expected_version: licence.data.version },
    );
    expect(started.status).toBe(200);
    const rejected = await world.post(
      world.reviewer,
      'rejectCredential',
      `/manage/credentials/${licenceId}/reject`,
      { expected_version: started.data.version, reason_code: 'DOCUMENT_UNREADABLE' },
    );
    expect(rejected.status).toBe(200);
    const decided = await world.get(
      world.reviewer,
      'getCredentialEvidence',
      `/manage/credentials/${licenceId}/evidence`,
    );
    expect([decided.status, decided.code]).toEqual([409, 'SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW']);
    expect(JSON.stringify(decided.body)).not.toMatch(needles);
    expect(JSON.stringify(decided.body)).not.toMatch(fieldNames);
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
